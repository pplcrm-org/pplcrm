import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// As in production: Stripe is configured and unsigned test events are not accepted. No call gets as far as Stripe.
vi.mock('./env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./env')>();
  const stripe = {
    stripeSecretKey: 'sk_test_spec',
    stripeWebhookSecret: 'whsec_a',
    stripeConnectWebhookSecret: 'whsec_b',
  };
  return { ...actual, env: { ...actual.env, ...stripe, allowMockPayments: false } };
});

import { FastifyServer } from './fastify.server';

/**
 * Who may call each address that is not a tRPC procedure (those are listed in
 * `app/modules/trpc.authz-matrix.spec.ts`).
 *
 * These addresses do not pass through the tRPC middleware, so each one checks its caller itself, and
 * nothing else notices when one does not. The lists below are the reviewed permissions. A new address
 * fails the suite until it is added here. Review that change as a permission change.
 *
 * SAFETY RULE: no call here carries a credential that works, so a protected address changes nothing.
 * Public addresses are listed but not called.
 */

/**
 * Staff sign-in, sent as `Authorization: Bearer`. The campaign limit of a restricted user is NOT
 * applied for these: the text says how each one applies it, and which spec proves it.
 */
const STAFF: Readonly<Record<string, string>> = {
  'GET /api/emails/:id/attachments/:attachmentId': 'emails of the campaign: lib/campaign-restriction.spec.ts',
  'GET /api/emails/:id/attachments/cid/:cid': 'emails of the campaign: lib/campaign-restriction.spec.ts',
  'GET /api/exports/download/:id': 'own exports only: exports-download.route.spec.ts',
  'GET /api/files/download/:id': 'files of the campaign: lib/file-access.spec.ts',
  'GET /api/imports/download/:id/skipped': 'own imports only: imports-download.route.spec.ts',
  'GET /api/imports/download/:id/source': 'own imports only: imports-download.route.spec.ts',
  'POST /api/emails/drafts': 'campaign of the draft: emails-draft.route.spec.ts',
  'POST /api/emails/send': 'campaign of the message: emails-send-failure.spec.ts',
};

/** Reads the join code before the device, so here it answers 404. With a real code: companion-public.route.spec.ts. */
const JOIN_ATTACH = 'POST /api/companion/join/attach';

/** Sign-up sheet mode. These read the link's code before the device too, so with an unknown code they answer 404. With a real code: stall.spec.ts. */
const STALL_FORM = 'GET /api/stall/:code';
const STALL_UPLOAD = 'POST /api/stall/:code/entries';
/** Addresses that look up the code in the address or body before they look at the device. */
/** Event check-in at the door. The event's code is read before the device too. With a real code: event-checkin.spec.ts. */
const CHECKIN_LIST = 'GET /api/checkin/:code';
const CHECKIN_RESULTS = 'POST /api/checkin/:code/results';
const CODE_BEFORE_DEVICE: readonly string[] = [JOIN_ATTACH, STALL_FORM, STALL_UPLOAD, CHECKIN_LIST, CHECKIN_RESULTS];

/** A volunteer's verified device, sent as `X-Companion-Session`. */
const DEVICE: readonly string[] = [
  'GET /api/canvass/my-turfs',
  'GET /api/canvass/turf/:turfId',
  'POST /api/canvass/claim',
  'POST /api/canvass/shift/end',
  'POST /api/canvass/turf/:turfId/location',
  'POST /api/canvass/turf/:turfId/results',
  'POST /api/canvass/turf/:turfId/segment',
  JOIN_ATTACH,
  STALL_FORM,
  STALL_UPLOAD,
  CHECKIN_LIST,
  CHECKIN_RESULTS,
];

/** A workspace API key, sent as `Authorization: Bearer`. */
const API_KEY: readonly string[] = [
  'DELETE /api/zapier/subscribe/:id',
  'GET /api/zapier/me',
  'GET /api/zapier/persons/recent',
  'GET /api/zapier/persons/search',
  'POST /api/zapier/persons/tag',
  'POST /api/zapier/persons/untag',
  'POST /api/zapier/persons/upsert',
  'POST /api/zapier/subscribe',
];

/** Signed by the company that sends it. */
const SIGNED_EVENT: readonly string[] = [
  'POST /api/billing/webhook',
  'POST /api/donations/webhook',
  'POST /api/newsletters/webhook',
  'POST /api/postmark/webhook',
];

/** A private code in the address. Whoever holds the link may use it. */
const LINK_CODE: readonly string[] = [
  'GET /api/canvass/t/:token',
  'GET /api/companion/approve/:token',
  'GET /api/companion/organizer/:token',
  'GET /api/donor-portal/:token',
  'GET /api/donor-portal/:token/receipts/:receiptId/download',
  'GET /api/tenant-approval/:token',
  'GET /api/unsubscribe/:token',
  'POST /api/canvass/t/:token/results',
  'POST /api/companion/approve/:token',
  'POST /api/companion/organizer/:token/decide',
  'POST /api/donor-portal/:token/address',
  'POST /api/donor-portal/:token/card/confirm',
  'POST /api/donor-portal/:token/pledges/:pledgeId/amount',
  'POST /api/donor-portal/:token/pledges/:pledgeId/cancel',
  'POST /api/donor-portal/:token/pledges/:pledgeId/card',
  'POST /api/donor-portal/:token/subscriptions/:campaignId',
  'POST /api/donor-portal/:token/volunteer-interest',
  'POST /api/donor-portal/:token/yard-sign',
  'POST /api/tenant-approval/:token',
  'POST /api/unsubscribe/:token',
];

/** Open to anyone. The text says why that is safe. */
const PUBLIC: Readonly<Record<string, string>> = {
  'GET /': 'health check, no data',
  'GET /api/companion/access': 'the state of the link or device sent with it',
  'GET /api/event-pages/e/:slug': 'a published event page',
  'GET /api/event-pages/org': 'the published events of an organization',
  'GET /api/events/org': 'the public name of an organization',
  'GET /api/events/v/:slug': 'a published volunteer event',
  'GET /api/forms/d/:slug': 'a published donation page',
  'GET /api/forms/donation-page.js': 'a script',
  'GET /api/forms/f/:slug': 'a published form',
  'GET /api/forms/success': 'a thank-you page',
  'GET /api/newsletter-images/:file': 'images of sent newsletters, loaded by mail programs',
  'GET /api/site': 'a published one-page website',
  'GET /auth/google/callback': 'the return from Google; the signed state names the user',
  'GET /auth/ms/callback': 'the return from Microsoft; the signed state names the user',
  'GET /healthz': 'health check, no data',
  'GET /healthz/worker': 'health check, no data',
  'POST /api/companion/join/start': 'joining with the code on a poster',
  'POST /api/companion/session/end': 'ends the device session sent with it, and answers the same without one',
  'POST /api/companion/verify/confirm': 'the code sent to the volunteer',
  'POST /api/companion/verify/start': 'sends a code to the contact on file',
  'POST /api/donor-portal/request-link': 'emails the link; answers the same for every address',
  'POST /api/event-pages/rsvp/:slug': 'answering a published event',
  'POST /api/events/signup/:slug': 'signing up for a published event',
  'POST /api/forms/submit/:slug': 'sending a published form',
};

/** The one address behind which every tRPC procedure is served, and the CORS preflight. */
const NOT_REST: readonly string[] = ['* /:path', 'OPTIONS *'];

const CREDENTIAL_LISTS = [Object.keys(STAFF), DEVICE, API_KEY, SIGNED_EVENT, LINK_CODE, Object.keys(PUBLIC)];

function isFastifyInstance(value: unknown): value is FastifyInstance {
  return typeof value === 'object' && value !== null && 'inject' in value && 'ready' in value;
}

describe('who may call the addresses that are not tRPC procedures', () => {
  let server: FastifyServer;
  let app: FastifyInstance;
  const served: string[] = [];

  beforeAll(async () => {
    server = new FastifyServer();
    const inner: unknown = Reflect.get(server, 'server');
    if (!isFastifyInstance(inner)) throw new Error('FastifyServer no longer holds a Fastify instance in `server`');
    app = inner;
    app.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? ['*'] : [route.method];
      for (const method of methods) served.push(`${method} ${route.url}`);
    });
    await app.ready();
  });
  afterAll(() => server.close());

  /** Call an address with every part filled in, and a body its input check accepts where one is needed. */
  const call = async (address: string, headers: Record<string, string> = {}, query = '') => {
    const [method, url = ''] = address.split(' ');
    if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') throw new Error(`unexpected method ${method}`);
    const res = await app.inject({
      method,
      url: url.replace(':token', 'f'.repeat(64)).replace(/:\w+/g, '1') + query,
      headers,
      ...(method === 'POST' ? { payload: BODIES[address] ?? {} } : {}),
    });
    return { status: res.statusCode, body: res.body };
  };

  it('every address is in exactly one list, and every listed address exists', () => {
    const listed = [...CREDENTIAL_LISTS.flat(), ...NOT_REST];
    expect([...served].sort()).toEqual([...listed].sort());
  });

  it.each(Object.keys(STAFF))('%s refuses a caller who is not signed in', async (address) => {
    expect((await call(address)).status).toBe(401);
    expect((await call(address, { authorization: 'Bearer not-a-token' })).status).toBe(401);
    // A sign-in token in the address would be kept in logs and history, so it must not work there.
    expect((await call(address, {}, '?token=not-a-token&auth=not-a-token')).status).toBe(401);
  });

  it.each(Object.keys(STAFF).filter((address) => address.startsWith('GET /api/emails') || address.includes('/files/')))(
    '%s refuses a signed link that is not valid',
    async (address) => {
      expect((await call(address, {}, '?st=eyJhbGciOiJub25lIn0.eyJ0ZW5hbnRfaWQiOiIxIn0.')).status).toBe(401);
    },
  );

  it.each(DEVICE)('%s refuses a device that is not verified', async (address) => {
    const refused = CODE_BEFORE_DEVICE.includes(address) ? 404 : 401;
    expect((await call(address)).status).toBe(refused);
    expect((await call(address, { 'x-companion-session': 'f'.repeat(64) })).status).toBe(refused);
  });

  it.each(API_KEY)('%s refuses a caller without a working API key', async (address) => {
    expect((await call(address)).status).toBe(401);
    expect((await call(address, { authorization: `Bearer ws_${'f'.repeat(43)}` })).status).toBe(401);
  });

  it.each(SIGNED_EVENT)('%s refuses an event that is not signed', async (address) => {
    const wrongSignature = { 'stripe-signature': 't=1,v1=00', 'x-twilio-email-event-webhook-signature': 'AA==' };
    expect([400, 401]).toContain((await call(address)).status);
    expect([400, 401]).toContain((await call(address, wrongSignature)).status);
  });

  it.each(LINK_CODE)('%s gives nothing for a code that does not exist', async (address) => {
    const { status, body } = await call(address);
    if (status === 200) expect(JSON.parse(body)).toEqual({ state: 'dead' });
    else expect([401, 404]).toContain(status);
  });
});

/** Bodies that pass each input check, so that what answers is the check of the caller. */
const BODIES: Readonly<Record<string, object>> = {
  'POST /api/canvass/claim': { turf_id: '1' },
  'POST /api/canvass/turf/:turfId/location': { denied: true },
  'POST /api/canvass/turf/:turfId/results': { ops: [{ op_id: 'spec-op-00000001' }] },
  'POST /api/canvass/turf/:turfId/segment': { street_key: null },
  'POST /api/canvass/t/:token/results': { ops: [{ op_id: 'spec-op-00000001' }] },
  'POST /api/companion/join/attach': { code: 'ABC123' },
  [STALL_UPLOAD]: { waiting: 0, entries: [] },
  [CHECKIN_RESULTS]: { ops: [{ op_id: 'spec-op-00000001' }] },
  'POST /api/companion/approve/:token': { decision: 'approve' },
  'POST /api/companion/organizer/:token/decide': { volunteer_id: '1', decision: 'approve' },
  'POST /api/donor-portal/:token/card/confirm': { session_id: 'cs_1' },
  'POST /api/tenant-approval/:token': { decision: 'approve' },
};
