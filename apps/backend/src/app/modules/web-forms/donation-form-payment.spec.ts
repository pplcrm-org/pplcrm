import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleSendWebformNotifications } from '../../jobs/handlers/notifications.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { WebhookEventWorker } from '../../lib/jobs/webhook-worker';
import { trackRequestScope } from '../../lib/request-scope';
import {
  addForm,
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from './test-utils/public-form-workspace';
import { DonationsService, type PublicFormCheckout } from '../donations/services/donations.service';
import webFormsPublicRoute from './routes/web-forms-public.route';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const DONOR = {
  first_name: 'Dana',
  last_name: 'Donor',
  street1: '1 Main St',
  city: 'Toronto',
  state: 'ON',
  zip: 'M5V 2T6',
  country: 'CA',
  notes: 'In memory of Lee',
  amount: '50',
  monthly_amount: '50',
};
const FIELDS = ['first_name', 'last_name', 'email', 'notes'];

/** Stripe is never called: the checkout is replaced, and the payment arrives as the webhook would store it. */
describe('a public donation form and its payment', () => {
  let w: FormWorkspace;
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(webFormsPublicRoute, { prefix: '/api/forms' });
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedFormWorkspace();
    vi.spyOn(DonationsService.prototype, 'checkEligibility').mockResolvedValue({ eligible: true });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await removeFormWorkspace(w);
  });

  type Job = { id: string; run_at: Date; payload: Record<string, unknown> };
  const jobs = async (type: string): Promise<Job[]> => {
    const rows: Job[] = await db
      .selectFrom('background_jobs')
      .select(['id', 'run_at', 'payload'])
      .where('tenant_id', '=', w.tenantId)
      .orderBy('id')
      .execute();
    return rows.filter((row) => row.payload['type'] === type);
  };
  const formMail = () => jobs('send-webform-notifications');
  const due = async () => (await formMail()).filter((job) => job.run_at.getTime() <= Date.now());
  /** Runs one queued job of the form and returns the subjects it sent, staff alert last. */
  const send = async (job: Job | undefined): Promise<unknown[]> => {
    await handleSendWebformNotifications(job?.payload as never, db);
    return (await jobs('send-transactional-email')).map((mail) => JSON.stringify(mail.payload));
  };

  describe.each([
    ['one gift', 'donation', 'createCheckoutSession'],
    ['a monthly gift', 'recurring_donation', 'createRecurringCheckoutSession'],
  ] as const)('for %s', (_name, form_type, method) => {
    const donate = async (email: string): Promise<PublicFormCheckout> => {
      const checkout = vi.spyOn(DonationsService.prototype, method).mockResolvedValue({ url: 'https://pay.example/x' });
      await submitForm(w, 'give', { ...DONOR, email });
      return checkout.mock.calls.at(-1)?.[5] as PublicFormCheckout;
    };
    /** The checkout event of this payment, stored and processed as the webhook worker does it. */
    const pay = async (donor: string, checkout: PublicFormCheckout): Promise<void> => {
      const person = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('email', '=', donor)
        .executeTakeFirstOrThrow();
      const event = {
        id: `evt_${randomId()}`,
        type: 'checkout.session.completed',
        account: 'acct_spec',
        created: Math.floor(Date.now() / 1000),
        data: {
          object: {
            id: `cs_spec_${randomId()}`,
            subscription: `sub_${randomId()}`,
            currency: 'cad',
            metadata: {
              tenantId: w.tenantId,
              personId: String(person.id),
              amount: '5000',
              monthlyAmount: '5000',
              createdBy: w.userId,
              ...(form_type === 'recurring_donation' ? { isRecurring: 'true' } : {}),
              ...(checkout.formMailJobId ? { formMailJobId: checkout.formMailJobId } : {}),
            },
          },
        },
      };
      const stored = await db
        .insertInto('webhook_events')
        .values({
          tenant_id: w.tenantId,
          stripe_event_id: event.id,
          type: event.type,
          payload: JSON.stringify(event),
          status: 'pending',
          max_attempts: 1,
          run_at: new Date(Date.now() - 60_000),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const worker = new WebhookEventWorker() as unknown as { processNextEvent(id: string): Promise<boolean> };
      await worker.processNextEvent(String(stored.id));
    };

    // X1:FE-02
    it('sends no thank-you and no staff alert to a donor who leaves the payment page', async () => {
      await addForm(w, 'give', { form_type, fields: FIELDS });
      await donate('abandoned@example.com');
      expect(await due()).toEqual([]);
      // The message waits for the payment, and is dropped when its time comes without one.
      const [held] = await formMail();
      expect(await send(held)).toEqual([]);
    });

    it('sends the thank-you and the staff alert, with the note of the donor, once the gift is paid', async () => {
      await addForm(w, 'give', { form_type, fields: FIELDS });
      await donate('changed-mind@example.com');
      await pay('paid@example.com', await donate('paid@example.com'));
      const ready = await due();
      expect(ready).toHaveLength(1);
      const mail = await send(ready[0]);
      expect(mail).toHaveLength(2);
      expect(mail[0]).toContain('paid@example.com');
      expect(mail[1]).toContain('In memory of Lee');
      const recorded = await db
        .selectFrom(form_type === 'donation' ? 'donations' : 'donation_pledges')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(recorded).toHaveLength(1);
    });

    it('never releases the mail of another workspace', async () => {
      const other = await seedFormWorkspace();
      try {
        await addForm(w, 'give', { form_type, fields: FIELDS });
        const mine = await donate('mine@example.com');
        const theirs = await db
          .insertInto('background_jobs')
          .values({
            tenant_id: other.tenantId,
            payload: JSON.stringify({ type: 'send-webform-notifications', awaitsPayment: true }),
            run_at: new Date('2099-01-01T00:00:00Z'),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await pay('mine@example.com', { ...mine, formMailJobId: String(theirs.id) });
        const row = await db
          .selectFrom('background_jobs')
          .select(['run_at', 'payload'])
          .where('id', '=', theirs.id)
          .executeTakeFirstOrThrow();
        expect(row).toMatchObject({
          run_at: new Date('2099-01-01T00:00:00Z'),
          payload: { awaitsPayment: true },
        });
        expect(await due()).toEqual([]);
      } finally {
        await removeFormWorkspace(other);
      }
    });

    // X1:FE-09
    it('brings the donor to the thank-you address saved on the form', async () => {
      await addForm(w, 'give', { form_type, fields: FIELDS, redirect_url: 'https://example.org/thanks' });
      const checkout = vi.spyOn(DonationsService.prototype, method).mockResolvedValue({ url: 'https://pay.example/x' });
      await submitForm(w, 'give', { ...DONOR, email: 'r@example.com' });
      const successUrl = String(checkout.mock.calls[0]?.[4]?.successUrl);
      const { pathname, search } = new URL(successUrl);
      const page = await app.inject({ method: 'GET', url: pathname + search, remoteAddress: '10.60.0.1' });
      expect(page.statusCode).toBe(302);
      expect(page.headers.location).toBe('https://example.org/thanks');
    });
  });

  describe('the standard thank-you page', () => {
    /** The page the payment page sends the donor to, after a gift of 50 dollars. */
    const thanksAfterGift = async (form_type: 'donation' | 'recurring_donation'): Promise<string> => {
      await addForm(w, 'give', { form_type, fields: FIELDS });
      const method = form_type === 'donation' ? 'createCheckoutSession' : 'createRecurringCheckoutSession';
      const checkout = vi.spyOn(DonationsService.prototype, method).mockResolvedValue({ url: 'https://pay.example/x' });
      await submitForm(w, 'give', { ...DONOR, email: 'thanks@example.com' });
      return String(checkout.mock.calls[0]?.[4]?.successUrl);
    };
    const open = async (address: string): Promise<string> => {
      const { pathname, search } = new URL(address);
      const page = await app.inject({ method: 'GET', url: pathname + search, remoteAddress: '10.60.0.3' });
      expect(page.statusCode).toBe(200);
      return page.body;
    };

    it('says how much went to whom, that a receipt follows, and where to find the gift again', async () => {
      const body = await open(await thanksAfterGift('donation'));
      expect(body).toContain('Thank you for your gift of $50.00 CAD to <strong>Public forms</strong>.');
      expect(body).toContain('We will email you a receipt.');
      // The page that asks for an address, never the private link of a donor.
      const [link] = [...body.matchAll(/href="([^"]*\/g[/?"][^"]*|[^"]*\/g)"/g)].map((match) => match[1]);
      expect(new URL(String(link)).pathname).toBe('/g');
    });

    it('calls a monthly gift monthly', async () => {
      expect(await open(await thanksAfterGift('recurring_donation'))).toContain('monthly gift of $50.00 CAD');
    });

    it('leaves out an amount somebody changed in the address', async () => {
      const body = await open((await thanksAfterGift('donation')).replace('paid=5000', 'paid=900000'));
      expect(body).toContain('Thank you for your gift to');
      expect(body).not.toContain('9,000');
    });

    it.each(['suspended_at', 'sending_paused_at'])('promises no receipt while %s is set', async (column) => {
      const address = await thanksAfterGift('donation');
      await db
        .updateTable('tenants')
        .set({ [column]: new Date() })
        .where('id', '=', w.tenantId)
        .execute();
      expect(await open(address)).not.toContain('receipt.');
    });
  });

  it('shows the standard page after the payment when the form has no usable thank-you address', async () => {
    await addForm(w, 'plain', { form_type: 'donation', fields: FIELDS });
    await addForm(w, 'unsafe', { form_type: 'donation', fields: FIELDS, redirect_url: 'javascript:alert(1)' });
    for (const query of [
      `form=plain&t=${w.slug}`,
      `form=unsafe&t=${w.slug}`,
      `form=gone&t=${w.slug}`,
      'form=plain&t=x-y',
    ]) {
      const page = await app.inject({
        method: 'GET',
        url: `/api/forms/success?checkout_session_id=cs_1&${query}`,
        remoteAddress: '10.60.0.2',
      });
      expect([query, page.statusCode]).toEqual([query, 200]);
      expect(page.body).toContain('Thank you!');
    }
  });

  it('queues the mail of a form without a payment at once', async () => {
    await addForm(w, 'join');
    await submitForm(w, 'join', { email: 'member@example.com' });
    expect(await due()).toHaveLength(1);
  });
});
