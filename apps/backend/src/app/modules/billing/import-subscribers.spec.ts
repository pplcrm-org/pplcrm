import { Readable } from 'node:stream';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../jobs/handlers/import-verification', () => ({
  runImportEmailVerification: vi.fn(async () => null),
}));

import { handleImportCsvJob } from '../../jobs/handlers/import.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { emitDomainEvent } from '../../lib/domain-events';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import {
  addSubscriber,
  seedNewsletterWorkspace,
  type NewsletterWorkspace,
} from '../newsletters/test-utils/newsletter-workspace';
import { countNewSubscribers } from './import-subscribers';
import { countEmailableSubscribers } from './subscriber-count';

const db = BaseRepository.dbInstance;
const CONFIRMED_AT = '2026-12-30T10:00:00.000Z';

/** A people import can subscribe everyone in the file. Runs against real Postgres. */
describe('an import that subscribes people', () => {
  let w: NewsletterWorkspace;
  let importId: string;
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  const addContact = async (name: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const row = await db
      .insertInto('persons')
      .values({
        ...by(),
        campaign_id: w.campaignId,
        household_id: w.householdId,
        first_name: name,
        email: `${name}@example.com`,
        ...extra,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const setStatus = (personId: string, status: string) =>
    db
      .updateTable('campaign_subscriptions')
      .set({ status })
      .where('tenant_id', '=', w.tenantId)
      .where('person_id', '=', personId)
      .execute();

  async function importNames(
    names: string[],
    options: { consent?: boolean; duplicates?: 'merge' | 'skip' | 'import_new' } = {},
  ) {
    const file = Buffer.from(['First,Email', ...names.map((n) => `${n},${n}@example.com`), ''].join('\n'), 'utf8');
    vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(async () => ({
      stream: Readable.from([file]),
      contentLength: file.length,
    }));
    const payload: JobPayloadOf<'import_csv'> = {
      type: 'import_csv',
      import_id: importId,
      tenant_id: w.tenantId,
      user_id: w.userId,
      source: 'persons',
      storage_key: `imports/source/${w.tenantId}/consent.csv`,
      mapping: { '0': 'first_name', '1': 'email' },
      campaign_id: w.campaignId,
      tags: [],
      file_name: 'consent.csv',
      duplicate_decision: options.duplicates ?? 'merge',
      list_name: null,
      email_consent_at: options.consent === false ? null : CONFIRMED_AT,
    };
    await handleImportCsvJob(payload, db);
    return db
      .selectFrom('data_imports')
      .select(['status', 'error_message'])
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', importId)
      .executeTakeFirstOrThrow();
  }

  /** email name → status, for everyone with a subscription row. */
  async function statuses(): Promise<Record<string, string>> {
    const rows = await db
      .selectFrom('campaign_subscriptions')
      .select(['email', 'status'])
      .where('tenant_id', '=', w.tenantId)
      .execute();
    return Object.fromEntries(rows.map((r) => [String(r.email).split('@')[0], r.status]));
  }

  beforeEach(async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    w = await seedNewsletterWorkspace();
    await db.updateTable('tenants').set({ subscription_plan: 'grassroots' }).where('id', '=', w.tenantId).execute();
    const row = await db
      .insertInto('data_imports')
      .values({ ...by(), file_name: 'consent.csv', source: 'persons', row_count: 0, status: 'processing' })
      .returning('id')
      .executeTakeFirstOrThrow();
    importId = String(row.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'campaign_subscriptions',
      'email_opt_outs',
      'email_suppressions',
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
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', w.tenantId).execute();
  });

  it('subscribes nobody without the confirmation, and those contacts are not counted', async () => {
    expect((await importNames(['ann', 'bob'], { consent: false })).status).toBe('completed');
    expect(await statuses()).toEqual({});
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(0);
  });

  it('subscribes new and merged people, records the consent and queues a new count', async () => {
    await addContact('ann');
    await importNames(['ann', 'bob']);

    expect(await statuses()).toEqual({ ann: 'subscribed', bob: 'subscribed' });
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(2);
    const rows = await db
      .selectFrom('campaign_subscriptions')
      .select(['consent_source', 'consent_at', 'createdby_id', 'campaign_id'])
      .where('tenant_id', '=', w.tenantId)
      .execute();
    for (const row of rows) {
      expect(row.consent_source).toBe('import');
      expect(new Date(String(row.consent_at)).toISOString()).toBe(CONFIRMED_AT);
      expect(String(row.createdby_id)).toBe(w.userId);
      expect(String(row.campaign_id)).toBe(w.campaignId);
    }
    const jobs = await db
      .selectFrom('background_jobs')
      .select(sql<string>`payload->>'type'`.as('type'))
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(jobs.map((j) => j.type)).toContain('check_usage_limits');
  });

  it('leaves alone everyone who said no, has not confirmed yet or must not be contacted', async () => {
    await setStatus(await addSubscriber(w, 'left'), 'unsubscribed');
    await setStatus(await addSubscriber(w, 'waiting'), 'pending');
    await addContact('blocked', { do_not_contact: true });
    await addContact('optedout');
    await sql`INSERT INTO email_opt_outs (tenant_id, email, opted_out_at) VALUES
      (${w.tenantId}::bigint, 'optedout@example.com', now()), (${w.tenantId}::bigint, 'gone@example.com', now())`.execute(
      db,
    );
    const names = ['left', 'waiting', 'blocked', 'optedout', 'gone', 'new'];
    const added = await countNewSubscribers(
      w.tenantId,
      {
        emails: new Set(names.map((n) => `${n}@example.com`)),
        duplicateDecision: 'merge',
        campaignId: w.campaignId,
      },
      db,
    );

    await importNames(names);
    expect(await statuses()).toEqual({ left: 'unsubscribed', waiting: 'pending', new: 'subscribed' });
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(1);
    expect(added).toBe(1); // What the wizard showed is what happened.
  });

  it.each(['skip', 'import_new'] as const)(
    'with duplicates on "%s", subscribes only the new people',
    async (choice) => {
      await addContact('ann');
      const file = { emails: new Set(['ann@example.com', 'bob@example.com']), campaignId: w.campaignId };
      expect(await countNewSubscribers(w.tenantId, { ...file, duplicateDecision: choice }, db)).toBe(1);
      await importNames(['ann', 'bob'], { duplicates: choice });
      expect(await statuses()).toEqual({ bob: 'subscribed' });
    },
  );

  it('counts a person once across campaigns, and not at all when only an archived one has them', async () => {
    const ann = await addSubscriber(w, 'ann');
    await db
      .insertInto('campaign_subscriptions')
      .values({
        ...by(),
        campaign_id: w.otherCampaignId,
        person_id: ann,
        email: 'ann@example.com',
        status: 'subscribed',
      })
      .execute();
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(1);

    await setStatus(ann, 'unsubscribed');
    await db
      .updateTable('campaign_subscriptions')
      .set({ status: 'subscribed' })
      .where('tenant_id', '=', w.tenantId)
      .where('campaign_id', '=', w.otherCampaignId)
      .execute();
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(1);
    await db
      .updateTable('campaigns')
      .set({ status: 'archived' })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', w.otherCampaignId)
      .execute();
    expect(await countEmailableSubscribers(w.tenantId, db)).toBe(0);
  });

  it('counts again when somebody subscribes another way, and not when they leave', async () => {
    const personId = await addSubscriber(w, 'ann');
    const queued = () =>
      db
        .selectFrom('background_jobs')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where(sql`payload->>'type'`, '=', 'check_usage_limits')
        .execute();
    const event = { type: 'person.subscription_changed', tenantId: w.tenantId, personId } as const;
    await emitDomainEvent({ ...event, status: 'unsubscribed' });
    expect(await queued()).toHaveLength(0);
    await emitDomainEvent({ ...event, status: 'subscribed' });
    expect(await queued()).toHaveLength(1);
  });

  describe('on the Free plan', () => {
    const names = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`);
    const people = async () =>
      Number(
        (
          await db
            .selectFrom('persons')
            .select((eb) => eb.fn.countAll().as('n'))
            .where('tenant_id', '=', w.tenantId)
            .executeTakeFirstOrThrow()
        ).n,
      );

    beforeEach(() =>
      db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', w.tenantId).execute(),
    );

    it('takes the 1,000th subscriber', async () => {
      expect((await importNames(names(1000))).status).toBe('completed');
      expect(await countEmailableSubscribers(w.tenantId, db)).toBe(1000);
    });

    it('refuses the 1,001st before anything is saved, and takes the same file as contacts only', async () => {
      const refused = await importNames(names(1001));
      expect(refused.status).toBe('failed');
      expect(refused.error_message).toMatch(/1,001 email subscribers.*includes 1,000.*Nothing was imported/);
      expect(await people()).toBe(0);

      await db.updateTable('data_imports').set({ status: 'processing' }).where('tenant_id', '=', w.tenantId).execute();
      expect((await importNames(names(1001), { consent: false })).status).toBe('completed');
      expect(await people()).toBe(1001);
    });
  });
});
