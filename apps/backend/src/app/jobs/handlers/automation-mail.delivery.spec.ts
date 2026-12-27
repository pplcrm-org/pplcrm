import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { NewsletterEmailService, NewsletterSendError } from '../../lib/mail/newsletter-mail.service';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { handleSendAutomationEmail } from './automation-mail.handlers';

/**
 * The job that hands one automation email to the mail provider, on real rows. The email can wait for
 * hours between the step and this job, so everything that forbids it must be asked again here.
 */
const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const AMIRA = 'amira@example.org';
const LINK = 'https://api.test/api/unsubscribe/token';

describe('the delivery of an automation email', () => {
  const ctx = useTestTransaction();
  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;
  const savedSubuser = env.sendgridFreeTierSubuser;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let personId: string;
  let workflowId: string;
  let runId: string;
  let send: MockInstance<NewsletterEmailService['sendNewsletter']>;

  const audit = () => ({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId });
  const set = (key: string, value: unknown): Promise<unknown> =>
    db()
      .insertInto('settings')
      .values({ tenant_id: tenantId, key, value: JSON.stringify(value) })
      .execute();
  const change = (values: object): Promise<unknown> =>
    db().updateTable('tenants').set(values).where('id', '=', tenantId).execute();
  const deliver = (values: object = {}): Promise<void> =>
    handleSendAutomationEmail(ctx.trx, {
      tenantId,
      workflowRunId: runId,
      to: AMIRA,
      subject: 'Thanks',
      html: '<p>Thank you!</p>',
      text: 'Thank you!',
      unsubscribeUrl: LINK,
      messageClass: 'relationship',
      meterOnSend: true,
      ...values,
    });
  const run = (): Promise<{ status: string; error: string | null }> =>
    db().selectFrom('workflow_runs').select(['status', 'error']).where('id', '=', runId).executeTakeFirstOrThrow();
  const metered = (): Promise<object[]> =>
    db()
      .selectFrom('newsletter_send_log')
      .select(['recipient_count', 'source'])
      .where('tenant_id', '=', tenantId)
      .execute();

  beforeEach(async () => {
    [tenantId, userId, campaignId, personId, workflowId] = [randomId(), randomId(), randomId(), randomId(), randomId()];
    const householdId = randomId();
    await db()
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Delivery', subscription_plan: 'grassroots', subscription_status: 'active' })
      .execute();
    await db()
      .insertInto('authusers')
      .values({
        ...audit(),
        id: userId,
        email: `d${userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        verified: true,
      })
      .execute();
    await db()
      .insertInto('campaigns')
      .values({ ...audit(), id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db()
      .insertInto('households')
      .values({ ...audit(), id: householdId, campaign_id: campaignId })
      .execute();
    await db()
      .insertInto('persons')
      .values({ ...audit(), id: personId, campaign_id: campaignId, household_id: householdId, email: AMIRA })
      .execute();
    await db()
      .insertInto('workflows')
      .values({ ...audit(), id: workflowId, name: 'Welcome', trigger_type: 'new_unsubscriber', status: 'active' })
      .execute();
    const enrollment = await db()
      .insertInto('workflow_enrollments')
      .values({ tenant_id: tenantId, workflow_id: workflowId, person_id: personId, status: 'active' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const stored = await db()
      .insertInto('workflow_runs')
      .values({
        tenant_id: tenantId,
        workflow_id: workflowId,
        enrollment_id: enrollment.id,
        person_id: personId,
        step_number: 1,
        step_kind: 'send_email',
        status: 'pending',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    runId = String(stored.id);
    await set('communications.default_from_email', 'team@riverside.example');
    await set('communications.default_from_name', 'Riverside');
    await set('organization.address', '12 Main St, Ottawa');
    send = vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockResolvedValue(1);
  });

  afterEach(() => {
    env.sendgridFreeTierSubuser = savedSubuser;
    vi.restoreAllMocks();
  });

  it('sends it once from the workspace, with a way to unsubscribe, and counts it', async () => {
    await deliver();

    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]?.[0];
    expect(message).toMatchObject({
      fromEmail: 'team@riverside.example',
      fromName: 'Riverside',
      recipients: [{ email: AMIRA, listUnsubscribeUrl: LINK }],
      subject: 'Thanks',
      tenantId,
      customArgs: { workflow_run_id: runId },
    });
    expect(message?.html).toContain(`href="${LINK}"`);
    expect(message?.html).toContain('12 Main St, Ottawa');
    expect(message?.text).toContain(LINK);
    expect(await run()).toEqual({ status: 'success', error: null });
    expect(await metered()).toEqual([{ recipient_count: 1, source: 'automation' }]);
  });

  it('sends nothing more when the job runs again after it was sent', async () => {
    await deliver();
    await deliver();

    expect(send).toHaveBeenCalledTimes(1);
    expect(await metered()).toHaveLength(1);
  });

  it('sends nothing more when it is not known whether the first try arrived', async () => {
    send.mockRejectedValueOnce(new NewsletterSendError('timed out', true));
    await deliver();
    await deliver();

    expect(send).toHaveBeenCalledTimes(1);
    expect((await run()).status).toBe('failed');
  });

  it.each([
    ['was suspended', { suspended_at: new Date('2026-01-01T00:00:00Z') }],
    ['had its sending paused', { sending_paused_at: new Date('2026-01-01T00:00:00Z') }],
    ['did not pay', { subscription_status: 'past_due' }],
  ])('sends nothing when the workspace %s since the email was queued', async (_state, values) => {
    await change(values);

    await deliver();

    expect(send).not.toHaveBeenCalled();
    expect(await run()).toEqual({ status: 'skipped', error: expect.stringMatching(/blocked for this workspace/) });
    expect(await metered()).toEqual([]);
  });

  it.each([
    [
      'was marked do-not-contact',
      () => db().updateTable('persons').set({ do_not_contact: true }).where('id', '=', personId).execute(),
      /do-not-contact/,
    ],
    [
      'complained about spam',
      () =>
        db()
          .insertInto('email_suppressions')
          .values({ tenant_id: tenantId, email: AMIRA, reason: 'spam_complaint' })
          .execute(),
      /suppressed/,
    ],
  ])('sends nothing when the recipient %s since the email was queued', async (_state, prepare, reason) => {
    await prepare();

    await deliver();

    expect(send).not.toHaveBeenCalled();
    expect(await run()).toEqual({ status: 'skipped', error: expect.stringMatching(reason) });
    expect(await metered()).toEqual([]);
  });

  describe('to somebody who unsubscribed from everything', () => {
    beforeEach(() =>
      db()
        .insertInto('email_opt_outs')
        .values({ tenant_id: tenantId, email: AMIRA, person_id: personId, opted_out_at: new Date() })
        .execute(),
    );

    it('sends the goodbye email that the unsubscribe started', async () => {
      await deliver();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('sends no email of any other automation', async () => {
      await db()
        .updateTable('workflows')
        .set({ trigger_type: 'donation_received' })
        .where('id', '=', workflowId)
        .execute();

      await deliver();

      expect(send).not.toHaveBeenCalled();
      expect(await run()).toEqual({ status: 'skipped', error: 'Contact has unsubscribed from your emails' });
    });
  });

  it('never sends from another address when the workspace has none', async () => {
    await db()
      .deleteFrom('settings')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'communications.default_from_email')
      .execute();

    await expect(deliver()).rejects.toThrow(/No From address is set/);

    expect(send).not.toHaveBeenCalled();
    expect((await run()).status).toBe('failed');
  });

  it('uses the Reply-to only after it was verified', async () => {
    await set('communications.reply_to', 'Office@riverside.example');
    await deliver();
    expect(send.mock.calls[0]?.[0].replyTo).toBeUndefined();

    await set('communications.verified_emails', ['office@riverside.example']);
    await db().updateTable('workflow_runs').set({ status: 'pending' }).where('id', '=', runId).execute();
    await deliver();
    expect(send.mock.calls[1]?.[0].replyTo).toBe('office@riverside.example');
  });

  it('keeps the mail of Free workspaces apart from that of paying ones', async () => {
    env.sendgridFreeTierSubuser = 'free-pool';
    await deliver();
    expect(send.mock.calls[0]?.[0].subuserUsername).toBeUndefined();

    await change({ subscription_plan: 'free' });
    await db().updateTable('workflow_runs').set({ status: 'pending' }).where('id', '=', runId).execute();
    await deliver();
    expect(send.mock.calls[1]?.[0].subuserUsername).toBe('free-pool');
  });
});
