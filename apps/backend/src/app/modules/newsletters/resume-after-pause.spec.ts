import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { applyAutomationTripwires, applyEngagementTripwires } from './send-guards';

/**
 * A06-2. Support reviews a paused workspace and clears the pause, and the newsletter is
 * sent on from where it stopped. The bounces that support has already reviewed must not pause the
 * workspace again.
 */
describe('a pause that support has lifted', () => {
  const db = (BaseRepository as any)._db;
  const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
  const RECIPIENTS = 100;
  const [tenantId, userId, campaignId, newsletterId] = [rand(), rand(), rand(), rand()];

  const addEvents = (event_type: string, count: number, prefix: string): Promise<unknown> =>
    db
      .insertInto('newsletter_events')
      .values(
        Array.from({ length: count }, (_, i) => ({
          tenant_id: tenantId,
          newsletter_id: newsletterId,
          email: `${prefix}${i}@example.com`,
          event_type,
          sg_event_id: `sg-${rand()}-${i}`,
          bounce_type: event_type === 'bounce' ? 'bounce' : null,
          timestamp: new Date(),
        })),
      )
      .execute();
  const pausedAt = async (): Promise<Date | null> =>
    (await db.selectFrom('tenants').select('sending_paused_at').where('id', '=', tenantId).executeTakeFirstOrThrow())
      .sending_paused_at;
  /** What the send job stores after a batch was handed to SendGrid. */
  const logSent = (recipient_count: number): Promise<unknown> =>
    db
      .insertInto('newsletter_send_log')
      .values({ tenant_id: tenantId, newsletter_id: newsletterId, recipient_count })
      .execute();
  const setNewsletter = (values: Record<string, unknown>): Promise<unknown> =>
    db
      .updateTable('newsletters')
      .set(values)
      .where('tenant_id', '=', tenantId)
      .where('id', '=', newsletterId)
      .execute();
  /** The support action in the sending-guards skill. */
  const lift = (): Promise<unknown> =>
    db
      .updateTable('tenants')
      .set({
        sending_paused_at: null,
        sending_paused_reason: null,
        suspended_at: null,
        sending_resumed_at: sql`clock_timestamp()`,
      })
      .where('id', '=', tenantId)
      .execute();

  beforeEach(async () => {
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T', subscription_plan: 'movement' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `resume-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        ...audit,
        id: newsletterId,
        campaign_id: campaignId,
        name: 'June',
        status: 'sending',
        total_recipients: RECIPIENTS,
        delivered_count: RECIPIENTS,
      })
      .execute();
  });

  afterEach(async () => {
    for (const table of [
      'background_jobs',
      'notifications',
      'newsletter_send_log',
      'workflow_runs',
      'workflows',
      'newsletter_events',
      'newsletters',
      'campaigns',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('control: six bounces of 100 pause the workspace, and it stays open after support lifts the pause', async () => {
    await addEvents('bounce', 6, 'b');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    expect(await pausedAt()).not.toBeNull();
    await lift();
    expect(await pausedAt()).toBeNull();
  });

  it('an open of the same newsletter does not pause it again', async () => {
    await addEvents('bounce', 6, 'b');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    await lift();

    await addEvents('open', 1, 'o');
    // The webhook does this for every newsletter named in a delivery, whatever the event type.
    await applyEngagementTripwires(db, tenantId, newsletterId);

    expect(await pausedAt()).toBeNull();
  });

  it('new bounces after it pause the workspace again', async () => {
    await addEvents('bounce', 6, 'b');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    await lift();

    await logSent(RECIPIENTS);
    await addEvents('bounce', 5, 'new');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    expect(await pausedAt()).toBeNull(); // 5 of 100 is the limit

    await addEvents('bounce', 1, 'one-more');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    expect(await pausedAt()).not.toBeNull();
  });

  it('after it, a send in progress is judged on the emails sent after it', async () => {
    await setNewsletter({ total_recipients: 10_000, delivered_count: 100 });
    await addEvents('bounce', 6, 'b');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    await lift();

    // Nothing was sent since: three late bounces are not a sample.
    await addEvents('bounce', 3, 'late');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    expect(await pausedAt()).toBeNull();

    await logSent(40);
    await applyEngagementTripwires(db, tenantId, newsletterId);
    expect(await pausedAt()).not.toBeNull(); // 3 of 40
  });

  it('a delivery after a lifted suspension does not suspend it again', async () => {
    const suspendedAt = async () =>
      (await db.selectFrom('tenants').select('suspended_at').where('id', '=', tenantId).executeTakeFirstOrThrow())
        .suspended_at;
    await addEvents('spamreport', 2, 's');
    await applyEngagementTripwires(db, tenantId, newsletterId);
    expect(await suspendedAt()).not.toBeNull();
    await lift();

    await addEvents('delivered', 1, 'd');
    await applyEngagementTripwires(db, tenantId, newsletterId);

    expect(await suspendedAt()).toBeNull();
  });

  it('automation bounces from before it do not count either', async () => {
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    const log = (created_at: Date) =>
      db
        .insertInto('newsletter_send_log')
        .values({ tenant_id: tenantId, source: 'automation', recipient_count: 100, created_at })
        .execute();
    const workflowId = rand();
    await db
      .insertInto('workflows')
      .values({ ...audit, id: workflowId, name: 'Welcome', trigger_type: 'manual' })
      .execute();
    const addRuns = (count: number) =>
      db
        .insertInto('workflow_runs')
        .values(
          Array.from({ length: count }, () => ({
            tenant_id: tenantId,
            workflow_id: workflowId,
            step_kind: 'send_email',
            status: 'success',
            bounced_at: new Date(),
          })),
        )
        .execute();

    await log(new Date());
    await addRuns(6);
    await applyAutomationTripwires(db, tenantId);
    expect(await pausedAt()).not.toBeNull();
    await lift();

    await log(new Date(Date.now() + 1000));
    await applyAutomationTripwires(db, tenantId);
    expect(await pausedAt()).toBeNull();
  });
});

/**
 * P2-3. The hourly limits spread a large send over hours. While it is being sent, the bounce and
 * complaint rates are taken over the emails sent so far, not over the whole audience.
 */
describe('the bounce pause while a newsletter is being sent', () => {
  const db = (BaseRepository as any)._db;
  const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
  const AUDIENCE = 10_000;
  const [tenantId, userId, campaignId, newsletterId] = [rand(), rand(), rand(), rand()];

  const addBounces = (count: number): Promise<unknown> =>
    db
      .insertInto('newsletter_events')
      .values(
        Array.from({ length: count }, (_, i) => ({
          tenant_id: tenantId,
          newsletter_id: newsletterId,
          email: `gone${i}@example.com`,
          event_type: 'bounce',
          sg_event_id: `sg-${rand()}-${i}`,
          bounce_type: 'bounce',
          timestamp: new Date(),
        })),
      )
      .execute();
  const logSent = (recipient_count: number): Promise<unknown> =>
    db
      .insertInto('newsletter_send_log')
      .values({ tenant_id: tenantId, newsletter_id: newsletterId, recipient_count })
      .execute();
  const setNewsletter = (values: Record<string, unknown>): Promise<unknown> =>
    db
      .updateTable('newsletters')
      .set(values)
      .where('tenant_id', '=', tenantId)
      .where('id', '=', newsletterId)
      .execute();
  const paused = async (): Promise<boolean> => {
    await applyEngagementTripwires(db, tenantId, newsletterId);
    const tenant = await db
      .selectFrom('tenants')
      .select('sending_paused_at')
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    return tenant.sending_paused_at !== null;
  };

  beforeEach(async () => {
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T', subscription_plan: 'grassroots' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `progress-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        ...audit,
        id: newsletterId,
        campaign_id: campaignId,
        name: 'June',
        status: 'sending',
        total_recipients: AUDIENCE,
      })
      .execute();
  });

  afterEach(async () => {
    for (const table of [
      'background_jobs',
      'notifications',
      'newsletter_send_log',
      'newsletter_events',
      'newsletters',
      'campaigns',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('pauses on six bounces of the first 100 emails of a large audience', async () => {
    await setNewsletter({ delivered_count: 100 });
    await logSent(100);
    await addBounces(5);
    expect(await paused()).toBe(false); // 5 of 100 is the limit
    await addBounces(6);
    expect(await paused()).toBe(true);
  });

  it.each(['queuing', 'paused'])('does the same while the newsletter is %s', async (status) => {
    await setNewsletter({ status, delivered_count: 100 });
    await addBounces(6);
    expect(await paused()).toBe(true);
  });

  it('counts the emails sent when the statistics have replaced them with the deliveries', async () => {
    // Every address bounced: the statistics that run before this check store 0 deliveries.
    await setNewsletter({ delivered_count: 0 });
    await logSent(100);
    await addBounces(6);
    expect(await paused()).toBe(true);
  });

  it('does nothing while fewer than the minimum sample were sent', async () => {
    await addBounces(19);
    expect(await paused()).toBe(false); // the batch is not recorded yet
    await setNewsletter({ delivered_count: 19 });
    expect(await paused()).toBe(false);
    await setNewsletter({ delivered_count: 20 });
    expect(await paused()).toBe(true);
  });

  it('never divides by more than the audience', async () => {
    await setNewsletter({ total_recipients: 100, delivered_count: 100 });
    await logSent(100);
    await logSent(100); // a batch that was logged twice
    await addBounces(6);
    expect(await paused()).toBe(true);
  });

  it('takes the rate over the whole audience once the newsletter is sent', async () => {
    await setNewsletter({ status: 'sent', delivered_count: 100 });
    await addBounces(6);
    expect(await paused()).toBe(false);
    await setNewsletter({ total_recipients: 100 });
    expect(await paused()).toBe(true);
  });
});
