import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { WebhookEventWorker } from '../../lib/jobs/webhook-worker';
import { trackRequestScope } from '../../lib/request-scope';
import { DonationsController } from '../donations/controller';
import { DonationsService } from '../donations/services/donations.service';
import { EventsController } from '../events/controller';
import eventsPublicRoute from '../events/routes/events-public.route';
import { WebFormsController } from '../web-forms/controller';
import webFormsPublicRoute from '../web-forms/routes/web-forms-public.route';
import {
  addForm,
  field,
  outcomeOf,
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  waitUntilBlocked,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import { CampaignsController } from './controller';

// Untyped: fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const DONOR = {
  first_name: 'Dana',
  last_name: 'Donor',
  email: 'dana@example.com',
  street1: '1 Main St',
  city: 'Toronto',
  state: 'ON',
  zip: 'M5V 2T6',
  country: 'CA',
  amount: '50',
};

/** X1:FE-04, S8:OPS-3: public pages kept writing to an archived campaign. */
describe('the public pages of an archived campaign', () => {
  const campaigns = new CampaignsController();
  let w: FormWorkspace;
  let auth: IAuthKeyPayload;
  let app: FastifyInstance;
  let visitor = 0;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(webFormsPublicRoute, { prefix: '/api/forms' });
    await app.register(eventsPublicRoute, { prefix: '/api/event-pages' });
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedFormWorkspace();
    auth = { tenant_id: w.tenantId, user_id: w.userId, name: 'Sam Staff', session_id: 'spec', role: 'owner' };
    vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(true);
    vi.spyOn(DonationsService.prototype, 'checkEligibility').mockResolvedValue({ eligible: true });
    const fields = [field('email'), field('street1'), field('yard_sign', { type: 'checkbox' })];
    await addForm(w, 'join', { campaign_id: w.electionId, fields });
    await addForm(w, 'give', { campaign_id: w.electionId, form_type: 'donation', fields: ['first_name'] });
    await addForm(w, 'office', {});
    await db
      .insertInto('events')
      .values(
        [
          ['rally', w.electionId],
          ['open-house', w.officeId],
        ].map(([slug, campaign_id]) => ({
          tenant_id: w.tenantId,
          campaign_id,
          name: 'Rally',
          slug,
          is_published: true,
          start_time: '2099-06-10T18:00:00Z',
          end_time: '2099-06-10T20:00:00Z',
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })),
      )
      .execute();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('event_registrations').where('tenant_id', '=', w.tenantId).execute();
    await db.deleteFrom('events').where('tenant_id', '=', w.tenantId).execute();
    await removeFormWorkspace(w);
  });

  const nextIp = (): string => `10.88.${Math.floor((visitor += 1) / 250)}.${(visitor % 250) + 1}`;
  const get = (path: string) => app.inject({ method: 'GET', url: `/api/${path}?t=${w.slug}`, remoteAddress: nextIp() });
  const register = (slug: string, email = 'late@example.com') =>
    new EventsController().rsvpPublic(w.tenantId, slug, { email }, nextIp());
  const countOf = async (table: string): Promise<number> =>
    (await db.selectFrom(table).select('id').where('tenant_id', '=', w.tenantId).execute()).length;
  const stored = async () => ({
    people: await countOf('persons'),
    responses: await countOf('form_submissions'),
    registrations: await countOf('event_registrations'),
    requests: await countOf('delivery_requests'),
  });
  const NOTHING = { people: 0, responses: 0, registrations: 0, requests: 0 };
  const LATE = { email: 'late@example.com', street1: '10 Oak Ave', yard_sign: 'yes' };

  it('refuse a form response, a gift and a registration, and store nothing', async () => {
    await campaigns.archive(w.electionId, auth);
    expect(await outcomeOf(submitForm(w, 'join', LATE))).toMatch(/form is closed/);
    expect(await outcomeOf(submitForm(w, 'give', DONOR))).toMatch(/donation page is closed.*not been charged/);
    expect(await outcomeOf(register('rally'))).toMatch(/registration is closed/i);
    expect(await stored()).toEqual(NOTHING);
  });

  it('control: the pages of an active campaign stay open', async () => {
    await campaigns.archive(w.electionId, auth);
    expect(await outcomeOf(submitForm(w, 'office', LATE))).toBe('saved');
    expect(await outcomeOf(register('open-house'))).toBe('saved');
    expect((await get('forms/f/office')).json().status).toBe('open');
    expect((await get('event-pages/e/open-house')).json().event.name).toBe('Rally');
  });

  it('say that they are closed, and open again when the campaign is unarchived', async () => {
    const seen = async () => {
      const gift = await get('forms/d/give');
      return {
        form: (await get('forms/f/join')).json().status,
        gift: { status: gift.statusCode, closed: gift.body.includes('This donation page is closed') },
        event: (await get('event-pages/e/rally')).json().status ?? 'open',
      };
    };
    const open = { form: 'open', gift: { status: 200, closed: false }, event: 'open' };
    expect(await seen()).toEqual(open);

    await campaigns.archive(w.electionId, auth);
    expect(await seen()).toEqual({ form: 'closed', gift: { status: 403, closed: true }, event: 'closed' });
    const event = (await get('event-pages/e/rally')).json();
    expect(event).toEqual({ status: 'closed', orgName: 'Public forms', name: 'Rally' });

    await campaigns.unarchive(w.electionId, auth);
    expect(await seen()).toEqual(open);
  });

  it('a page that shows its own HTML form answers with the closed page, not with a failed submission', async () => {
    await campaigns.archive(w.electionId, auth);
    const res = await app.inject({
      method: 'POST',
      url: `/api/forms/submit/join?t=${w.slug}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(LATE).toString(),
      remoteAddress: nextIp(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('This form is closed');
    expect(res.body).not.toContain('We couldn’t send your form');
  });

  it('a visitor who had the event page open reads that registration is closed', async () => {
    await campaigns.archive(w.electionId, auth);
    const res = await app.inject({
      method: 'POST',
      url: `/api/event-pages/rsvp/rally?t=${w.slug}`,
      payload: { email: 'late@example.com' },
      remoteAddress: nextIp(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'Registration is closed. Your registration was not saved.' });
  });

  // Archiving has changed the campaign but not finished when each of these is sent.
  it.each([
    ['form response', () => submitForm(w, 'join', LATE), /form is closed/],
    ['gift', () => submitForm(w, 'give', DONOR), /donation page is closed/],
    ['registration', () => register('rally'), /registration is closed/i],
  ] as const)('refuse a %s that arrives while the campaign is being archived', async (_name, work, message) => {
    let outcome: Promise<string> | undefined;
    await db.transaction().execute(async (trx: typeof db) => {
      await trx.updateTable('campaigns').set({ status: 'archived' }).where('id', '=', w.electionId).execute();
      outcome = outcomeOf(work());
      await waitUntilBlocked('select "id", "status" from "campaigns"');
    });
    expect(await outcome).toMatch(message);
    expect(await stored()).toEqual(NOTHING);
  });

  it('still record the payment of a donor who was on the payment page when the campaign was archived', async () => {
    const checkout = vi
      .spyOn(DonationsService.prototype, 'createCheckoutSession')
      .mockResolvedValue({ url: 'https://pay.example/x' });
    expect(await outcomeOf(submitForm(w, 'give', DONOR))).toBe('saved');
    const [, personId, , , , opened] = checkout.mock.calls[0] ?? [];
    await campaigns.archive(w.electionId, auth);

    const event = {
      id: `evt_${randomId()}`,
      type: 'checkout.session.completed',
      account: 'acct_spec',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: `cs_spec_${randomId()}`,
          currency: 'cad',
          metadata: {
            tenantId: w.tenantId,
            personId: String(personId),
            amount: '5000',
            createdBy: w.userId,
            campaignId: String(opened?.campaignId),
          },
        },
      },
    };
    const { id } = await db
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
    await worker.processNextEvent(String(id));

    const gifts = await db
      .selectFrom('donations')
      .select(['campaign_id', 'amount'])
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(gifts).toEqual([{ campaign_id: w.electionId, amount: 5000 }]);
    expect((await get('forms/success')).body).toContain('Thank you!');
  });

  it('still confirm a subscription that was waiting when the campaign was archived', async () => {
    await db
      .insertInto('settings')
      .values({ tenant_id: w.tenantId, key: 'communications.double_opt_in', value: JSON.stringify(true) })
      .execute();
    await submitForm(w, 'join', { email: 'new@example.com' });
    await campaigns.archive(w.electionId, auth);

    const jobs: { payload: { type?: string; confirmUrl?: string } }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    const mail = jobs.find((job) => job.payload.type === 'send-subscription-confirmation');
    const token = new URL(String(mail?.payload.confirmUrl)).searchParams.get('token') ?? '';
    expect(await new WebFormsController().confirmSubscription(token)).toEqual({
      success: true,
      orgName: 'Public forms',
    });
    const consent = await db
      .selectFrom('campaign_subscriptions')
      .select('status')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(consent).toEqual([{ status: 'subscribed' }]);
  });
});
