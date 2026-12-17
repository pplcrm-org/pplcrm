import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../base.repo';
import { NewsletterEmailService } from '../../mail/newsletter-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../test-utils/exclusive-db-lock';
import { handleSendNewsletter } from './newsletter.handlers';

// This file inserts background_jobs rows, which are visible to any concurrently-running claimer.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const EMAILS = ['dbl-a@example.com', 'dbl-b@example.com', 'dbl-c@example.com'];

describe('handleSendNewsletter — two jobs for the same send', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let newsletterId: string;
  let tagId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();
    newsletterId = rand();
    tagId = rand();

    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Double Send Test Tenant', subscription_plan: 'movement' })
      .execute();
    await db
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: 'communications.default_from_email',
        value: JSON.stringify('news@double-send-test.org'),
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `test-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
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
    await db
      .insertInto('tags')
      .values({ id: tagId, tenant_id: tenantId, name: 'DoubleSendTag', createdby_id: userId, updatedby_id: userId })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Double send newsletter',
        subject: 'Hello',
        html_content: '<p>Hi</p>',
        segments: JSON.stringify(['DoubleSendTag']),
        status: 'sending',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    for (const email of EMAILS) {
      const personId = rand();
      await db
        .insertInto('persons')
        .values({
          id: personId,
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: householdId,
          first_name: 'Pat',
          last_name: 'Recipient',
          email,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      await db
        .insertInto('map_peoples_tags')
        .values({ tenant_id: tenantId, person_id: personId, tag_id: tagId, createdby_id: userId, updatedby_id: userId })
        .execute();
      await db
        .insertInto('campaign_subscriptions')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          email,
          status: 'subscribed',
          consent_source: 'import',
          consent_at: new Date(),
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('newsletter_send_log').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  // offset > 0 marks a resumed send, which skips the offset-0 preflight re-check (the content gate is
  // not what is under test). Both jobs carry the same resume point, as the released row and the
  // continuation job do in the JOB-1 trace.
  function payload() {
    return {
      type: 'send-newsletter' as const,
      tenantId,
      newsletterId,
      userId,
      offset: 1,
      deliveredCount: 0,
      cursor: null,
    };
  }

  async function insertJobRow(): Promise<string> {
    const row = await db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'processing',
        payload: JSON.stringify(payload()),
        run_at: new Date(),
        max_attempts: 3,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  /** Counts mails per address across every sendNewsletter call. */
  function fakeMail(onFirstCall?: () => Promise<void>): { mailsPerAddress: Map<string, number> } {
    const mailsPerAddress = new Map<string, number>();
    let calls = 0;
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockImplementation((args: any) => {
      calls += 1;
      for (const r of args.recipients as Array<{ email: string }>) {
        mailsPerAddress.set(r.email, (mailsPerAddress.get(r.email) ?? 0) + 1);
      }
      const hook = calls === 1 && onFirstCall ? onFirstCall() : Promise.resolve();
      return hook.then(() => args.recipients.length as number);
    });
    return { mailsPerAddress };
  }

  it('control: a single job delivers exactly one mail to each recipient', async () => {
    const { mailsPerAddress } = fakeMail();
    const jobId = await insertJobRow();

    await handleSendNewsletter(payload(), db, jobId);

    expect([...mailsPerAddress.entries()].sort()).toEqual(EMAILS.map((e) => [e, 1]));
  });

  // KNOWN DEFECT JOB-1 (REVIEW9.md / REVIEW10.md) — two jobs holding the same resume point for one send both walk the same audience.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  //
  // The overlap is made deterministic, not timed: the second job (the released row coming back after
  // the continuation job was inserted) is run inside the first job's first mail call, i.e. while the
  // first job is still mid-send and the newsletter is still 'sending'.
  it.fails('JOB-1: two overlapping jobs for the same newsletter deliver at most one mail per recipient', async () => {
    const jobA = await insertJobRow();
    const jobB = await insertJobRow();
    const { mailsPerAddress } = fakeMail(() => handleSendNewsletter(payload(), db, jobB));

    await handleSendNewsletter(payload(), db, jobA);

    const duplicated = [...mailsPerAddress.entries()].filter(([, count]) => count > 1);
    expect(duplicated).toEqual([]);
    expect([...mailsPerAddress.keys()].sort()).toEqual([...EMAILS].sort());
  });
});
