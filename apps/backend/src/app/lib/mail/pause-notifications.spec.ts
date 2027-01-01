import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pauseNewsletterAfterFailedJob, pauseNewsletterSend } from '../jobs/newsletter-send-state';
import { BaseRepository } from '../base.repo';
import { notifyNewsletterReturnedToDraft } from './pause-notifications';
import {
  applyAutomationTripwires,
  applyEngagementTripwires,
  pauseTenantSending,
  suspendTenant,
} from '../../modules/newsletters/send-guards';

/**
 * An automatic pause tells the newsletter's creator and every Owner and Admin, once each, with a bell
 * entry and an email written in the same transaction as the pause.
 */
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const RECIPIENTS = 100;

describe('automatic sending pauses are announced', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let owner: string;
  let admin: string;
  let creator: string;
  let campaignId: string;
  let newsletterId: string;

  beforeEach(async () => {
    tenantId = rand();
    campaignId = rand();
    newsletterId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Pause Tenant', subscription_plan: 'movement' })
      .execute();
    owner = await addUser('owner');
    admin = await addUser('admin');
    creator = await addUser('user');
    // None of these may be told.
    await addUser('user');
    await addUser('admin', { deactivated_at: new Date() });
    await addUser('admin', { deleted_at: new Date() });
    const audit = { createdby_id: creator, updatedby_id: creator };
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: owner, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'June <update>',
        status: 'sending',
        total_recipients: RECIPIENTS,
        delivered_count: RECIPIENTS,
        ...audit,
      })
      .execute();
  });

  afterEach(async () => {
    for (const table of [
      'background_jobs',
      'notifications',
      'newsletter_events',
      'newsletter_send_log',
      'workflow_runs',
      'workflows',
      'newsletters',
      'campaigns',
      'sessions',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function addUser(role: string, extra: object = {}): Promise<string> {
    const id = rand();
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `pause-${id}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: role,
        role,
        verified: true,
        createdby_id: id,
        updatedby_id: id,
        ...extra,
      })
      .execute();
    return id;
  }

  async function addEvents(type: string, count: number): Promise<void> {
    await db
      .insertInto('newsletter_events')
      .values(
        Array.from({ length: count }, (_, i) => ({
          tenant_id: tenantId,
          newsletter_id: newsletterId,
          email: `r${i}@example.com`,
          event_type: type,
          sg_event_id: `sg-${rand()}-${i}`,
          bounce_type: type === 'bounce' ? 'bounce' : null,
          timestamp: new Date(),
        })),
      )
      .execute();
  }

  const bells = (): Promise<any[]> =>
    db.selectFrom('notifications').selectAll().where('tenant_id', '=', tenantId).execute();
  const mails = async (): Promise<any[]> =>
    (await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute())
      .map((row: any) => row.payload)
      .filter((payload: any) => payload.type === 'send-transactional-email');
  const tenant = (): Promise<any> =>
    db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirstOrThrow();

  async function expectToldOnce(userIds: string[]): Promise<void> {
    expect((await bells()).map((row) => String(row.user_id)).sort()).toEqual([...userIds].sort());
    expect((await mails()).map((mail) => mail.to).sort()).toEqual(
      userIds.map((id) => `pause-${id}@example.com`).sort(),
    );
  }

  it('a hard-bounce pause names the newsletter, the reason and the next step', async () => {
    await addEvents('bounce', 6);
    await applyEngagementTripwires(db, tenantId, newsletterId);
    // SendGrid reports bounces in many deliveries; the next one finds the workspace already paused.
    await applyEngagementTripwires(db, tenantId, newsletterId);

    await expectToldOnce([owner, admin, creator]);
    const [bell] = await bells();
    expect(bell).toMatchObject({ type: 'sending_paused', link: `/newsletters/${newsletterId}`, read: false });
    expect(bell.message).toContain('"June <update>"');
    expect(bell.message).toContain('5%');
    expect(bell.message).toContain('hello@pplcrm.com');
    const [mail] = await mails();
    expect(mail.html).toContain('June &lt;update&gt;');
    expect(mail.html).not.toContain('<update>');
    expect(mail.audience).toBe('staff');
  });

  it('a spam-complaint suspension is announced once, by mail that a suspended workspace still receives', async () => {
    await addEvents('spamreport', 2);
    await applyEngagementTripwires(db, tenantId, newsletterId);
    await applyEngagementTripwires(db, tenantId, newsletterId);

    await expectToldOnce([owner, admin, creator]);
    expect((await bells())[0].message).toContain('suspended');
    expect((await mails()).every((mail) => mail.audience === 'account')).toBe(true);
  });

  it('a suspension after a pause is a second notice', async () => {
    await pauseTenantSending(db, tenantId, `hard_bounce_rate:${newsletterId}`);
    await suspendTenant(db, tenantId, `spam_complaint_rate:${newsletterId}`);
    expect(await bells()).toHaveLength(6);
  });

  it('an automation pause tells Owners and Admins', async () => {
    await db
      .insertInto('newsletter_send_log')
      .values({ tenant_id: tenantId, recipient_count: RECIPIENTS, source: 'automation' })
      .execute();
    const workflowId = rand();
    await db
      .insertInto('workflows')
      .values({
        id: workflowId,
        tenant_id: tenantId,
        name: 'Welcome',
        trigger_type: 'contact_created',
        status: 'active',
        createdby_id: owner,
        updatedby_id: owner,
      })
      .execute();
    await db
      .insertInto('workflow_runs')
      .values(
        Array.from({ length: 6 }, () => ({
          tenant_id: tenantId,
          workflow_id: workflowId,
          step_number: 1,
          step_kind: 'send_email',
          status: 'success',
          bounced_at: new Date(),
        })),
      )
      .execute();
    await applyAutomationTripwires(db, tenantId);
    await expectToldOnce([owner, admin]);
    expect((await bells())[0].message).toContain('automation');
  });

  it('the notices are undone with the pause', async () => {
    await expect(
      BaseRepository.dbInstance.transaction().execute(async (trx) => {
        await pauseTenantSending(trx, tenantId, `import_bad_email_rate:${rand()}`);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect((await tenant()).sending_paused_at).toBeNull();
    expect(await bells()).toHaveLength(0);
    expect(await mails()).toHaveLength(0);
  });

  it('a newsletter stopped by the workspace pause tells only its own creator, who was not told yet', async () => {
    const other = rand();
    const otherCreator = await addUser('user');
    await db
      .insertInto('newsletters')
      .values({
        id: other,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'July update',
        status: 'sending',
        createdby_id: otherCreator,
        updatedby_id: otherCreator,
      })
      .execute();
    await pauseTenantSending(db, tenantId, `hard_bounce_rate:${newsletterId}`);

    await pauseNewsletterSend(db, { tenantId, newsletterId }, 'workspace_blocked');
    await pauseNewsletterSend(db, { tenantId, newsletterId: other }, 'workspace_blocked');

    await expectToldOnce([owner, admin, creator, otherCreator]);
    const bell = (await bells()).find((row) => String(row.user_id) === otherCreator);
    expect(bell.title).toContain('July update');
  });

  it('a failed payment that stops a newsletter points to billing', async () => {
    await pauseNewsletterSend(db, { tenantId, newsletterId }, 'payment');
    // Already paused: nothing happens, so nobody is told again.
    await pauseNewsletterSend(db, { tenantId, newsletterId }, 'payment');
    await expectToldOnce([owner, admin, creator]);
    expect((await bells())[0]).toMatchObject({ type: 'newsletter_paused', link: `/newsletters/${newsletterId}` });
    expect((await bells())[0].message).toContain('Workspace → Billing');
  });

  it('a send that was given up tells people they can resume it', async () => {
    await pauseNewsletterAfterFailedJob(db, {
      type: 'send-newsletter',
      tenantId,
      newsletterId,
      userId: creator,
      offset: 0,
      cursor: null,
    });
    await expectToldOnce([owner, admin, creator]);
    expect((await bells())[0].message).toContain('Resume sending');
  });

  it('a newsletter returned to draft by the content check tells only the person who sent it', async () => {
    const sender = await addUser('user');
    const notify = (senderId: string, refusal: string | null) =>
      db
        .transaction()
        .execute((trx: any) => notifyNewsletterReturnedToDraft(trx, { tenantId, newsletterId, senderId, refusal }));

    await notify(sender, 'Deliverability score 42');
    await expectToldOnce([sender]);
    expect((await bells())[0]).toMatchObject({ type: 'newsletter_not_sent', link: `/newsletters/${newsletterId}` });
    expect((await bells())[0].message).toContain('Deliverability score 42');
  });

  it('Owners and Admins are told instead when that person has left', async () => {
    const gone = await addUser('user', { deactivated_at: new Date() });
    await db
      .transaction()
      .execute((trx: any) =>
        notifyNewsletterReturnedToDraft(trx, { tenantId, newsletterId, senderId: gone, refusal: null }),
      );
    await expectToldOnce([owner, admin]);
    expect((await bells())[0].message).toContain("couldn't finish checking");
  });

  it('someone who is both creator and Owner is told once', async () => {
    await db.updateTable('newsletters').set({ createdby_id: owner }).where('id', '=', newsletterId).execute();
    await pauseTenantSending(db, tenantId, `hard_bounce_rate:${newsletterId}`);
    await expectToldOnce([owner, admin]);
  });
});
