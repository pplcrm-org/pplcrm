import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock, MockInstance } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import type { SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import type { NewsletterWorkspace } from '../../modules/newsletters/test-utils/newsletter-workspace';
import {
  addNewsletter,
  addSubscriber,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../modules/newsletters/test-utils/newsletter-workspace';
import { handleRecoverMissedEvents } from './missed-events.handlers';
import { handleOpsWatchdog } from './ops.handlers';

/**
 * G-1: SendGrid stops delivering an event after 24 hours. The daily job reads its lists of bounces and spam
 * complaints and suppresses the addresses whose event never arrived.
 */

// The job and the watchdog read and write queue and `ops_heartbeats` rows of all workspaces.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const db = BaseRepository.dbInstance as any;
const DAY_MS = 24 * 60 * 60 * 1000;
const PLATFORM_KEY = 'SG.platform-key-for-this-spec';
const OWN_KEY = 'SG.own-key-of-one-workspace';
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

type Entry = { email: string; created: number };

describe('the daily check for missed SendGrid events', () => {
  let sender: NewsletterWorkspace;
  let other: NewsletterWorkspace;
  let sendMail: MockInstance<(options: SendMailOptions) => Promise<void>>;
  let sendgrid: Mock<typeof fetch>;
  /** The lists at SendGrid, by `<key>|<subuser>|<list>`. */
  let lists: Map<string, Entry[]>;
  const saved = { key: env.sendgridApiKey, subuser: env.sendgridFreeTierSubuser, ops: env.opsAlertEmail };

  const listed = (email: string, days: number, list = 'bounces', account = `${PLATFORM_KEY}|`): void => {
    const name = `${account}|${list}`;
    lists.set(name, [...(lists.get(name) ?? []), { email, created: Math.floor(daysAgo(days).getTime() / 1000) }]);
  };

  const requests = () =>
    sendgrid.mock.calls.map(([input, init]) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      return {
        list: url.pathname.split('/').pop() ?? '',
        key: (headers.get('authorization') ?? '').replace('Bearer ', ''),
        subuser: headers.get('on-behalf-of') ?? '',
        from: Number(url.searchParams.get('start_time')),
        to: Number(url.searchParams.get('end_time')),
        limit: Number(url.searchParams.get('limit')),
        offset: Number(url.searchParams.get('offset')),
      };
    });

  const setPlan = async (w: NewsletterWorkspace, plan: 'free' | 'movement'): Promise<void> => {
    await db.updateTable('tenants').set({ subscription_plan: plan }).where('id', '=', w.tenantId).execute();
  };

  const suppressions = async (w: NewsletterWorkspace): Promise<string[]> => {
    const rows = await db
      .selectFrom('email_suppressions')
      .select(['email', 'reason'])
      .where('tenant_id', '=', w.tenantId)
      .orderBy('email')
      .execute();
    return rows.map((row: any) => `${row.email} ${row.reason}`);
  };

  const sentNewsletter = async (w: NewsletterWorkspace, emails: string[], days: number): Promise<string> => {
    const id = await addNewsletter(w, { status: 'sent', sendDate: daysAgo(days) });
    await db
      .insertInto('newsletter_recipients')
      .values(emails.map((email) => ({ tenant_id: w.tenantId, newsletter_id: id, email })))
      .execute();
    return id;
  };

  const setting = (w: NewsletterWorkspace, key: string, value: string) =>
    db
      .insertInto('settings')
      .values({ tenant_id: w.tenantId, key, value: JSON.stringify(value) })
      .execute();

  const dayPasses = async (): Promise<void> => {
    const rows = await db.selectFrom('ops_heartbeats').selectAll().where('name', 'like', 'missed\\_events:%').execute();
    for (const row of rows) {
      const beat_at = new Date(new Date(row.beat_at).getTime() - DAY_MS);
      await db.updateTable('ops_heartbeats').set({ beat_at }).where('name', '=', row.name).execute();
    }
  };

  /** The email the watchdog sends, or nothing if it is only about what other specs left in the database. */
  const report = async (): Promise<string> => {
    sendMail.mockClear();
    await handleOpsWatchdog(db);
    return sendMail.mock.calls
      .map(([mail]) => String(mail.text))
      .filter((text) => text.includes('Missed Stripe and SendGrid events:'))
      .join('\n');
  };

  const removeState = async (): Promise<void> => {
    await db.deleteFrom('ops_heartbeats').where('name', 'like', 'missed\\_events:%').execute();
    await db.deleteFrom('background_jobs').where('tenant_id', 'is', null).execute();
  };

  beforeEach(async () => {
    await removeState();
    env.sendgridApiKey = PLATFORM_KEY;
    env.sendgridFreeTierSubuser = undefined;
    env.opsAlertEmail = 'ops@example.com';
    lists = new Map();
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    sendgrid = vi.fn<typeof fetch>(() => {
      const { list, key, subuser, from, to, limit, offset } = requests()[sendgrid.mock.calls.length - 1] ?? {};
      const entries = (lists.get(`${key}|${subuser}|${list}`) ?? []).filter(
        (entry) => entry.created >= (from ?? 0) && entry.created <= (to ?? 0),
      );
      return Promise.resolve(Response.json(entries.slice(offset, (offset ?? 0) + (limit ?? 0))));
    });
    vi.stubGlobal('fetch', sendgrid);
    sender = await seedNewsletterWorkspace();
    other = await seedNewsletterWorkspace();
    await handleOpsWatchdog(db);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    env.sendgridApiKey = saved.key;
    env.sendgridFreeTierSubuser = saved.subuser;
    env.opsAlertEmail = saved.ops;
    await removeState();
    for (const w of [sender, other]) {
      for (const table of ['workflow_runs', 'workflows', 'settings']) {
        await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
      }
      await removeNewsletterWorkspace(w);
    }
  });

  it('suppresses missed bounces and complaints where the address was emailed, and nowhere else', async () => {
    await sentNewsletter(sender, ['gone@example.com', 'angry@example.com', 'fine@example.com'], 6);
    await sentNewsletter(other, ['fine@example.com'], 6);
    listed('Gone@example.com', 5);
    listed('angry@example.com', 5, 'spam_reports');
    listed('stranger@example.com', 5);

    await handleRecoverMissedEvents(db);

    expect(await suppressions(sender)).toEqual(['angry@example.com spam_complaint', 'gone@example.com hard_bounce']);
    expect(await suppressions(other)).toEqual([]);
    const row = await db
      .selectFrom('email_suppressions')
      .select('occurred_at')
      .where('tenant_id', '=', sender.tenantId)
      .where('reason', '=', 'hard_bounce')
      .executeTakeFirstOrThrow();
    expect(Math.abs(new Date(row.occurred_at).getTime() - daysAgo(5).getTime())).toBeLessThan(60_000);
    expect(await report()).toContain('suppressed now: 2 (platform)');
  });

  it('finds the workspace of an automation email that was sent, but not of one that was not', async () => {
    const sentTo = await addSubscriber(sender, 'automated');
    const skipped = await addSubscriber(other, 'automated');
    for (const [w, person_id, status] of [
      [sender, sentTo, 'success'],
      [other, skipped, 'skipped'],
    ] as const) {
      const audit = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
      const workflow = await db
        .insertInto('workflows')
        .values({ ...audit, name: 'Welcome', trigger_type: 'contact_created' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('workflow_runs')
        .values({ tenant_id: w.tenantId, workflow_id: workflow.id, person_id, step_kind: 'send_email', status })
        .execute();
    }
    listed('automated@example.com', 1);

    await handleRecoverMissedEvents(db);

    expect(await suppressions(sender)).toEqual(['automated@example.com hard_bounce']);
    expect(await suppressions(other)).toEqual([]);
  });

  it('finds the workspace of a resent newsletter, whose addresses are those of the first one', async () => {
    const original = await sentNewsletter(sender, ['late@example.com'], 90);
    await sentNewsletter(other, ['late@example.com'], 90);
    listed('late@example.com', 1);

    await addNewsletter(sender, { status: 'sent', sendDate: daysAgo(2), resendOf: original });
    await handleRecoverMissedEvents(db);

    expect(await suppressions(sender)).toEqual(['late@example.com hard_bounce']);
    // It sent to the address only long ago.
    expect(await suppressions(other)).toEqual([]);
  });

  it('adds and reports nothing for an event that arrived', async () => {
    await sentNewsletter(sender, ['gone@example.com'], 6);
    await sentNewsletter(other, ['gone@example.com'], 6);
    await db
      .insertInto('email_suppressions')
      .values({ tenant_id: sender.tenantId, email: 'gone@example.com', reason: 'hard_bounce' })
      .execute();
    listed('gone@example.com', 5);

    await handleRecoverMissedEvents(db);

    expect(sendgrid).toHaveBeenCalledTimes(2);
    expect(await suppressions(sender)).toEqual(['gone@example.com hard_bounce']);
    expect(await suppressions(other)).toEqual([]);
    expect(await report()).toBe('');
  });

  it('asks each account that sends: the platform, the Free plan subuser and a workspace of its own', async () => {
    env.sendgridFreeTierSubuser = 'free_tier';
    await setPlan(sender, 'movement');
    await setting(other, 'communications.sendgrid_api_key', OWN_KEY);
    await setting(other, 'communications.sendgrid_subuser_username', 'theirs');
    for (const w of [sender, other]) {
      await sentNewsletter(w, ['main@example.com', 'shared@example.com', 'own@example.com'], 6);
    }
    listed('main@example.com', 5);
    listed('shared@example.com', 5, 'bounces', `${PLATFORM_KEY}|free_tier`);
    listed('own@example.com', 5, 'bounces', `${OWN_KEY}|theirs`);

    await handleRecoverMissedEvents(db);

    expect(new Set(requests().map(({ key, subuser, list }) => `${key}|${subuser}|${list}`))).toEqual(
      new Set(
        [`${PLATFORM_KEY}|`, `${PLATFORM_KEY}|free_tier`, `${OWN_KEY}|theirs`].flatMap((account) => [
          `${account}|bounces`,
          `${account}|spam_reports`,
        ]),
      ),
    );
    expect(await suppressions(sender)).toEqual(['main@example.com hard_bounce']);
    expect(await suppressions(other)).toEqual(['own@example.com hard_bounce']);
    // The state is shown to the operator, so it must not hold a key.
    const rows = await db.selectFrom('ops_heartbeats').selectAll().where('name', 'like', 'missed\\_events:%').execute();
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toContain('SG.');
  });

  it('keeps the Free plan and the paid plans apart when each has its own SendGrid account', async () => {
    env.sendgridFreeTierSubuser = 'free_tier';
    await setPlan(sender, 'free');
    await setPlan(other, 'movement');
    for (const w of [sender, other]) await sentNewsletter(w, ['main@example.com', 'shared@example.com'], 6);
    listed('main@example.com', 5, 'spam_reports');
    listed('shared@example.com', 5, 'spam_reports', `${PLATFORM_KEY}|free_tier`);

    await handleRecoverMissedEvents(db);

    expect(await suppressions(sender)).toEqual(['shared@example.com spam_complaint']);
    expect(await suppressions(other)).toEqual(['main@example.com spam_complaint']);
  });

  it('reads all pages, and the next day only the time since', async () => {
    const emails = Array.from({ length: 501 }, (_, i) => `gone${String(i).padStart(3, '0')}@example.com`);
    await sentNewsletter(sender, emails, 6);
    for (const email of emails) listed(email, 5);

    await handleRecoverMissedEvents(db);
    expect(await suppressions(sender)).toHaveLength(501);
    const bounceReads = requests().filter(({ list }) => list === 'bounces');
    expect(bounceReads.map(({ offset, limit }) => [offset, limit])).toEqual([
      [0, 500],
      [500, 500],
    ]);

    sendgrid.mockClear();
    await handleRecoverMissedEvents(db);
    expect(sendgrid).not.toHaveBeenCalled();

    await dayPasses();
    await db
      .updateTable('ops_heartbeats')
      .set({ details: JSON.stringify({ checked_until: daysAgo(1).toISOString() }) })
      .where('name', '=', 'missed_events:sendgrid:platform')
      .execute();
    await handleRecoverMissedEvents(db);
    expect(requests()).toHaveLength(2);
    expect(Math.abs((requests()[0]?.from ?? 0) - daysAgo(1).getTime() / 1000)).toBeLessThan(60);
  });

  it('reports a key without the right once, keeps the time to ask for, and catches up when it works', async () => {
    await sentNewsletter(sender, ['gone@example.com'], 6);
    listed('gone@example.com', 5);
    const answers = sendgrid.getMockImplementation();
    sendgrid.mockResolvedValue(new Response('{}', { status: 403 }));

    await handleRecoverMissedEvents(db);
    expect(await report()).toContain('read access to suppressions');
    expect(await suppressions(sender)).toEqual([]);
    await dayPasses();
    await handleRecoverMissedEvents(db);
    expect(await report()).toBe('');

    if (answers) sendgrid.mockImplementation(answers);
    await dayPasses();
    await handleRecoverMissedEvents(db);
    expect(await suppressions(sender)).toEqual(['gone@example.com hard_bounce']);
  });

  it('asks nothing without a real key', async () => {
    env.sendgridApiKey = undefined;
    await handleRecoverMissedEvents(db);
    expect(sendgrid).not.toHaveBeenCalled();
    expect(await report()).toBe('');
  });
});
