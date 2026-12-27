import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { type AutomationSendContext, resolveAutomationSendConsent } from './automation-consent';

/**
 * Who an automation may email. On real rows, because every one of these rules is a filter in SQL: a
 * stand-in for the database answers the same whether the filter is there or not.
 */
const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const AMIRA = 'amira@example.org';
const BOTH = ['relationship', 'marketing'] as const;

const SUPPRESSED = { ok: false, reason: 'Address previously bounced or complained — suppressed' };
const DO_NOT_CONTACT = { ok: false, reason: 'Contact is marked do-not-contact for email' };
const UNSUBSCRIBED = { ok: false, reason: 'Contact has unsubscribed from your emails' };
const ALLOWED = { ok: true };

describe('resolveAutomationSendConsent', () => {
  const ctx = useTestTransaction();
  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;

  interface Workspace {
    tenantId: string;
    userId: string;
    campaignId: string;
    householdId: string;
  }
  let w: Workspace;
  let amira: string;

  async function seedWorkspace(): Promise<Workspace> {
    const seed = { tenantId: randomId(), userId: randomId(), campaignId: randomId(), householdId: randomId() };
    const by = { tenant_id: seed.tenantId, createdby_id: seed.userId, updatedby_id: seed.userId };
    await db().insertInto('tenants').values({ id: seed.tenantId, name: 'Consent' }).execute();
    await db()
      .insertInto('authusers')
      .values({
        ...by,
        id: seed.userId,
        email: `c${seed.userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        verified: true,
      })
      .execute();
    await db()
      .insertInto('campaigns')
      .values({ ...by, id: seed.campaignId, admin_id: seed.userId, name: 'Office' })
      .execute();
    await db()
      .insertInto('households')
      .values({ ...by, id: seed.householdId, campaign_id: seed.campaignId })
      .execute();
    return seed;
  }
  const audit = (of = w) => ({ tenant_id: of.tenantId, createdby_id: of.userId, updatedby_id: of.userId });

  async function addPerson(values: object, of = w): Promise<string> {
    const id = randomId();
    await db()
      .insertInto('persons')
      .values({ ...audit(of), id, campaign_id: of.campaignId, household_id: of.householdId, ...values })
      .execute();
    return id;
  }

  async function subscription(personId: string, status: string, of = w): Promise<void> {
    const campaignId = randomId();
    await db()
      .insertInto('campaigns')
      .values({ ...audit(of), id: campaignId, admin_id: of.userId, name: `Campaign ${campaignId}` })
      .execute();
    await db()
      .insertInto('campaign_subscriptions')
      .values({ ...audit(of), campaign_id: campaignId, person_id: personId, email: 'x@example.org', status })
      .execute();
  }

  const suppress = (email: string, reason = 'hard_bounce', of = w): Promise<unknown> =>
    db().insertInto('email_suppressions').values({ tenant_id: of.tenantId, email, reason }).execute();

  const optOut = (values: { email: string; person_id?: string; resubscribed_at?: Date }, of = w): Promise<unknown> =>
    db()
      .insertInto('email_opt_outs')
      .values({ tenant_id: of.tenantId, person_id: null, opted_out_at: new Date('2026-01-01T00:00:00Z'), ...values })
      .execute();

  const consent = (messageClass: (typeof BOTH)[number], context?: AutomationSendContext, email = AMIRA) =>
    resolveAutomationSendConsent(ctx.trx, w.tenantId, { id: amira, email }, messageClass, context);

  beforeEach(async () => {
    w = await seedWorkspace();
    amira = await addPerson({ first_name: 'Amira', email: AMIRA });
  });

  describe.each(BOTH)('%s email', (messageClass) => {
    beforeEach(() => subscription(amira, 'subscribed'));

    it('control: goes to a subscribed contact, whatever another workspace knows about the address', async () => {
      const other = await seedWorkspace();
      const same = await addPerson({ email: AMIRA, email2: AMIRA, do_not_contact: true }, other);
      await suppress(AMIRA, 'spam_complaint', other);
      await optOut({ email: AMIRA, person_id: same }, other);

      expect(await consent(messageClass)).toEqual(ALLOWED);
    });

    it.each(['hard_bounce', 'spam_complaint', 'invalid'])(
      'does not go to a suppressed address (%s)',
      async (reason) => {
        await suppress(AMIRA, reason);
        expect(await consent(messageClass, undefined, 'Amira@Example.org')).toEqual(SUPPRESSED);
      },
    );

    it.each([
      ['for everything', null, DO_NOT_CONTACT],
      ['for email', ['phone', 'email'], DO_NOT_CONTACT],
      ['for the phone only', ['phone'], ALLOWED],
    ])('a contact marked do-not-contact %s', async (_what, channels, expected) => {
      await db()
        .updateTable('persons')
        .set({ do_not_contact: true, do_not_contact_channels: channels })
        .where('id', '=', amira)
        .execute();
      expect(await consent(messageClass)).toEqual(expected);
    });

    it('does not go to the second address of somebody who is marked do-not-contact', async () => {
      await addPerson({ email: 'first@example.org', email2: AMIRA, do_not_contact: true });
      expect(await consent(messageClass)).toEqual(DO_NOT_CONTACT);
    });

    it.each(['the person', 'only the address'])(
      'does not go out after an unsubscribe of %s, although a subscription is left',
      async (of) => {
        await optOut(of === 'the person' ? { email: 'old@example.org', person_id: amira } : { email: AMIRA });
        expect(await consent(messageClass)).toEqual(UNSUBSCRIBED);
      },
    );

    it('goes out again after the person ended the unsubscribe', async () => {
      await optOut({ email: AMIRA, person_id: amira, resubscribed_at: new Date('2026-02-01T00:00:00Z') });
      expect(await consent(messageClass)).toEqual(ALLOWED);
    });

    it('goes out while one of several campaigns has the person as subscribed', async () => {
      await subscription(amira, 'unsubscribed');
      expect(await consent(messageClass)).toEqual(ALLOWED);
    });
  });

  describe('without any subscription in force', () => {
    it('somebody who never subscribed gets answers to what they did, and no marketing', async () => {
      expect(await consent('relationship')).toEqual(ALLOWED);
      expect(await consent('marketing')).toEqual({
        ok: false,
        reason: 'Marketing automations only email subscribed contacts — this contact has never subscribed',
      });
    });

    it.each(BOTH)(
      'somebody whose subscriptions all ended or are not confirmed gets no %s email',
      async (messageClass) => {
        await subscription(amira, 'unsubscribed');
        await subscription(amira, 'pending');
        // Of somebody else, so it does not count.
        await subscription(await addPerson({ email: 'other@example.org' }), 'subscribed');

        expect(await consent(messageClass)).toEqual(UNSUBSCRIBED);
      },
    );

    it.each([
      ['has unsubscribed from a campaign', 'unsubscribed', false],
      ['is subscribed', 'subscribed', true],
    ])('an address that is the second address of a contact who %s', async (_what, status, ok) => {
      const holder = await addPerson({ email: 'first@example.org', email2: AMIRA });
      await subscription(holder, status);
      expect((await consent('relationship')).ok).toBe(ok);
    });

    it.each([
      ['with the first address', 'first@example.org'],
      ['with an address the contact has no more', 'former@example.org'],
    ])(
      'an address that is the second address of a contact who unsubscribed from everything %s',
      async (_what, email) => {
        const holder = await addPerson({ email: 'first@example.org', email2: AMIRA });
        await optOut({ email, person_id: holder });
        expect((await consent('relationship')).ok).toBe(false);
      },
    );
  });

  describe('the one goodbye email after an unsubscribe', () => {
    let workflowId: string;
    let enrollmentId: string;

    async function addWorkflow(trigger_type: string): Promise<string> {
      const id = randomId();
      await db()
        .insertInto('workflows')
        .values({ ...audit(), id, name: trigger_type, trigger_type, status: 'active' })
        .execute();
      return id;
    }
    async function enroll(workflow: string, personId: string): Promise<string> {
      const row = await db()
        .insertInto('workflow_enrollments')
        .values({ tenant_id: w.tenantId, workflow_id: workflow, person_id: personId, status: 'active' })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }
    async function addRun(values: { status: string; step_kind?: string; person_id?: string }): Promise<string> {
      const row = await db()
        .insertInto('workflow_runs')
        .values({
          tenant_id: w.tenantId,
          workflow_id: workflowId,
          enrollment_id: enrollmentId,
          person_id: amira,
          step_number: 1,
          step_kind: 'send_email',
          ...values,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    // The two states an unsubscribe leaves: the opt-out itself, and subscriptions that all ended.
    describe.each(['opted out', 'no subscription left'])('%s', (state) => {
      beforeEach(async () => {
        workflowId = await addWorkflow('new_unsubscriber');
        enrollmentId = await enroll(workflowId, amira);
        await subscription(amira, 'unsubscribed');
        if (state === 'opted out') await optOut({ email: AMIRA, person_id: amira });
      });

      it('may go out, before and after its delivery is queued', async () => {
        expect(await consent('relationship', { enrollmentId })).toEqual(ALLOWED);

        const workflowRunId = await addRun({ status: 'pending' });
        expect(await consent('relationship', { workflowRunId })).toEqual(ALLOWED);
      });

      it.each(['pending', 'success'])('is the only one: an earlier goodbye that is %s uses it up', async (status) => {
        await addRun({ status });
        const workflowRunId = await addRun({ status: 'pending' });

        expect(await consent('relationship', { enrollmentId })).toEqual(UNSUBSCRIBED);
        expect(await consent('relationship', { workflowRunId })).toEqual(UNSUBSCRIBED);
      });

      it('is not used up by a goodbye that did not go out, by another step or by somebody else’s', async () => {
        await addRun({ status: 'failed' });
        await addRun({ status: 'skipped' });
        await addRun({ status: 'success', step_kind: 'add_tag' });
        await addRun({ status: 'success', person_id: await addPerson({ email: 'other@example.org' }) });

        expect(await consent('relationship', { enrollmentId })).toEqual(ALLOWED);
      });

      it('is not for an automation with another trigger, for somebody else’s enrollment or without one', async () => {
        const donor = await enroll(await addWorkflow('donation_received'), amira);
        const somebodyElse = await enroll(workflowId, await addPerson({ email: 'other@example.org' }));

        expect(await consent('relationship', { enrollmentId: donor })).toEqual(UNSUBSCRIBED);
        expect(await consent('relationship', { enrollmentId: somebodyElse })).toEqual(UNSUBSCRIBED);
        expect(await consent('relationship')).toEqual(UNSUBSCRIBED);
      });

      it('is never marketing', async () => {
        expect(await consent('marketing', { enrollmentId })).toEqual(UNSUBSCRIBED);
      });

      it('does not go to a suppressed address or a do-not-contact person', async () => {
        await suppress(AMIRA);
        expect(await consent('relationship', { enrollmentId })).toEqual(SUPPRESSED);

        await db().deleteFrom('email_suppressions').where('tenant_id', '=', w.tenantId).execute();
        await db().updateTable('persons').set({ do_not_contact: true }).where('id', '=', amira).execute();
        expect(await consent('relationship', { enrollmentId })).toEqual(DO_NOT_CONTACT);
      });
    });
  });
});
