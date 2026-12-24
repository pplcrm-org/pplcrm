import type { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withoutByteOrderMark } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { TransactionalSendBlockedError } from '../../lib/mail/transactional-send-guard';
import { handleExportCsv } from './export.handlers';

/**
 * The export job used to run `selectFrom(table).selectAll()` and let `csv-stream.ts` derive the
 * CSV header from the first row's keys. Combined with `EXPORT_ENTITY_TABLE.users -> authusers`
 * and a `queue` procedure open to every signed-in member, that wrote the whole `authusers` table
 * — argon2id password hashes, password-reset code hashes, live two-factor code hashes, previous
 * email addresses and previous roles — into a CSV in blob storage.
 *
 * These tests assert on the bytes that actually reach storage, because that is the artifact that
 * leaks. Asserting on the query builder would pass against a version that reads the columns and
 * merely omits them from the header.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

// Distinctive values so a leak is unambiguous in the CSV text rather than a column-name match.
const PASSWORD_HASH = 'argon2id$LEAKED-PASSWORD-HASH';
const RESET_CODE_HASH = 'LEAKED-RESET-CODE-HASH';
const TWO_FACTOR_HASH = 'LEAKED-TWO-FACTOR-HASH';
const PREVIOUS_EMAIL = 'leaked-previous@example.com';

describe('handleExportCsv column allow-list', () => {
  let tenantId: string;
  let userId: string;
  let exportId: string;
  let uploaded: string;

  async function seedExportRow(columns: string[] | null): Promise<string> {
    const row = await db
      .insertInto('data_exports')
      .values({
        tenant_id: tenantId,
        user_id: userId,
        entity: 'users',
        file_name: 'users-export.csv',
        status: 'pending',
        columns: columns ? JSON.stringify(columns) : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  /** Runs the job for the `users` entity and returns the CSV text handed to blob storage. */
  async function runUsersExport(columns: string[] | null): Promise<string> {
    exportId = await seedExportRow(columns);
    await handleExportCsv(
      {
        type: 'export_csv',
        export_id: exportId,
        tenant_id: tenantId,
        user_id: userId,
        entity: 'users',
        table: 'authusers',
        options: {},
        columns,
        file_name: 'users-export.csv',
      },
      db,
    );
    return uploaded;
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    uploaded = '';

    // Capture what the job streams to storage instead of talking to Azure.
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        const chunks: string[] = [];
        for await (const chunk of stream) chunks.push(String(chunk));
        uploaded = withoutByteOrderMark(chunks.join(''));
      },
    );
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await db.insertInto('tenants').values({ id: tenantId, name: 'Export Allow-list Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `member-${userId}@example.com`,
        first_name: 'Member',
        last_name: 'Person',
        verified: true,
        role: 'user',
        password: PASSWORD_HASH,
        password_reset_code: RESET_CODE_HASH,
        two_factor_code: TWO_FACTOR_HASH,
        two_factor_expires_at: new Date(Date.now() + 5 * 60 * 1000),
        previous_email: PREVIOUS_EMAIL,
        previous_role: 'owner',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('data_exports').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('omits credentials when no column list is given', async () => {
    const csv = await runUsersExport(null);

    // The export still works and still carries the roster.
    expect(csv).toContain(`member-${userId}@example.com`);

    const header = csv.split('\n')[0]?.split(',') ?? [];
    expect(header).not.toContain('password');
    expect(header).not.toContain('password_reset_code');
    expect(header).not.toContain('two_factor_code');
    expect(header).not.toContain('previous_email');
    expect(header).not.toContain('previous_role');

    expect(csv).not.toContain(PASSWORD_HASH);
    expect(csv).not.toContain(RESET_CODE_HASH);
    expect(csv).not.toContain(TWO_FACTOR_HASH);
    expect(csv).not.toContain(PREVIOUS_EMAIL);
  });

  it('omits credentials the caller names explicitly', async () => {
    const csv = await runUsersExport(['email', 'password', 'password_reset_code', 'two_factor_code']);

    expect(csv).toContain(`member-${userId}@example.com`);
    expect(csv.split('\n')[0]).toBe('email');

    expect(csv).not.toContain(PASSWORD_HASH);
    expect(csv).not.toContain(RESET_CODE_HASH);
    expect(csv).not.toContain(TWO_FACTOR_HASH);
  });

  it('falls back to the whole allow-list when every requested column is disallowed', async () => {
    const csv = await runUsersExport(['password', 'two_factor_code']);

    expect(csv).toContain(`member-${userId}@example.com`);
    expect(csv).not.toContain(PASSWORD_HASH);
    expect(csv).not.toContain(TWO_FACTOR_HASH);
  });

  it('records the export as completed rather than failing on a disallowed column', async () => {
    await runUsersExport(['email', 'password']);

    const record = await db
      .selectFrom('data_exports')
      .select(['status', 'error'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', exportId)
      .executeTakeFirstOrThrow();

    // Dropping (not rejecting) is deliberate: the Exports page renders a failure as a bare red
    // "Failed" badge with no reason, and the shipped People grid legitimately asks for display-only
    // columns ("name", "address") that are not columns of `persons`.
    expect(record.status).toBe('completed');
    expect(record.error).toBeNull();
  });

  it('attributes the "export ready" email to the workspace so a bounce can be traced back to it', async () => {
    // Without a tenant_id the anti-abuse gate has nothing to check and Postmark cannot report a
    // bounce against a workspace.
    const sendMail = vi.mocked(TransactionalEmailService.prototype.sendMail);

    await runUsersExport(null);

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0].tenant_id).toBe(tenantId);
  });

  it('records the export as completed even when the gate withholds the "export ready" email', async () => {
    vi.mocked(TransactionalEmailService.prototype.sendMail).mockRejectedValue(
      new TransactionalSendBlockedError('Tenant is suspended — transactional mail withheld.'),
    );

    await runUsersExport(null);

    const record = await db
      .selectFrom('data_exports')
      .select(['status', 'error'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', exportId)
      .executeTakeFirstOrThrow();

    expect(record.status).toBe('completed');
    expect(record.error).toBeNull();
  });
});

/**
 * The queued export used to apply only `searchStr` (best-effort, 2-3 hard-coded columns) and
 * ignore every other filter the grid sent — `tags`, `filterModel`, `advancedFilterModel`,
 * `listId`. A user exporting "everyone tagged donor" received the whole tenant table. Row
 * selection for a filtered export now routes through the entity's own grid query, so these
 * tests assert on the bytes reaching storage: matching rows in, non-matching rows out.
 */
describe('handleExportCsv grid filters', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let uploaded: string;

  const aliceEmail = 'alice-filtered-export@example.com';
  const bobEmail = 'bob-filtered-export@example.com';

  async function runPersonsExport(
    options: Record<string, unknown>,
    columns: string[] = ['first_name', 'email'],
  ): Promise<string> {
    const row = await db
      .insertInto('data_exports')
      .values({
        tenant_id: tenantId,
        user_id: userId,
        entity: 'persons',
        file_name: 'persons-export.csv',
        status: 'pending',
        columns: JSON.stringify(columns),
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await handleExportCsv(
      {
        type: 'export_csv',
        export_id: String(row.id),
        tenant_id: tenantId,
        user_id: userId,
        entity: 'persons',
        table: 'persons',
        options,
        columns,
        file_name: 'persons-export.csv',
      },
      db,
    );
    return uploaded;
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();
    uploaded = '';

    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        const chunks: string[] = [];
        for await (const chunk of stream) chunks.push(String(chunk));
        uploaded = withoutByteOrderMark(chunks.join(''));
      },
    );
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await db.insertInto('tenants').values({ id: tenantId, name: 'Filtered Export Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `exporter-${userId}@example.com`,
        first_name: 'Exporter',
        last_name: 'Person',
        verified: true,
        role: 'user',
        password: 'not-a-real-hash',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Office',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const tag = await db
      .insertInto('tags')
      .values({ tenant_id: tenantId, name: 'donor', createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();

    const alice = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Alice',
        last_name: 'Matcher',
        email: aliceEmail,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Bob',
        last_name: 'Bystander',
        email: bobEmail,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('map_peoples_tags')
      .values({
        tenant_id: tenantId,
        person_id: alice.id,
        tag_id: tag.id,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('notifications').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('data_exports').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('a tag-filtered export contains only the matching rows', async () => {
    const csv = await runPersonsExport({ tags: ['donor'] });

    expect(csv).toContain(aliceEmail);
    expect(csv).not.toContain(bobEmail);
  });

  it('a search-filtered export uses the entity query, not the old best-effort ilike', async () => {
    const csv = await runPersonsExport({ searchStr: 'Bob' });

    expect(csv).toContain(bobEmail);
    expect(csv).not.toContain(aliceEmail);
  });

  it('an unfiltered export still streams every row', async () => {
    const csv = await runPersonsExport({});

    expect(csv).toContain(aliceEmail);
    expect(csv).toContain(bobEmail);
  });

  it('writes the Name and Address columns the People grid shows', async () => {
    await db
      .updateTable('households')
      .set({ street_num: '12', street1: 'Elm St', city: 'Ottawa' })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', householdId)
      .execute();

    for (const options of [{}, { tags: ['donor'] }]) {
      const lines = (await runPersonsExport(options, ['name', 'address', 'email'])).trim().split('\n');
      expect(lines[0]).toBe('name,address,email');
      expect(lines).toContain(`Alice Matcher,"12 Elm St, Ottawa",${aliceEmail}`);
    }
  });

  it('writes the parts of the address of a person', async () => {
    await db
      .updateTable('households')
      .set({
        street_num: '12',
        apt: '4',
        street1: 'Elm St',
        city: 'Ottawa',
        state: 'ON',
        zip: 'K1A 0B1',
        country: 'CA',
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', householdId)
      .execute();

    const parts = ['street_num', 'apt', 'street1', 'street2', 'city', 'state', 'zip', 'country'];
    for (const options of [{}, { tags: ['donor'] }]) {
      const lines = (await runPersonsExport(options, ['first_name', ...parts])).trim().split('\n');
      expect(lines[0]).toBe(['first_name', ...parts].join(','));
      expect(lines).toContain('Alice,12,4,Elm St,,Ottawa,ON,K1A 0B1,CA');
    }
  });

  it.each([
    ['name', 'desc'],
    ['address', 'asc'],
    ['tags', 'asc'],
  ])('exports every row when the grid is sorted by the computed column %s', async (colId, sort) => {
    const lines = (await runPersonsExport({ sortModel: [{ colId, sort }] }, ['first_name'])).trim().split('\n');

    expect(lines.slice(1).sort()).toEqual(['Alice', 'Bob']);
  });

  it('orders a People export sorted by Name as the grid does', async () => {
    const csv = await runPersonsExport({ sortModel: [{ colId: 'name', sort: 'desc' }] }, ['first_name']);

    expect(csv.trim().split('\n')).toEqual(['first_name', 'Bob', 'Alice']);
  });

  it('the filtered path matches rows by id without leaking id into the CSV', async () => {
    const csv = await runPersonsExport({ tags: ['donor'] }, ['email']);

    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('email');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(aliceEmail);
  });

  it('records a filtered export as completed with the filtered row count', async () => {
    await runPersonsExport({ tags: ['donor'] });

    const record = await db
      .selectFrom('data_exports')
      .select(['status', 'row_count'])
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'persons')
      .executeTakeFirstOrThrow();

    expect(record.status).toBe('completed');
    expect(Number(record.row_count)).toBe(1);
  });
});

/**
 * An export deleted (or failed by the worker's stale-export sweep) while its job runs. The job used
 * to upload the file anyway, log an "export" activity and send "Your export is ready", leaving a
 * file in storage that no row pointed at.
 */
describe('handleExportCsv when the export is deleted or failed while running', () => {
  let tenantId: string;
  let userId: string;
  let exportId: string;
  let deletedKeys: string[];
  let sendMail: ReturnType<typeof vi.spyOn>;

  const runTagsExport = (): Promise<void> =>
    handleExportCsv(
      {
        type: 'export_csv',
        export_id: exportId,
        tenant_id: tenantId,
        user_id: userId,
        entity: 'tags',
        table: 'tags',
        options: {},
        columns: ['name'],
        file_name: 'tags.csv',
      },
      db,
    );

  /** Storage that runs `during` part-way through the upload, then reads the rest of the file. */
  const uploadWhile = (during: () => Promise<void>): void => {
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        await during();
        for await (const _chunk of stream) {
          // drain
        }
      },
    );
  };

  const activityRows = (): Promise<unknown[]> =>
    db.selectFrom('user_activity').select('id').where('tenant_id', '=', tenantId).execute();

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    deletedKeys = [];
    vi.spyOn(StorageService.prototype, 'delete').mockImplementation(async (key: string): Promise<void> => {
      deletedKeys.push(key);
    });
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await db.insertInto('tenants').values({ id: tenantId, name: 'Export race tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `race-${userId}@example.com`,
        password: 'x',
        first_name: 'Race',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('tags')
      .values({ tenant_id: tenantId, name: `race-tag-${tenantId}`, createdby_id: userId, updatedby_id: userId })
      .execute();
    const row = await db
      .insertInto('data_exports')
      .values({ tenant_id: tenantId, user_id: userId, entity: 'tags', file_name: 'tags.csv', status: 'pending' })
      .returning('id')
      .executeTakeFirstOrThrow();
    exportId = String(row.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['user_activity', 'notifications', 'background_jobs', 'data_exports', 'tags', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('completes and logs the activity when nothing interferes (control)', async () => {
    uploadWhile(async () => undefined);
    await runTagsExport();

    const row = await db.selectFrom('data_exports').selectAll().where('id', '=', exportId).executeTakeFirstOrThrow();
    expect(row.status).toBe('completed');
    expect(row.storage_key).toBe(`exports/${tenantId}/${exportId}.csv`);
    expect(deletedKeys).toEqual([]);
    expect(await activityRows()).toHaveLength(1);
  });

  it('removes the uploaded file and announces nothing when the export is deleted during the upload', async () => {
    uploadWhile(async () => {
      await db.deleteFrom('data_exports').where('tenant_id', '=', tenantId).where('id', '=', exportId).execute();
    });

    await runTagsExport();

    expect(deletedKeys).toEqual([`exports/${tenantId}/${exportId}.csv`]);
    expect(await activityRows()).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
    const notices = await db.selectFrom('notifications').select('id').where('tenant_id', '=', tenantId).execute();
    expect(notices).toHaveLength(0);
  });

  it('keeps a row the stale-export sweep failed during the upload as failed, and removes the file', async () => {
    uploadWhile(async () => {
      await db
        .updateTable('data_exports')
        .set({ status: 'failed', error: 'timed out' })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', exportId)
        .execute();
    });

    await runTagsExport();

    const row = await db.selectFrom('data_exports').selectAll().where('id', '=', exportId).executeTakeFirstOrThrow();
    expect(row.status).toBe('failed');
    expect(row.storage_key).toBeNull();
    expect(deletedKeys).toEqual([`exports/${tenantId}/${exportId}.csv`]);
    expect(await activityRows()).toHaveLength(0);
  });

  it('writes nothing when the export was deleted before the job ran', async () => {
    const upload = vi.spyOn(StorageService.prototype, 'uploadStream');
    await db.deleteFrom('data_exports').where('tenant_id', '=', tenantId).where('id', '=', exportId).execute();

    await runTagsExport();

    expect(upload).not.toHaveBeenCalled();
    expect(await activityRows()).toHaveLength(0);
  });
});
