import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { handleDetectLapsedSupporters } from '../../jobs/handlers/workflows.handlers';
import { runImportEmailVerification } from '../../jobs/handlers/import-verification';
import { EmailVerifierService } from '../../lib/mail/email-verifier.service';
import { CampaignSubscriptionsRepo } from '../campaigns/repositories/campaign-subscriptions.repo';
import { DonorPortalController } from '../donor-portal/controller';
import { PersonsService } from '../persons/services/persons.service';
import { WorkflowsController } from '../workflows/controller';
import { NewslettersController } from './controller';

// The daily sweep queues its own next run; that row would outlive this file.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

/**
 * One address is one address, whatever capitals each side has. Every case here has the stored person,
 * the stored suppression and the stored event in a different combination of capitals.
 */
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('addresses are matched whatever their capitals', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let personId: string;
  let newsletterId: string;
  let personEmail: string;
  let audit: { createdby_id: string; updatedby_id: string };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    personId = rand();
    newsletterId = rand();
    personEmail = `Jane.Doe-${tenantId}@Example.com`;
    audit = { createdby_id: userId, updatedby_id: userId };
    const householdId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Case Tenant', subscription_plan: 'grassroots', slug: `case-${tenantId}` })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `case-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .execute();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Jane',
        last_name: 'Doe',
        email: personEmail,
        ...audit,
      })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'June',
        subject: 'June',
        status: 'sent',
        ...audit,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'email_suppressions',
      'newsletter_events',
      'person_newsletter_engagements',
      'campaign_subscriptions',
      'workflow_steps',
      'workflows',
      'newsletters',
      'persons',
      'households',
      'campaigns',
      'user_activity',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const suppress = (email: string): Promise<unknown> =>
    db.insertInto('email_suppressions').values({ tenant_id: tenantId, email, reason: 'hard_bounce' }).execute();
  const addEvent = (email: string, type: string): Promise<unknown> =>
    db
      .insertInto('newsletter_events')
      .values({
        tenant_id: tenantId,
        newsletter_id: newsletterId,
        email,
        event_type: type,
        sg_event_id: `sg-${rand()}`,
        timestamp: new Date(),
      })
      .execute();
  const addRollup = (email: string, values: object): Promise<unknown> =>
    db
      .insertInto('person_newsletter_engagements')
      .values({
        tenant_id: tenantId,
        newsletter_id: newsletterId,
        email,
        open_count: 0,
        click_count: 0,
        has_unsubscribed: false,
        hard_bounced: false,
        soft_bounced: false,
        ...values,
      })
      .execute();

  it.each([
    ['lowercase', (email: string) => email.toLowerCase()],
    ['upper-case', (email: string) => email.toUpperCase()],
  ])('the person page shows a suppression stored in %s', async (_name, stored) => {
    await suppress(stored(personEmail));
    const rows = await new CampaignSubscriptionsRepo().getSuppressions({ tenant_id: tenantId, email: personEmail });
    expect(rows.map((row) => row.reason)).toEqual(['hard_bounce']);
  });

  it('the giving portal shows a suppression stored with other capitals', async () => {
    await suppress(personEmail.toUpperCase());
    const summary = await new DonorPortalController().getSummary({
      id: rand(),
      tenant_id: tenantId,
      person_id: personId,
    } as any);
    expect(summary).toMatchObject({ email_suppressed: true });
  });

  it('an import counts an address suppressed with other capitals as already suppressed', async () => {
    await suppress(personEmail.toUpperCase());
    const verifier = new EmailVerifierService();
    vi.spyOn(verifier, 'verifyDomains').mockResolvedValue(new Map([['example.com', 'ok']]) as any);
    const summary = await runImportEmailVerification(
      db,
      { tenant_id: tenantId, import_id: rand(), user_id: userId },
      [{ email: personEmail, email2: null }] as any,
      verifier,
    );
    expect(summary?.already_suppressed).toBe(1);
  });

  it.each([
    ['lowercase', (email: string) => email.toLowerCase()],
    ['the capitals on the person', (email: string) => email],
  ])('the person page lists an unsubscribe event stored in %s', async (_name, stored) => {
    await addEvent(stored(personEmail), 'unsubscribe');
    const activity = await new PersonsService().getPersonActivity(personId, {
      tenant_id: tenantId,
      user_id: userId,
    } as any);
    expect(activity.newsletters.map((event: any) => event.event_type)).toEqual(['unsubscribe']);
  });

  it('the report counts one person once when the stored capitals differ', async () => {
    await addRollup(personEmail, { has_unsubscribed: true, open_count: 1 });
    await addEvent(personEmail.toLowerCase(), 'unsubscribe');
    const report = await new NewslettersController().getReport(tenantId, newsletterId);
    expect(report.unsubscribes.total).toBe(1);
  });

  it.each([
    ['a recent open', () => addEvent(personEmail.toLowerCase(), 'open')],
    ['a rolled-up open', () => addRollup(personEmail.toLowerCase(), { open_count: 1, last_opened_at: new Date() })],
  ])('someone with %s is not treated as lapsed', async (_name, engage) => {
    const workflowId = rand();
    await db
      .insertInto('workflows')
      .values({
        id: workflowId,
        tenant_id: tenantId,
        name: 'Win back',
        trigger_type: 'supporter_lapsed',
        trigger_event_id: '30',
        status: 'active',
        ...audit,
      })
      .execute();
    await db
      .insertInto('workflow_steps')
      .values({
        tenant_id: tenantId,
        workflow_id: workflowId,
        step_number: 1,
        kind: 'wait',
        config: '{}',
        delay_days: 1,
        delay_unit: 'days',
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaign_subscriptions')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        email: personEmail,
        status: 'subscribed',
        consent_at: new Date('2026-01-01T00:00:00Z'),
        ...audit,
      })
      .execute();
    const enrolled = vi.spyOn(WorkflowsController.prototype, 'enrollIfConditionsMet').mockResolvedValue(true);
    const mine = () => enrolled.mock.calls.filter(([tenant]) => tenant === tenantId);

    await handleDetectLapsedSupporters(db);
    expect(mine()).toHaveLength(1); // control: with no engagement this person is lapsed

    enrolled.mockClear();
    await engage();
    await handleDetectLapsedSupporters(db);
    expect(mine()).toHaveLength(0);
  });
});
