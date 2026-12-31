import { Readable } from 'node:stream';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../jobs/handlers/import-verification', () => ({
  runImportEmailVerification: vi.fn(async () => null),
}));

import { PLANS_BY_KEY, type IAuthKeyPayload } from '../../../../../../libs/common/src';
import { handleImportCsvJob } from '../../jobs/handlers/import.handlers';
import { BaseRepository } from '../../lib/base.repo';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { PersonsService } from '../persons/services/persons.service';
import { countContacts } from './contact-limit';

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const LIMIT = Number(PLANS_BY_KEY.free.contacts);

/** The Free plan holds a fixed number of people. Runs against real Postgres. */
describe('the contact limit', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let importId: string;

  /** Puts `count` people on file: p1@example.com, p2@example.com and so on. */
  const fill = (count: number) =>
    sql`INSERT INTO persons (tenant_id, campaign_id, household_id, createdby_id, updatedby_id, first_name, email, public_id)
        SELECT ${tenantId}::bigint, ${campaignId}::bigint, ${householdId}::bigint, ${userId}::bigint, ${userId}::bigint,
               'P' || n, 'p' || n || '@example.com', 'limit' || n
        FROM generate_series(1, ${count}::int) AS n`.execute(db);

  const choosePlan = (plan: string) =>
    db.updateTable('tenants').set({ subscription_plan: plan }).where('id', '=', tenantId).execute();

  const addOne = () =>
    new PersonsService().addPerson({ first_name: 'New', last_name: 'Person', household_id: householdId }, {
      tenant_id: tenantId,
      user_id: userId,
      role: 'admin',
    } as IAuthKeyPayload);

  /** Imports the lines as first name and email, and returns the stored outcome. */
  async function importLines(lines: string[], duplicate_decision: 'merge' | 'skip' | 'import_new' = 'merge') {
    const file = Buffer.from(['First,Email', ...lines, ''].join('\n'), 'utf8');
    vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(async () => ({
      stream: Readable.from([file]),
      contentLength: file.length,
    }));
    const payload: JobPayloadOf<'import_csv'> = {
      type: 'import_csv',
      import_id: importId,
      tenant_id: tenantId,
      user_id: userId,
      source: 'persons',
      storage_key: `imports/source/${tenantId}/limit.csv`,
      mapping: { '0': 'first_name', '1': 'email' },
      campaign_id: campaignId,
      tags: [],
      file_name: 'limit.csv',
      duplicate_decision,
      list_name: null,
    };
    await handleImportCsvJob(payload, db);
    return db
      .selectFrom('data_imports')
      .select(['status', 'error_message'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', importId)
      .executeTakeFirstOrThrow();
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await db.insertInto('tenants').values({ id: tenantId, name: 'Contact Limit', subscription_plan: 'free' }).execute();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `contact-limit-${userId}@example.com`,
        first_name: 'Limit',
        last_name: 'User',
        verified: true,
        role: 'admin',
        password: 'x',
      })
      .execute();
    const campaign = await db
      .insertInto('campaigns')
      .values({ ...by, name: 'Contact Limit', admin_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    campaignId = String(campaign.id);
    await db
      .insertInto('settings')
      .values({ ...by, key: 'current_campaign', value: JSON.stringify(campaignId) })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ ...by, campaign_id: campaignId })
      .returning('id')
      .executeTakeFirstOrThrow();
    householdId = String(household.id);
    const row = await db
      .insertInto('data_imports')
      .values({ ...by, file_name: 'limit.csv', source: 'persons', row_count: 0, status: 'processing' })
      .returning('id')
      .executeTakeFirstOrThrow();
    importId = String(row.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'map_peoples_tags',
      'persons',
      'households',
      'tags',
      'user_activity',
      'background_jobs',
      'data_imports',
      'settings',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('lets a Free workspace add its last contact and refuses the next one', async () => {
    await fill(LIMIT - 1);
    await addOne();
    await expect(addOne()).rejects.toThrow(/Free plan includes 10,000 contacts/);
    expect(await countContacts(tenantId, db)).toBe(LIMIT);
  });

  it('does not hold on a paid plan', async () => {
    await choosePlan('grassroots');
    await fill(LIMIT);
    await addOne();
    expect(await countContacts(tenantId, db)).toBe(LIMIT + 1);
  });

  it('refuses a file that would go over it, and saves none of its rows', async () => {
    await fill(LIMIT - 1);
    const result = await importLines(['Ann,ann@example.com', 'Bob,']);
    expect(result.status).toBe('failed');
    expect(result.error_message).toContain('would bring you to 10,001 contacts');
    expect(await countContacts(tenantId, db)).toBe(LIMIT - 1);
  });

  it('accepts a file that only updates people already on file, or repeats a new one', async () => {
    await fill(LIMIT - 1);
    const result = await importLines([
      'P1,P1@example.com',
      'P2,p2@example.com',
      'Ann,ann@example.com',
      'Ann,ann@example.com',
    ]);
    expect(result).toEqual({ status: 'completed', error_message: null });
    expect(await countContacts(tenantId, db)).toBe(LIMIT);
  });

  it('counts every row when matching people are imported as new', async () => {
    await fill(LIMIT - 1);
    const result = await importLines(['P1,p1@example.com', 'P2,p2@example.com'], 'import_new');
    expect(result.error_message).toContain('10,001');
  });
});
