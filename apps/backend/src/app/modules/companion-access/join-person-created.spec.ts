import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The automation job queues its own next run; that is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import type { IAuthKeyPayload } from '@common';

import { handleProcessDripWorkflows } from '../../jobs/handlers/workflows.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  enrolledIn,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { CompanionAccessController } from './controller';

useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);

/**
 * E1:EV-04b. Somebody who joined through a volunteer link and was not on file started no "Person
 * created" automation and was not sent to Zapier. Owner decision 2026-12-23: both happen, but nobody
 * who unsubscribed, is suppressed or is marked do not contact may be emailed because of it.
 */
describe('a person who joins through a volunteer link', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const access = new CompanionAccessController();
  let w: AutomationWorkspace;
  let code: string;
  let email: string;
  let onCreated: string;
  let ipCount = 0;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    await db
      .updateTable('tenants')
      .set({ placeholder_household_id: w.householdId })
      .where('id', '=', w.tenantId)
      .execute();
    await db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: w.tenantId, event_type: 'person_created', webhook_url: 'https://hooks.example.com/p' })
      .execute();
    const auth: IAuthKeyPayload = {
      tenant_id: w.tenantId,
      user_id: w.userId,
      name: 'Sam Staff',
      session_id: 'sess',
      role: 'owner',
    };
    code = (await access.createJoinCode(auth, { campaign_id: w.campaignId, label: 'Launch' })).code;
    email = `join-${randomId()}@example.com`;
    onCreated = await addAutomation(w, { trigger_type: 'contact_created', steps: [{ kind: 'send_email' }] });
    // Relationship mail goes to people who never subscribed; marketing mail would not reach a newcomer.
    await db
      .updateTable('workflows')
      .set({ message_class: 'relationship' })
      .where('tenant_id', '=', w.tenantId)
      .execute();
    await db
      .updateTable('workflow_steps')
      .set({ subject: 'Welcome', html_content: '<p>Thank you for joining us this Saturday.</p>' })
      .where('tenant_id', '=', w.tenantId)
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('rate_limits').where('key', 'like', `%${w.tenantId}%`).execute();
    await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', w.tenantId).execute();
    for (const table of [
      'companion_approval_tokens',
      'companion_volunteers',
      'campaign_join_codes',
      'campaign_subscriptions',
      'email_suppressions',
      'notifications',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeWorkspace(w);
  });

  const join = (address = email) =>
    access.joinStart({ code, first_name: 'Vol', email: address }, `198.51.100.${++ipCount}`);

  async function peopleWith(address: string): Promise<string[]> {
    const rows = await db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('email', '=', address)
      .execute();
    return rows.map((r: { id: unknown }) => String(r.id));
  }

  async function jobs(): Promise<any[]> {
    const rows: { payload: any }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    return rows.map((r) => r.payload);
  }
  const toZapier = async () => (await jobs()).filter((p) => p.event_type === 'person_created').map((p) => p.data);

  /** Runs the automation for the person who joined and returns what its email step did. */
  async function emailStep(): Promise<{ status: string; error: string | null }> {
    await handleProcessDripWorkflows(db);
    expect((await jobs()).filter((p) => p.type === 'send-automation-email')).toEqual([]);
    return db
      .selectFrom('workflow_runs')
      .select(['status', 'error'])
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
  }

  /** Somebody on file whose second address is the one typed on the join form. */
  async function addPersonWithSecondAddress(values: object = {}): Promise<string> {
    const [id] = (await addPeople(w, 'Paula')) as [string];
    await db
      .updateTable('persons')
      .set({ email2: email, ...values })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .execute();
    return id;
  }

  it('starts the "Person created" automations and is sent to Zapier', async () => {
    await join();
    const [personId] = await peopleWith(email);
    expect(await enrolledIn(w, onCreated)).toEqual([personId]);
    expect(await toZapier()).toEqual([expect.objectContaining({ id: personId, first_name: 'Vol', email })]);
  });

  it('is announced once when they ask for a second code', async () => {
    await join();
    await join();
    expect(await enrolledIn(w, onCreated)).toEqual(await peopleWith(email));
    expect(await toZapier()).toHaveLength(1);
  });

  it('is not announced when they were on file already', async () => {
    const [personId] = (await addPeople(w, 'Olga')) as [string];
    await db
      .updateTable('persons')
      .set({ email })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', personId)
      .execute();
    await join();
    expect(await peopleWith(email)).toEqual([personId]);
    expect(await enrolledIn(w, onCreated)).toEqual([]);
    expect(await toZapier()).toEqual([]);
  });

  it('leaves nothing behind when the sign-up is not saved', async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockRejectedValue(new Error('no mail'));
    await expect(join()).rejects.toThrow('no mail');
    expect(await peopleWith(email)).toEqual([]);
    expect(await enrolledIn(w, onCreated)).toEqual([]);
    expect(await toZapier()).toEqual([]);
  });

  describe('who may be emailed because of it', () => {
    it('control: an ordinary newcomer passes the consent checks', async () => {
      await join();
      // The next check after consent. This workspace has no sending domain.
      expect((await emailStep()).error).toMatch(/^Verify a sending domain/);
    });

    it('not a suppressed address', async () => {
      await db
        .insertInto('email_suppressions')
        .values({ tenant_id: w.tenantId, email, reason: 'spam_complaint' })
        .execute();
      await join();
      expect(await emailStep()).toMatchObject({ status: 'skipped', error: expect.stringMatching(/suppressed/) });
    });

    it('not the second address of somebody marked do not contact', async () => {
      await addPersonWithSecondAddress({ do_not_contact: true });
      await join();
      expect(await emailStep()).toMatchObject({ status: 'skipped', error: expect.stringMatching(/do-not-contact/) });
    });

    it('not the second address of somebody who unsubscribed', async () => {
      const person_id = await addPersonWithSecondAddress();
      const by = { createdby_id: w.userId, updatedby_id: w.userId };
      await db
        .insertInto('campaign_subscriptions')
        .values({
          tenant_id: w.tenantId,
          campaign_id: w.campaignId,
          person_id,
          email: 'paula@example.com',
          status: 'unsubscribed',
          ...by,
        })
        .execute();
      await join();
      expect(await emailStep()).toMatchObject({ status: 'skipped', error: expect.stringMatching(/unsubscribed/) });
    });

    it('control: the second address of somebody else without such a mark', async () => {
      await addPersonWithSecondAddress();
      await join();
      expect((await emailStep()).error).toMatch(/^Verify a sending domain/);
    });
  });
});
