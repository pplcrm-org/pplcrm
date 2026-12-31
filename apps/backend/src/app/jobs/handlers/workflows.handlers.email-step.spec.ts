import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';

import { automationEmailHash } from '../../lib/mail/automation-email-check';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { HOURLY_SEND_CAPS } from '../../modules/newsletters/send-guards';
import { executeActionStep } from './workflows.handlers';

/** Whether an automation's email step queues an email, decided on real rows. */
const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const HOURLY_CAP = HOURLY_SEND_CAPS.grassroots;

describe('the email step of an automation', () => {
  const ctx = useTestTransaction();
  let w: Workspace;

  interface Workspace {
    tenantId: string;
    userId: string;
    campaignId: string;
    workflowId: string;
    personId: string;
    enrollmentId: string;
  }

  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;

  const setting = (key: string, value: unknown): Promise<unknown> =>
    db()
      .insertInto('settings')
      .values({ tenant_id: w.tenantId, key, value: JSON.stringify(value) })
      .execute();

  beforeEach(async () => {
    const [tenantId, userId, campaignId, workflowId] = [randomId(), randomId(), randomId(), randomId()];
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db()
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Email step',
        subscription_plan: 'grassroots',
        subscription_status: 'active',
        sending_phone_verified_at: new Date(),
      })
      .execute();
    await db()
      .insertInto('authusers')
      .values({ ...audit, id: userId, email: `${userId}@example.com`, password: 'x', first_name: 'S', role: 'owner' })
      .execute();
    await db()
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db()
      .insertInto('workflows')
      .values({ ...audit, id: workflowId, name: 'Welcome', trigger_type: 'manual' })
      .execute();
    w = { tenantId, userId, campaignId, workflowId, personId: '', enrollmentId: '' };
    Object.assign(w, await addEnrolledPerson());
    await setting('communications.default_from_email', 'news@riverside.example');
    await setting('communications.verified_domains', [{ domain: 'riverside.example', status: 'verified' }]);
  });

  async function addEnrolledPerson(): Promise<{ personId: string; enrollmentId: string }> {
    const [personId, householdId, enrollmentId] = [randomId(), randomId(), randomId()];
    const audit = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId, campaign_id: w.campaignId };
    const email = `${personId}@example.com`;
    await db()
      .insertInto('households')
      .values({ ...audit, id: householdId })
      .execute();
    await db()
      .insertInto('persons')
      .values({ ...audit, id: personId, household_id: householdId, first_name: 'Dana', email })
      .execute();
    await db()
      .insertInto('campaign_subscriptions')
      .values({ ...audit, person_id: personId, email, status: 'subscribed' })
      .execute();
    await db()
      .insertInto('workflow_enrollments')
      .values({ id: enrollmentId, tenant_id: w.tenantId, workflow_id: w.workflowId, person_id: personId })
      .execute();
    return { personId, enrollmentId };
  }

  const earlierEmail = (enrollment_id: string, values: object): Promise<unknown> =>
    db()
      .insertInto('workflow_runs')
      .values({
        tenant_id: w.tenantId,
        workflow_id: w.workflowId,
        enrollment_id,
        step_number: 1,
        step_kind: 'send_email',
        ...values,
      })
      .execute();

  const waitingEmail = (status: string, tenant_id = w.tenantId, type = 'send-automation-email'): Promise<unknown> =>
    db()
      .insertInto('background_jobs')
      .values({ tenant_id, status, payload: JSON.stringify({ type, waiting: true }) })
      .execute();

  const run = (
    messageClass: 'marketing' | 'relationship',
    config: object | null = null,
    html_content = '<p>Hello.</p>',
    emailChecks?: Parameters<typeof executeActionStep>[1]['emailChecks'],
  ): Promise<unknown> => {
    const step = { kind: 'send_email', step_number: 2, subject: 'Hello', html_content, config };
    const person = { id: w.personId, email: `${w.personId}@example.com`, first_name: 'Dana', last_name: null };
    const context = {
      tenantId: w.tenantId,
      workflowId: w.workflowId,
      enrollmentId: w.enrollmentId,
      actorId: w.userId,
      messageClass,
      person,
      emailChecks,
      step: step as unknown as Parameters<typeof executeActionStep>[1]['step'],
    };
    return executeActionStep(ctx.trx, context);
  };

  /** The addresses of the emails that the step queued. */
  async function queued(): Promise<string[]> {
    const jobs: { to: string }[] = await db()
      .selectFrom('background_jobs')
      .select(sql<string>`payload->>'to'`.as('to'))
      .where('tenant_id', '=', w.tenantId)
      .where(sql`payload->>'type'`, '=', 'send-automation-email')
      .where(sql`payload->>'waiting'`, 'is', null)
      .execute();
    return jobs.map((j) => j.to);
  }

  describe('the postal address', () => {
    it('a marketing email is refused without one', async () => {
      await expect(run('marketing')).rejects.toThrow(/mailing address/);
      expect(await queued()).toEqual([]);
    });

    it('control: a marketing email with one, and a relationship email without one, are queued', async () => {
      await run('relationship');
      expect(await queued()).toHaveLength(1);

      await setting('organization.address', '12 Main St, Ottawa');
      await run('marketing');
      expect(await queued()).toEqual([`${w.personId}@example.com`, `${w.personId}@example.com`]);
    });
  });

  // The job cleans each email once, before the transaction of the first recipient opens.
  describe('the email as it was cleaned beforehand', () => {
    const HTML = '<p onclick="x()">Hi {FirstName}</p>';
    const checked = (html: string, cleanedHtml: string | null) =>
      new Map([
        [
          automationEmailHash({ subject: 'Hello', html_content: html, plain_text_content: null }),
          { problem: null, cleanedHtml },
        ],
      ]);

    it('is what the recipient gets', async () => {
      await run('relationship', null, HTML, checked(HTML, '<p>Hi {FirstName}</p>'));
      const job = await db()
        .selectFrom('background_jobs')
        .select(sql<string>`payload->>'html'`.as('html'))
        .where('tenant_id', '=', w.tenantId)
        .executeTakeFirstOrThrow();
      expect(job.html).toContain('<p>Hi Dana</p>');
    });

    it('is not sent when it was too complex to clean', async () => {
      await expect(run('relationship', null, HTML, checked(HTML, null))).rejects.toThrow(/too complex/);
      expect(await queued()).toEqual([]);
    });

    it('waits for the next run when the email was changed since', async () => {
      await expect(run('relationship', null, HTML, checked('<p>Before</p>', '<p>Before</p>'))).rejects.toThrow(
        /changed while this step was running/,
      );
      expect(await queued()).toEqual([]);
    });
  });

  // Images that no email uses are deleted after 30 days. A sent email cannot be changed, so its image must stay.
  it('an uploaded image in the email is recorded as sent, and other images are not', async () => {
    const publicId = (): string => `${randomId()}${randomId()}abcdef`.slice(0, 22);
    const [shown, unused] = [publicId(), publicId()];
    const { id: file_id } = await db()
      .insertInto('files')
      .values({ tenant_id: w.tenantId, filename: 'a.png', mime_type: 'image/png', size_bytes: 1, storage_key: shown })
      .returning('id')
      .executeTakeFirstOrThrow();
    const image = { tenant_id: w.tenantId, file_id, content_type: 'image/png', size_bytes: 1 };
    await db()
      .insertInto('newsletter_images')
      .values([
        { ...image, public_id: shown },
        { ...image, public_id: unused },
      ])
      .execute();

    await run('relationship', null, `<img src="https://api.example.com/api/newsletter-images/${shown}.png">`);

    const sent = await db()
      .selectFrom('newsletter_images')
      .select('public_id')
      .where('tenant_id', '=', w.tenantId)
      .where('first_sent_at', 'is not', null)
      .execute();
    expect(sent).toEqual([{ public_id: shown }]);
  });

  describe('emails that are queued and not yet sent', () => {
    beforeEach(async () => {
      // Two more emails may go out this hour.
      await db()
        .insertInto('newsletter_send_log')
        .values({ tenant_id: w.tenantId, source: 'automation', recipient_count: HOURLY_CAP - 2 })
        .execute();
    });

    it('count against the hourly limit, so a burst cannot go past it', async () => {
      await waitingEmail('pending');
      await waitingEmail('processing');
      await expect(run('relationship')).rejects.toThrow(/allowance/i);
      expect(await queued()).toEqual([]);
    });

    it('leave room for one more when only one is waiting; other jobs do not count', async () => {
      const other = randomId();
      await db().insertInto('tenants').values({ id: other, name: 'Another workspace' }).execute();
      await waitingEmail('pending');
      await waitingEmail('completed');
      await waitingEmail('pending', w.tenantId, 'geocode_household');
      await waitingEmail('pending', other);
      await run('relationship');
      expect(await queued()).toHaveLength(1);
    });
  });

  describe('an email that depends on the previous one', () => {
    const NOT_OPENED = { send_condition: 'previous_not_opened' };

    it("ignores what another person did with that person's own email", async () => {
      await earlierEmail(w.enrollmentId, { status: 'success', opened_at: null });
      await earlierEmail((await addEnrolledPerson()).enrollmentId, { status: 'success', opened_at: new Date() });
      await run('relationship', NOT_OPENED);
      expect(await queued()).toHaveLength(1);
    });

    it.each(['pending', 'skipped', 'failed'])(
      'an earlier email that is %s was not received, so the one before it decides',
      async (status) => {
        await earlierEmail(w.enrollmentId, { status: 'success', opened_at: new Date() });
        await earlierEmail(w.enrollmentId, { status, opened_at: null });
        await expect(run('relationship', NOT_OPENED)).rejects.toThrow(/opened the previous email/);
        expect(await queued()).toEqual([]);
      },
    );
  });
});
