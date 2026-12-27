import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleSendWebformNotifications } from '../../jobs/handlers/notifications.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { WebhookEventWorker } from '../../lib/jobs/webhook-worker';
import { trackRequestScope } from '../../lib/request-scope';
import { runWithTenant } from '../../lib/tenant-context';
import {
  addForm,
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from './test-utils/public-form-workspace';
import { DonationsController } from '../donations/controller';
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

  /** Stores a Stripe event and processes it as the webhook worker does. */
  const deliver = async (type: string, object: object): Promise<void> => {
    const event = {
      id: `evt_${randomId()}`,
      type,
      account: 'acct_spec',
      created: Math.floor(Date.now() / 1000),
      data: { object },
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
      await deliver('checkout.session.completed', {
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
          formId: checkout.formId,
        },
      });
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

  describe('the donation page a gift was made through', () => {
    const PERSON_EMAIL = 'pages@example.com';

    const donor = async (): Promise<string> => {
      await addForm(w, 'join');
      await submitForm(w, 'join', { email: PERSON_EMAIL });
      const person = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('email', '=', PERSON_EMAIL)
        .executeTakeFirstOrThrow();
      return String(person.id);
    };
    const checkoutObject = (personId: string, formId: string, extra: object = {}): object => ({
      id: `cs_spec_${randomId()}`,
      currency: 'cad',
      metadata: { tenantId: w.tenantId, personId, amount: '5000', monthlyAmount: '2500', createdBy: w.userId, formId },
      ...extra,
    });
    const gifts = (): Promise<{ web_form_id: string | null; pledge_id: string | null }[]> =>
      db
        .selectFrom('donations')
        .select(['web_form_id', 'pledge_id'])
        .where('tenant_id', '=', w.tenantId)
        .orderBy('id')
        .execute();

    it('is stored on a one-time gift', async () => {
      const personId = await donor();
      const formId = await addForm(w, 'give', { form_type: 'donation', fields: FIELDS });
      await deliver('checkout.session.completed', checkoutObject(personId, formId));
      expect(await gifts()).toEqual([{ web_form_id: formId, pledge_id: null }]);
    });

    it('is stored on a monthly pledge, and each payment of it takes it from the pledge', async () => {
      const personId = await donor();
      const formId = await addForm(w, 'give', { form_type: 'recurring_donation', fields: FIELDS });
      const subscription = `sub_${randomId()}`;
      const checkout = checkoutObject(personId, formId, { subscription });
      (checkout as { metadata: Record<string, string> }).metadata['isRecurring'] = 'true';
      await deliver('checkout.session.completed', checkout);
      const pledge = await db
        .selectFrom('donation_pledges')
        .select(['id', 'web_form_id'])
        .where('tenant_id', '=', w.tenantId)
        .executeTakeFirstOrThrow();
      expect(pledge.web_form_id).toBe(formId);

      await deliver('invoice.payment_succeeded', {
        id: `in_spec_${randomId()}`,
        subscription,
        amount_paid: 2500,
        currency: 'cad',
      });
      expect(await gifts()).toEqual([{ web_form_id: formId, pledge_id: String(pledge.id) }]);
    });

    it('is left empty, and the gift still recorded, for a form that is not a donation page of this workspace', async () => {
      const personId = await donor();
      const signup = await addForm(w, 'signup');
      const other = await seedFormWorkspace();
      try {
        const theirs = await addForm(other, 'give', { form_type: 'donation', fields: FIELDS });
        for (const formId of [signup, theirs, 'not-a-form-id', '00000000-0000-0000-0000-000000000000']) {
          await deliver('checkout.session.completed', checkoutObject(personId, formId));
        }
      } finally {
        await removeFormWorkspace(other);
      }
      expect(await gifts()).toEqual(Array(4).fill({ web_form_id: null, pledge_id: null }));
    });

    it('travels through the Mock Mode payment address', async () => {
      const formId = await addForm(w, 'give', { form_type: 'donation', fields: FIELDS });
      // The real checkout runs here, and it takes money only once residency is confirmed.
      await db
        .insertInto('settings')
        .values({
          tenant_id: w.tenantId,
          key: 'donations.residency_acknowledged',
          value: JSON.stringify(true),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
      const { redirect_url } = await submitForm(w, 'give', { ...DONOR, email: PERSON_EMAIL });
      const { pathname, search } = new URL(String(redirect_url));
      await app.inject({ method: 'GET', url: pathname + search, remoteAddress: '10.60.0.4' });
      expect(await gifts()).toEqual([{ web_form_id: formId, pledge_id: null }]);
    });

    it('records a monthly gift made in Mock Mode as a pledge of the page, once', async () => {
      const formId = await addForm(w, 'monthly', { form_type: 'recurring_donation', fields: FIELDS });
      await db
        .insertInto('settings')
        .values({
          tenant_id: w.tenantId,
          key: 'donations.residency_acknowledged',
          value: JSON.stringify(true),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
      const { redirect_url } = await submitForm(w, 'monthly', { ...DONOR, email: PERSON_EMAIL });
      const { pathname, search } = new URL(String(redirect_url));
      // Twice: the donor may reload the thank-you page.
      await app.inject({ method: 'GET', url: pathname + search, remoteAddress: '10.60.0.5' });
      await app.inject({ method: 'GET', url: pathname + search, remoteAddress: '10.60.0.5' });

      const pledges = await db
        .selectFrom('donation_pledges')
        .select(['web_form_id', 'status'])
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(pledges).toEqual([{ web_form_id: formId, status: 'active' }]);
      // The pledge is not a gift: in Mock Mode no invoice follows it.
      expect(await gifts()).toEqual([]);
    });

    it('adds up the gifts of each page as the ledger does, within the workspace and the campaign', async () => {
      const spring = await addForm(w, 'spring', { form_type: 'donation', fields: FIELDS });
      const autumn = await addForm(w, 'autumn', { form_type: 'donation', fields: FIELDS });
      const other = await seedFormWorkspace();
      try {
        const theirs = await addForm(other, 'give', { form_type: 'donation', fields: FIELDS });
        const gift = (space: FormWorkspace, formId: string | null, amount: number, extra: object = {}): object => ({
          tenant_id: space.tenantId,
          campaign_id: space.officeId,
          web_form_id: formId,
          amount,
          currency: 'CAD',
          status: 'succeeded',
          ...extra,
        });
        await db
          .insertInto('donations')
          .values([
            gift(w, spring, 5000),
            gift(w, spring, 3000, { refunded_amount: 1000 }),
            gift(w, spring, 700, { currency: 'USD' }),
            gift(w, spring, 9000, { status: 'refunded' }),
            gift(w, spring, 9000, { status: 'disputed' }),
            gift(w, autumn, 100, { campaign_id: w.electionId }),
            gift(w, null, 4000),
            gift(other, theirs, 8000),
          ])
          .execute();

        const controller = new DonationsController();
        const read = () => controller.getDonationPageTotals(w.tenantId);
        const springTotals = {
          webFormId: spring,
          giftCount: 3,
          byCurrency: [
            { currency: 'CAD', totalCents: 7000 },
            { currency: 'USD', totalCents: 700 },
          ],
        };
        const all = await runWithTenant(w.tenantId, read);
        expect(all).toHaveLength(2);
        expect(all).toEqual(
          expect.arrayContaining([
            springTotals,
            { webFormId: autumn, giftCount: 1, byCurrency: [{ currency: 'CAD', totalCents: 100 }] },
          ]),
        );
        // A caller pinned to one campaign counts only its gifts, as in the ledger.
        expect(await runWithTenant(w.tenantId, read, w.officeId)).toEqual([springTotals]);
      } finally {
        await removeFormWorkspace(other);
      }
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
