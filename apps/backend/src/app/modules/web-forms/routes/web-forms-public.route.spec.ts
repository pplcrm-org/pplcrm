import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';

import webFormsPublicRoute from './web-forms-public.route';
import { BaseRepository } from '../../../lib/base.repo';
import { generateApiKey, getKeyPreview, hashApiKey } from '../../../lib/api-key';
import { DonationsController } from '../../donations/controller';
import { DonationsService } from '../../donations/services/donations.service';
import { WebFormsController } from '../controller';
import { env } from '../../../../env';
import { helmetOptions } from '../../../plugins/security-headers';
import { onlineDonationAmountMessage } from '../../../../../../../libs/common/src';
import { trackRequestScope } from '../../../lib/request-scope';

/**
 * Regression spec for the public forms REST surface (mounted at /api/forms in routes.ts):
 *   GET  /f/:slug      — JSON config for the SPA public form page
 *   GET  /d/:slug      — server-rendered donation page
 *   POST /submit/:slug — public submission endpoint (JSON + form-encoded)
 *   GET  /success      — post-checkout confirmation page (mock-payment fail-closed gate)
 *
 * Conventions: real test Postgres (env injected by apps/backend/vite.config.ts), rows seeded per
 * test and deleted per tenant afterwards. The submission rate limiter in WebFormsController is a
 * module-level in-memory Map keyed by client IP, so every test injects a unique remoteAddress to
 * stay out of each other's sliding windows.
 */

const db = (BaseRepository as any)._db;
const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);

// Unique client IP per request so the controller's in-memory per-IP rate limiter never bleeds
// across tests (RATE_LIMIT_MAX=5/minute, module-level state).
let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.42.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

// New-model FormField[] shape: full_name required, email (identity key), optional mobile.
const PUBLISHED_FIELDS = [
  { key: 'full_name', label: 'Full name', type: 'text', on: true, required: true },
  { key: 'email', label: 'Email', type: 'text', on: true, required: true },
  { key: 'mobile', label: 'Mobile / Phone', type: 'text', on: true, required: false },
  { key: 'favorite_color', label: 'Favourite colour', type: 'text', on: true, required: false },
];

interface Seed {
  tenantId: string;
  tenantSlug: string;
  userId: string;
  campaignId: string;
  householdId: string;
  otherTenantId: string;
  otherTenantSlug: string;
  publishedFormId: string;
  publishedSlug: string;
  draftSlug: string;
  donationSlug: string;
  monthlySlug: string;
}

async function createSeed(): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const otherTenantId = rand();
  const tenantSlug = `spec${tenantId}`;
  const otherTenantSlug = `spec${otherTenantId}`;

  // Forms are Grassroots+ (GATED_FEATURES.forms) and submitFormPublic enforces it, so a Free
  // tenant's published form refuses submissions. These specs exercise the submission path itself,
  // not the gate — the gate has its own coverage below.
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Spec Tenant', slug: tenantSlug, subscription_plan: 'grassroots' })
    .execute();
  await db
    .insertInto('tenants')
    .values({ id: otherTenantId, name: 'Other Tenant', slug: otherTenantSlug, subscription_plan: 'grassroots' })
    .execute();

  await db
    .insertInto('settings')
    .values({ tenant_id: tenantId, key: 'organization.name', value: JSON.stringify('Spec Org') })
    .execute();

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `spec-${userId}@example.com`,
      password: 'password',
      first_name: 'Spec',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Spec Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: householdId })
    .where('id', '=', tenantId)
    .execute();

  const publishedSlug = 'join-us';
  const draftSlug = 'draft-form';
  const donationSlug = 'donate';
  const monthlySlug = 'donate-monthly';

  const published = await db
    .insertInto('web_forms')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Join us',
      slug: publishedSlug,
      status: 'published',
      form_type: 'standard',
      type: 'signup',
      fields: JSON.stringify(PUBLISHED_FIELDS),
      target_tags: JSON.stringify([]),
      target_lists: JSON.stringify([]),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  await db
    .insertInto('web_forms')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Draft form',
      slug: draftSlug,
      status: 'draft',
      form_type: 'standard',
      type: 'survey',
      fields: JSON.stringify(PUBLISHED_FIELDS),
      target_tags: JSON.stringify([]),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .insertInto('web_forms')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Give today',
      slug: donationSlug,
      status: 'published',
      form_type: 'donation',
      fields: JSON.stringify(['first_name:required', 'last_name:required', 'mobile']),
      target_tags: JSON.stringify([]),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .insertInto('web_forms')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Give monthly',
      slug: monthlySlug,
      status: 'published',
      form_type: 'recurring_donation',
      target_tags: JSON.stringify([]),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  return {
    tenantId,
    tenantSlug,
    userId,
    campaignId,
    householdId,
    otherTenantId,
    otherTenantSlug,
    publishedFormId: String(published.id),
    publishedSlug,
    draftSlug,
    donationSlug,
    monthlySlug,
  };
}

async function cleanTenant(tenantId: string): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  await db.deleteFrom('rate_limits').where('key', 'like', `%${tenantId}%`).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('workspace_api_keys').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('form_submissions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_lists_persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  // map_web_forms_lists rows cascade with web_forms.
  await db.deleteFrom('web_forms').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

function parseJson(value: unknown): Record<string, unknown> {
  return typeof value === 'string' ? JSON.parse(value) : ((value as Record<string, unknown>) ?? {});
}

describe('web-forms public route (/api/forms)', () => {
  let app: FastifyInstance;
  let seed: Seed;

  beforeAll(async () => {
    // Mirror routes.ts: fastify.register(webFormsPublicRoute, { prefix: '/api/forms' })
    app = Fastify();
    trackRequestScope(app);
    await app.register(helmet, helmetOptions);
    await app.register(webFormsPublicRoute, { prefix: '/api/forms' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    seed = await createSeed();
  });

  afterEach(async () => {
    await cleanTenant(seed.tenantId);
    await cleanTenant(seed.otherTenantId);
    vi.restoreAllMocks();
  });

  // Helpers -------------------------------------------------------------------------------------

  const getForm = (slug: string, tenantSlug: string) =>
    app.inject({ method: 'GET', url: `/api/forms/f/${slug}?t=${tenantSlug}`, remoteAddress: nextIp() });

  const postJson = (slug: string, tenantSlug: string, payload: Record<string, string>, ip?: string) =>
    app.inject({
      method: 'POST',
      url: `/api/forms/submit/${slug}?t=${tenantSlug}`,
      remoteAddress: ip ?? nextIp(),
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      payload,
    });

  const submissions = () =>
    db.selectFrom('form_submissions').selectAll().where('tenant_id', '=', seed.tenantId).execute();
  const persons = () => db.selectFrom('persons').selectAll().where('tenant_id', '=', seed.tenantId).execute();

  // GET /f/:slug --------------------------------------------------------------------------------

  describe('GET /f/:slug', () => {
    it('returns the open render config for a published form (and marks it noindex)', async () => {
      const res = await getForm(seed.publishedSlug, seed.tenantSlug);

      expect(res.statusCode).toBe(200);
      expect(res.headers['x-robots-tag']).toBe('noindex');
      const body = res.json();
      expect(body.status).toBe('open');
      expect(body.orgName).toBe('Spec Org');
      expect(body.form.name).toBe('Join us');
      expect(body.form.id).toBe(seed.publishedFormId);
      // Only fields that are "on" render publicly; the email identity field is forced required.
      const keys = body.form.fields.map((f: { key: string }) => f.key);
      expect(keys).toContain('full_name');
      expect(keys).toContain('email');
      const email = body.form.fields.find((f: { key: string }) => f.key === 'email');
      expect(email.required).toBe(true);
      expect(email.on).toBe(true);
    });

    it('returns a closed status (not the definition) for an unpublished form', async () => {
      const res = await getForm(seed.draftSlug, seed.tenantSlug);

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status).toBe('closed');
      expect(body.name).toBe('Draft form');
      expect(body.form).toBeUndefined();
    });

    describe('with the word of a private preview link', () => {
      const forms = new WebFormsController();
      const auth = () => ({ tenant_id: seed.tenantId, user_id: seed.userId }) as never;
      const draftId = async (): Promise<string> => {
        const row = await db
          .selectFrom('web_forms')
          .select('id')
          .where('tenant_id', '=', seed.tenantId)
          .where('slug', '=', seed.draftSlug)
          .executeTakeFirstOrThrow();
        return String(row.id);
      };
      const preview = (slug: string, word: string, tenantSlug = seed.tenantSlug) =>
        app.inject({
          method: 'GET',
          url: `/api/forms/f/${slug}?t=${tenantSlug}&preview=${word}`,
          remoteAddress: nextIp(),
        });

      it('shows the draft, marked as a preview and never cached, and keeps the word out of the answer', async () => {
        const shared = (await forms.sharePreview(await draftId(), auth())) as { preview_token: string };
        expect(shared.preview_token.length).toBeGreaterThanOrEqual(32);

        const res = await preview(seed.draftSlug, shared.preview_token);
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        const body = res.json();
        expect(body).toMatchObject({ status: 'open', preview: true, form: { name: 'Draft form' } });
        expect(res.body).not.toContain(shared.preview_token);
      });

      it('stays closed for a wrong word, no word, and a word that was turned off', async () => {
        const id = await draftId();
        const shared = (await forms.sharePreview(id, auth())) as { preview_token: string };
        // Asking again keeps the link that was already sent.
        expect(await forms.sharePreview(id, auth())).toMatchObject({ preview_token: shared.preview_token });

        expect((await preview(seed.draftSlug, `${shared.preview_token}x`)).json().status).toBe('closed');
        expect((await getForm(seed.draftSlug, seed.tenantSlug)).json().status).toBe('closed');

        expect(await forms.stopPreview(id, auth())).toMatchObject({ preview_token: null });
        expect((await preview(seed.draftSlug, shared.preview_token)).json().status).toBe('closed');
      });

      it('still accepts no response, and does not open the form of another workspace', async () => {
        const shared = (await forms.sharePreview(await draftId(), auth())) as { preview_token: string };
        const sent = await postJson(seed.draftSlug, seed.tenantSlug, {
          full_name: 'Early Bird',
          email: 'early@example.com',
        });
        expect(sent.statusCode).toBe(404);
        expect(await submissions()).toHaveLength(0);

        expect((await preview(seed.draftSlug, shared.preview_token, seed.otherTenantSlug)).statusCode).toBe(404);
      });

      it('is the ordinary open form once published, and closed once archived or on Free', async () => {
        const id = await draftId();
        const shared = (await forms.sharePreview(id, auth())) as { preview_token: string };
        await forms.publishForm(id, auth());
        const live = (await preview(seed.draftSlug, shared.preview_token)).json();
        expect(live.status).toBe('open');
        expect(live.preview).toBeUndefined();

        await forms.archiveForm(id, auth());
        expect((await preview(seed.draftSlug, shared.preview_token)).json().status).toBe('closed');

        await forms.restoreForm(id, auth());
        expect((await preview(seed.draftSlug, shared.preview_token)).json().status).toBe('open');
        await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', seed.tenantId).execute();
        expect((await preview(seed.draftSlug, shared.preview_token)).json().status).toBe('closed');
      });

      it('is not made for a form of another workspace', async () => {
        const elsewhere = { tenant_id: seed.otherTenantId, user_id: seed.userId } as never;
        await expect(forms.sharePreview(await draftId(), elsewhere)).rejects.toThrow(/couldn’t find that form/);
        await expect(forms.stopPreview(await draftId(), elsewhere)).rejects.toThrow(/couldn’t find that form/);
      });
    });

    it('404s for an unknown slug and for an unknown tenant', async () => {
      const missingSlug = await getForm('no-such-form', seed.tenantSlug);
      expect(missingSlug.statusCode).toBe(404);
      expect(missingSlug.json()).toEqual({ error: 'We couldn’t find that form. It may have been deleted.' });

      const missingTenant = await getForm(seed.publishedSlug, `nope${rand()}`);
      expect(missingTenant.statusCode).toBe(404);
    });

    it("does not serve tenant A's form when the request resolves tenant B (cross-tenant isolation)", async () => {
      const res = await getForm(seed.publishedSlug, seed.otherTenantSlug);
      expect(res.statusCode).toBe(404);
    });

    it('resolves the tenant from the Host subdomain when no ?t= is given', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/forms/f/${seed.publishedSlug}`,
        headers: { host: `${seed.tenantSlug}.localhost` },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('open');
    });

    it('404s donation forms — they only render on the server-rendered /d/:slug page', async () => {
      const res = await getForm(seed.donationSlug, seed.tenantSlug);
      expect(res.statusCode).toBe(404);
    });

    // The public page assigns redirect_url to window.location.href, so a row written before the
    // http/https check existed must not reach the browser at all.
    it('returns redirect_url as null when the stored value is a javascript: URL', async () => {
      await db
        .updateTable('web_forms')
        .set({ redirect_url: 'javascript:alert(document.domain)' })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.publishedFormId)
        .execute();

      const res = await getForm(seed.publishedSlug, seed.tenantSlug);

      expect(res.statusCode).toBe(200);
      expect(res.json().form.redirect_url).toBeNull();
    });

    it('returns an ordinary https redirect_url unchanged', async () => {
      await db
        .updateTable('web_forms')
        .set({ redirect_url: 'https://example.org/thanks' })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', seed.publishedFormId)
        .execute();

      const res = await getForm(seed.publishedSlug, seed.tenantSlug);

      expect(res.statusCode).toBe(200);
      expect(res.json().form.redirect_url).toBe('https://example.org/thanks');
    });
  });

  // GET /d/:slug --------------------------------------------------------------------------------

  describe('GET /d/:slug', () => {
    describe('with the word of a private preview link', () => {
      const forms = new WebFormsController();
      const auth = () => ({ tenant_id: seed.tenantId, user_id: seed.userId }) as never;
      const page = (query: string) =>
        app.inject({
          method: 'GET',
          url: `/api/forms/d/${seed.donationSlug}?t=${seed.tenantSlug}${query}`,
          remoteAddress: nextIp(),
        });
      /** Makes the seeded donation page a draft and returns the word of its preview link. */
      const draftWithLink = async (): Promise<string> => {
        const row = await db
          .updateTable('web_forms')
          .set({ status: 'draft' })
          .where('tenant_id', '=', seed.tenantId)
          .where('slug', '=', seed.donationSlug)
          .returning('id')
          .executeTakeFirstOrThrow();
        const shared = (await forms.sharePreview(String(row.id), auth())) as { preview_token: string };
        return shared.preview_token;
      };

      it('shows the draft as a preview that cannot be sent, never cached, before payments are set up', async () => {
        vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(false as any);
        const word = await draftWithLink();

        const res = await page(`&preview=${word}`);

        expect(res.statusCode).toBe(200);
        expect(res.body).toContain('Give today');
        expect(res.body).toContain('Private preview.');
        expect(res.body).toMatch(/<button type="submit" id="donation-submit" class="wide" disabled>/);
        expect(res.body).not.toContain('<script');
        expect(res.body).not.toContain(word);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['x-robots-tag']).toBe('noindex');
      });

      it('shows nothing without the word, with a wrong word, or once the link is turned off', async () => {
        const word = await draftWithLink();

        expect((await page('')).statusCode).toBe(404);
        expect((await page(`&preview=${'x'.repeat(word.length)}`)).statusCode).toBe(404);

        const row = await db
          .selectFrom('web_forms')
          .select('id')
          .where('tenant_id', '=', seed.tenantId)
          .where('slug', '=', seed.donationSlug)
          .executeTakeFirstOrThrow();
        await forms.stopPreview(String(row.id), auth());
        expect((await page(`&preview=${word}`)).statusCode).toBe(404);
      });

      it('takes no gift for the draft, and a published page ignores the word', async () => {
        const word = await draftWithLink();
        const sent = await app.inject({
          method: 'POST',
          url: `/api/forms/submit/${seed.donationSlug}?t=${seed.tenantSlug}&preview=${word}`,
          remoteAddress: nextIp(),
          headers: { 'content-type': 'application/json' },
          payload: { amount: '25', email: 'donor@example.com', first_name: 'A', last_name: 'B' },
        });
        expect(sent.statusCode).toBeGreaterThanOrEqual(400);
        expect(await db.selectFrom('donations').select('id').where('tenant_id', '=', seed.tenantId).execute()).toEqual(
          [],
        );

        vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(true as any);
        await db
          .updateTable('web_forms')
          .set({ status: 'published' })
          .where('tenant_id', '=', seed.tenantId)
          .where('slug', '=', seed.donationSlug)
          .execute();
        const live = await page(`&preview=${word}`);
        expect(live.statusCode).toBe(200);
        expect(live.body).not.toContain('Private preview.');
        expect(live.body).toContain('<script');
      });
    });

    it('renders the donation page HTML with honeypot and amount fields', async () => {
      vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(true as any);

      const res = await app.inject({
        method: 'GET',
        url: `/api/forms/d/${seed.donationSlug}?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
      });

      expect(res.statusCode).toBe(200);
      expect(String(res.headers['content-type'])).toContain('text/html');
      expect(res.body).toContain('Give today');
      expect(res.body).toContain('name="_hp"');
      expect(res.body).toContain('name="amount"');
      // A phone offers saved contact details, and a number pad for the phone number.
      expect(res.body).toContain('<input type="email" autocomplete="email" id="email"');
      expect(res.body).toContain('<input type="tel" autocomplete="tel" id="mobile"');
      // The donor reads who gets the money before typing anything.
      expect(res.body).toContain('Your donation goes to <strong>Spec Org</strong>.');
      expect(res.body).not.toContain('The payment was cancelled');
      // Submit action carries the tenant subdomain back to /submit/:slug.
      expect(res.body).toContain(`/api/forms/submit/${seed.donationSlug}?t=${seed.tenantSlug}`);
    });

    it('tells a donor who came back from the payment page that nothing was charged', async () => {
      vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(true as any);
      const res = await app.inject({
        method: 'GET',
        url: `/api/forms/d/${seed.donationSlug}?t=${seed.tenantSlug}&checkout_cancel=true`,
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('The payment was cancelled and you were not charged.');
      expect(res.body).toContain('id="donation-form"');
    });

    it('says a page is not available for a wrong link, and names the organization when it is known', async () => {
      const wrongForm = await app.inject({
        method: 'GET',
        url: `/api/forms/d/no-such-form?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
      });
      expect(wrongForm.statusCode).toBe(404);
      expect(wrongForm.body).toContain('This page is not available');
      expect(wrongForm.body).toContain('Spec Org');

      const wrongOrganization = await app.inject({
        method: 'GET',
        url: `/api/forms/d/${seed.donationSlug}?t=no-such-organization`,
        remoteAddress: nextIp(),
      });
      expect(wrongOrganization.statusCode).toBe(404);
      expect(wrongOrganization.body).toContain('This page is not available');
      expect(wrongOrganization.body).not.toContain('Spec Org');
    });

    it('403s with friendly copy when the residency gate fails (fail-closed)', async () => {
      vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(false as any);

      const res = await app.inject({
        method: 'GET',
        url: `/api/forms/d/${seed.donationSlug}?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
      });

      expect(res.statusCode).toBe(403);
      expect(res.body).toContain('isn’t accepting online donations yet');
    });

    it('404s standard forms on the donation page', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/forms/d/${seed.publishedSlug}?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // Donation submissions ------------------------------------------------------------------------

  describe('public donations', () => {
    const originalKeys = { site: env.turnstileSiteKey, secret: env.turnstileSecretKey };
    const TOKEN = 't'.repeat(2048);
    const DONOR = {
      first_name: 'Dana',
      last_name: 'Donor',
      email: 'dana@example.com',
      street1: '1 Main St',
      city: 'Toronto',
      state: 'ON',
      zip: 'M5V 2T6',
      country: 'CA',
    };
    const siteverify = vi.fn();
    let oneTime: ReturnType<typeof vi.spyOn>;
    let monthly: ReturnType<typeof vi.spyOn>;

    const cloudflareSays = (body: Record<string, unknown>): void => {
      siteverify.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
    };
    const turnOnCheck = (): void => {
      env.turnstileSiteKey = 'site-key';
      env.turnstileSecretKey = 'secret-key';
    };
    const postHtml = (slug: string, payload: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: `/api/forms/submit/${slug}?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' },
        payload: new URLSearchParams(payload).toString(),
      });
    const getPage = (slug: string) =>
      app.inject({ method: 'GET', url: `/api/forms/d/${slug}?t=${seed.tenantSlug}`, remoteAddress: nextIp() });
    const checkoutsCounted = async (tenantId: string): Promise<number> => {
      const rows = await db
        .selectFrom('rate_limits')
        .select('count')
        .where('key', '=', `donation-checkout:${tenantId}`)
        .execute();
      return rows.reduce((sum: number, row: { count: number }) => sum + Number(row.count), 0);
    };
    const expectNothingHappened = async (): Promise<void> => {
      expect(await persons()).toHaveLength(0);
      expect(await checkoutsCounted(seed.tenantId)).toBe(0);
      expect(oneTime).not.toHaveBeenCalled();
      expect(monthly).not.toHaveBeenCalled();
    };

    beforeEach(async () => {
      env.turnstileSiteKey = undefined;
      env.turnstileSecretKey = undefined;
      siteverify.mockReset();
      vi.stubGlobal('fetch', siteverify);
      vi.spyOn(DonationsController.prototype, 'mayAcceptDonations').mockResolvedValue(true as any);
      oneTime = vi
        .spyOn(DonationsService.prototype, 'createCheckoutSession')
        .mockResolvedValue({ url: 'https://checkout.example/one-time' });
      monthly = vi
        .spyOn(DonationsService.prototype, 'createRecurringCheckoutSession')
        .mockResolvedValue({ url: 'https://checkout.example/monthly' });
      // Above a year of the largest online monthly gift (12 × 10,000), so the workspace's own limit
      // does not decide these tests.
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: 'donations.limit', value: JSON.stringify(200_000) })
        .execute();
    });

    afterEach(() => {
      env.turnstileSiteKey = originalKeys.site;
      env.turnstileSecretKey = originalKeys.secret;
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });

    it.each(['4.99', '10000.01', '0.001', '1e3', '12abc', '-5', ''])(
      'refuses %j on both forms, states the limits and writes nothing',
      async (amount) => {
        for (const [slug, field] of [
          [seed.donationSlug, 'amount'],
          [seed.monthlySlug, 'monthly_amount'],
        ] as const) {
          const res = await postJson(slug, seed.tenantSlug, { ...DONOR, [field]: amount });
          expect(res.statusCode).toBe(400);
          expect(res.json().error).toBe(onlineDonationAmountMessage('CAD'));
        }
        await expectNothingHappened();
      },
    );

    it.each([
      ['5', 500],
      ['10000', 1_000_000],
      ['$10,000.00', 1_000_000],
    ])('accepts %j on both forms', async (amount, cents) => {
      const single = await postJson(seed.donationSlug, seed.tenantSlug, { ...DONOR, amount });
      expect(single.json()).toEqual({ success: true, redirect_url: 'https://checkout.example/one-time' });
      expect(oneTime.mock.calls[0]?.[2]).toBe(cents);

      const recurring = await postJson(seed.monthlySlug, seed.tenantSlug, { ...DONOR, monthly_amount: amount });
      expect(recurring.json()).toEqual({ success: true, redirect_url: 'https://checkout.example/monthly' });
      expect(monthly.mock.calls[0]?.[2]).toBe(cents);
    });

    it('starts 30 checkouts an hour for a workspace, refuses the 31st and leaves other workspaces alone', async () => {
      // Ten minutes into an hour, so the window cannot end during the test.
      const hour = 60 * 60 * 1000;
      const now = Math.floor(Date.now() / hour) * hour + hour / 6;
      vi.useFakeTimers({ toFake: ['Date'], now });
      await db
        .insertInto('rate_limits')
        .values([
          { key: `donation-checkout:${seed.tenantId}`, window_start: new Date(now - hour / 6), count: 29 },
          { key: `donation-checkout:${seed.otherTenantId}`, window_start: new Date(now - hour / 6), count: 0 },
        ])
        .execute();

      const thirtieth = await postJson(seed.donationSlug, seed.tenantSlug, { ...DONOR, amount: '50' });
      expect(thirtieth.statusCode).toBe(200);

      const next = await postJson(seed.monthlySlug, seed.tenantSlug, {
        ...DONOR,
        email: 'late@example.com',
        monthly_amount: '50',
      });
      expect(next.statusCode).toBe(429);
      expect(next.json().error).toContain('you have not been charged. Please try again later.');
      expect(monthly).not.toHaveBeenCalled();
      expect((await persons()).map((p: { email: string }) => p.email)).toEqual(['dana@example.com']);
      expect(await checkoutsCounted(seed.otherTenantId)).toBe(0);
    });

    it('counts a checkout only for the workspace it belongs to', async () => {
      await postJson(seed.donationSlug, seed.tenantSlug, { ...DONOR, amount: '50' });
      expect(await checkoutsCounted(seed.tenantId)).toBe(1);
      expect(await checkoutsCounted(seed.otherTenantId)).toBe(0);
    });

    it('with no keys, shows no check and asks Cloudflare nothing', async () => {
      const page = await getPage(seed.donationSlug);
      expect(page.body).not.toContain('security-check"');
      const res = await postHtml(seed.donationSlug, { ...DONOR, amount: '50' });
      expect(res.statusCode).toBe(302);
      expect(res.headers['location']).toBe('https://checkout.example/one-time');
      expect(siteverify).not.toHaveBeenCalled();
    });

    it('renders the check and the policy it needs on both donation pages, with the amount limits', async () => {
      turnOnCheck();
      for (const [slug, field] of [
        [seed.donationSlug, 'amount'],
        [seed.monthlySlug, 'monthly_amount'],
      ] as const) {
        const page = await getPage(slug);
        expect(page.body).toContain('data-sitekey="site-key"');
        expect(page.body).not.toContain('secret-key');
        expect(page.body).toContain(`name="${field}"`);
        expect(page.body).toContain('name="street1"');
        expect(page.body).toContain('Give between $5.00 and $10,000.00 CAD.');
        const csp = String(page.headers['content-security-policy']);
        expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
        expect(csp).toContain('frame-src https://challenges.cloudflare.com');
        expect(csp).toContain("frame-ancestors 'none'");
      }
      const script = await app.inject({ method: 'GET', url: '/api/forms/donation-page.js' });
      expect(script.headers['content-type']).toContain('text/javascript');
      expect(String(script.headers['content-security-policy'])).not.toContain('cloudflare');
    });

    it('refuses a JSON submission without a token, or with one Cloudflare rejects, and writes nothing', async () => {
      turnOnCheck();
      const missing = await postJson(seed.donationSlug, seed.tenantSlug, { ...DONOR, amount: '50' });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error).toContain('the security check was not completed');

      cloudflareSays({ success: false, 'error-codes': ['invalid-input-response'] });
      const invalid = await postJson(seed.donationSlug, seed.tenantSlug, {
        ...DONOR,
        amount: '50',
        'cf-turnstile-response': 'forged',
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().error).toContain('the security check failed or expired');
      await expectNothingHappened();
    });

    it('accepts a confirmed token of the greatest length and stores it nowhere', async () => {
      turnOnCheck();
      cloudflareSays({ success: true, action: 'donation', hostname: `${seed.tenantSlug}.localhost` });
      const res = await postJson(seed.donationSlug, seed.tenantSlug, {
        ...DONOR,
        amount: '50',
        'cf-turnstile-response': TOKEN,
      });
      expect(res.statusCode).toBe(200);
      expect(siteverify).toHaveBeenCalledOnce();

      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', seed.tenantId).execute();
      const activity = await db
        .selectFrom('user_activity')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(await submissions()).toHaveLength(0);
      expect(JSON.stringify([await persons(), jobs, activity])).not.toContain(TOKEN.slice(0, 100));
    });

    it('accepts the submission when Cloudflare cannot be reached', async () => {
      turnOnCheck();
      siteverify.mockRejectedValue(new TypeError('fetch failed'));
      const res = await postJson(seed.donationSlug, seed.tenantSlug, {
        ...DONOR,
        amount: '50',
        'cf-turnstile-response': 'token',
      });
      expect(res.statusCode).toBe(200);
    });

    it('answers a form pasted into another website with a page that runs the check and keeps the answers', async () => {
      turnOnCheck();
      const res = await postHtml(seed.donationSlug, { ...DONOR, first_name: '"><b>Dana', amount: '50', _hp: '' });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('One more step');
      expect(res.body).toContain('data-sitekey="site-key"');
      expect(res.body).toContain('<input type="hidden" name="amount" value="50" />');
      expect(res.body).toContain('value="&quot;&gt;&lt;b&gt;Dana"');
      expect(res.body).toContain(`action="/api/forms/submit/${seed.donationSlug}?t=${seed.tenantSlug}"`);
      expect(String(res.headers['content-security-policy'])).toContain('frame-src https://challenges.cloudflare.com');
      await expectNothingHappened();
    });

    it('never asks for the check on another kind of form', async () => {
      turnOnCheck();
      const res = await postJson(seed.publishedSlug, seed.tenantSlug, {
        full_name: 'Ada Lovelace',
        email: 'ada@example.com',
        'cf-turnstile-response': 'stray-token',
      });
      expect(res.statusCode).toBe(200);
      expect(siteverify).not.toHaveBeenCalled();
      expect(JSON.stringify(await submissions())).not.toContain('stray-token');
    });

    it('skips the check, but not the limits, for a workspace API key', async () => {
      turnOnCheck();
      const key = generateApiKey();
      await db
        .insertInto('workspace_api_keys')
        .values({
          tenant_id: seed.tenantId,
          key_hash: hashApiKey(key),
          key_preview: getKeyPreview(key),
        })
        .execute();
      const submit = (amount: string) =>
        app.inject({
          method: 'POST',
          url: `/api/forms/submit/${seed.donationSlug}`,
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
          payload: { ...DONOR, amount },
        });
      expect((await submit('4.99')).statusCode).toBe(400);
      expect((await submit('50')).statusCode).toBe(200);
      expect(siteverify).not.toHaveBeenCalled();
      expect(await checkoutsCounted(seed.tenantId)).toBe(1);
    });
  });

  // POST /submit/:slug --------------------------------------------------------------------------

  describe('POST /submit/:slug', () => {
    it('happy path: creates the person, submission row, consent, source tag and outbox job', async () => {
      const res = await postJson(seed.publishedSlug, seed.tenantSlug, {
        _hp: '',
        full_name: 'Anne Marie Smith',
        email: 'Anne@Example.com',
        mobile: '555-0101',
        favorite_color: 'teal',
        // Not one of this form's fields — must never reach the person record or the answers.
        street1: '1 Nowhere Lane',
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, redirect_url: null });

      // Person upserted by email; full_name split on the last space.
      const people = await persons();
      expect(people).toHaveLength(1);
      expect(people[0].email).toBe('anne@example.com');
      expect(people[0].first_name).toBe('Anne Marie');
      expect(people[0].last_name).toBe('Smith');
      expect(String(people[0].household_id)).toBe(seed.householdId); // placeholder household (no address given)

      // Durable response record: every payload key the form DEFINES, except the honeypot, lands in
      // answers. Keys the form does not define are dropped before anything reads them.
      const subs = await submissions();
      expect(subs).toHaveLength(1);
      expect(String(subs[0].form_id)).toBe(seed.publishedFormId);
      expect(String(subs[0].person_id)).toBe(String(people[0].id));
      const answers = parseJson(subs[0].answers);
      expect(answers['favorite_color']).toBe('teal');
      expect(answers['street1']).toBeUndefined();
      expect(answers['email']).toBe('Anne@Example.com');
      expect(answers['_hp']).toBeUndefined();

      // Consent (§15): subscribed immediately when double opt-in is off, sourced to the form's campaign.
      const consent = await db
        .selectFrom('campaign_subscriptions')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(consent).toHaveLength(1);
      expect(consent[0].status).toBe('subscribed');
      expect(consent[0].consent_source).toBe('form');
      expect(String(consent[0].campaign_id)).toBe(seed.campaignId);

      // Read-only provenance tag applied to the person.
      const tag = await db
        .selectFrom('tags')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .where('name', '=', 'source: join us')
        .executeTakeFirst();
      expect(tag).toBeDefined();
      const mapped = await db
        .selectFrom('map_peoples_tags')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .where('person_id', '=', people[0].id)
        .where('tag_id', '=', tag.id)
        .executeTakeFirst();
      expect(mapped).toBeDefined();

      // Notification email goes through the transactional outbox, never inline.
      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', seed.tenantId).execute();
      const types = jobs.map((j: { payload: unknown }) => parseJson(j.payload)['type']);
      expect(types).toContain('send-webform-notifications');

      // Attribution: the submission activity is logged against the form's creator.
      const activity = await db
        .selectFrom('user_activity')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .where('entity', '=', 'web_forms')
        .executeTakeFirst();
      expect(activity).toBeDefined();
      expect(String(activity.user_id)).toBe(seed.userId);
      // The log names the form, so the activity page never has to show its id.
      const form = await db
        .selectFrom('web_forms')
        .select('name')
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', activity.entity_id)
        .executeTakeFirstOrThrow();
      expect(parseJson(activity.metadata)['entity_label']).toBe(form.name);
    });

    it('browser (form-encoded, no JSON accept) submissions redirect to the success page', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/forms/submit/${seed.publishedSlug}?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'full_name=Carl+Ng&email=carl%40example.com&_hp=',
      });

      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(`/api/forms/success?t=${seed.tenantSlug}`);
      expect(await submissions()).toHaveLength(1);
    });

    // C5:FORMS-1, X1:FE-03. Two ticked boxes of one question arrive as two answers with one name.
    it('stores both options a visitor ticked on a form pasted into a website', async () => {
      const slug = `issues-${seed.publishedSlug}`;
      await db
        .insertInto('web_forms')
        .values({
          tenant_id: seed.tenantId,
          campaign_id: seed.campaignId,
          name: 'Survey',
          slug,
          status: 'published',
          form_type: 'standard',
          type: 'survey',
          fields: JSON.stringify([
            { key: 'email', label: 'Email', type: 'text', on: true, required: true },
            { key: 'issues', label: 'Issues', type: 'checks', options: ['Roads', 'Schools'], on: true, required: true },
          ]),
          target_tags: JSON.stringify([]),
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();
      const res = await app.inject({
        method: 'POST',
        url: `/api/forms/submit/${slug}?t=${seed.tenantSlug}`,
        remoteAddress: nextIp(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'email=carl%40example.com&issues=Roads&issues=Schools&_hp=',
      });

      expect(res.statusCode).toBe(302);
      const [submission] = await submissions();
      // The same text as from the hosted page.
      expect(parseJson(submission.answers)).toEqual({ email: 'carl@example.com', issues: 'Roads, Schools' });
    });

    it('rejects a submission with no email (the identity-key invariant) and writes nothing', async () => {
      const res = await postJson(seed.publishedSlug, seed.tenantSlug, { full_name: 'No Email' });

      // The visitor gets the actionable message, not a generic 500 (TRPCError → HTTP mapping).
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('Email address is required.');
      expect(await persons()).toHaveLength(0);
      expect(await submissions()).toHaveLength(0);
    });

    it('rejects a submission missing a configured required field and writes nothing', async () => {
      const res = await postJson(seed.publishedSlug, seed.tenantSlug, { email: 'missing-name@example.com' });

      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(/is required\./);
      expect(await persons()).toHaveLength(0);
      expect(await submissions()).toHaveLength(0);
    });

    it('silently accepts a honeypot-tripped submission without creating any rows', async () => {
      const res = await postJson(seed.publishedSlug, seed.tenantSlug, {
        _hp: 'I am a bot',
        full_name: 'Bot Bot',
        email: 'bot@example.com',
      });

      // Bots get a success response (no tell), but nothing is persisted.
      expect(res.statusCode).toBe(200);
      expect(res.json().success).toBe(true);
      expect(await persons()).toHaveLength(0);
      expect(await submissions()).toHaveLength(0);
    });

    it('rejects submissions to an unpublished form', async () => {
      const res = await postJson(seed.draftSlug, seed.tenantSlug, {
        full_name: 'Early Bird',
        email: 'early@example.com',
      });

      expect(res.statusCode).toBe(404);
      expect(await submissions()).toHaveLength(0);
    });

    it("rejects a submission for tenant A's slug resolved under tenant B", async () => {
      const res = await postJson(seed.publishedSlug, seed.otherTenantSlug, {
        full_name: 'Cross Tenant',
        email: 'cross@example.com',
      });

      expect(res.statusCode).toBe(404);
      expect(await submissions()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });

    it('rate limits the 6th submission from the same IP within the window', async () => {
      const ip = nextIp();
      for (let i = 0; i < 5; i++) {
        const ok = await postJson(
          seed.publishedSlug,
          seed.tenantSlug,
          { full_name: 'Rate Limit', email: 'rate@example.com', _hp: '' },
          ip,
        );
        expect(ok.statusCode).toBe(200);
      }

      const blocked = await postJson(
        seed.publishedSlug,
        seed.tenantSlug,
        { full_name: 'Rate Limit', email: 'rate@example.com', _hp: '' },
        ip,
      );

      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().error).toBe('Too many tries. Try again in a minute.');
      // Only the five allowed submissions persisted (all merged onto one person).
      expect(await submissions()).toHaveLength(5);
      expect(await persons()).toHaveLength(1);
    });

    it('re-submission merges onto the existing person and never resurrects an unsubscribe', async () => {
      const first = await postJson(seed.publishedSlug, seed.tenantSlug, {
        full_name: 'Bob Jones',
        email: 'bob@example.com',
      });
      expect(first.statusCode).toBe(200);

      // The person later unsubscribes — a deliberate opt-out must win over re-submits.
      await db
        .updateTable('campaign_subscriptions')
        .set({ status: 'unsubscribed' })
        .where('tenant_id', '=', seed.tenantId)
        .execute();

      const second = await postJson(seed.publishedSlug, seed.tenantSlug, {
        full_name: 'Bob Jones',
        email: 'BOB@example.com', // case-insensitive match
        notes: 'second visit',
      });
      expect(second.statusCode).toBe(200);

      expect(await persons()).toHaveLength(1);
      expect(await submissions()).toHaveLength(2);
      const consent = await db
        .selectFrom('campaign_subscriptions')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(consent).toHaveLength(1);
      expect(consent[0].status).toBe('unsubscribed');
    });

    it('double opt-in: new subscribers land pending with a confirmation email queued in the outbox', async () => {
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: 'communications.double_opt_in', value: JSON.stringify(true) })
        .execute();

      const res = await postJson(seed.publishedSlug, seed.tenantSlug, {
        full_name: 'Opt In',
        email: 'optin@example.com',
      });
      expect(res.statusCode).toBe(200);

      const consent = await db
        .selectFrom('campaign_subscriptions')
        .selectAll()
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(consent).toHaveLength(1);
      expect(consent[0].status).toBe('pending');
      expect(consent[0].consent_at).toBeNull();

      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', seed.tenantId).execute();
      const types = jobs.map((j: { payload: unknown }) => parseJson(j.payload)['type']);
      expect(types).toContain('send-subscription-confirmation');
    });

    // accounts-public-3: only a person the form had just created was sent the link, so a contact who
    // was already in the workspace stayed 'pending' with no way to confirm.
    describe('double opt-in for a person who is already a contact', () => {
      const EMAIL = 'known@example.com';
      const submit = async () => {
        const res = await postJson(seed.publishedSlug, seed.tenantSlug, { full_name: 'Known Person', email: EMAIL });
        expect(res.statusCode).toBe(200);
      };
      const confirmationJobs = async (): Promise<number> => {
        const jobs = await db
          .selectFrom('background_jobs')
          .select('payload')
          .where('tenant_id', '=', seed.tenantId)
          .execute();
        return jobs.filter(
          (j: { payload: unknown }) => parseJson(j.payload)['type'] === 'send-subscription-confirmation',
        ).length;
      };
      const consentStatuses = async (): Promise<string[]> =>
        (
          await db
            .selectFrom('campaign_subscriptions')
            .select('status')
            .where('tenant_id', '=', seed.tenantId)
            .execute()
        ).map((row: { status: string }) => row.status);

      beforeEach(async () => {
        await db
          .insertInto('settings')
          .values({ tenant_id: seed.tenantId, key: 'communications.double_opt_in', value: JSON.stringify(true) })
          .execute();
      });

      const addContact = async (status?: string): Promise<void> => {
        const by = { createdby_id: seed.userId, updatedby_id: seed.userId };
        const person = await db
          .insertInto('persons')
          .values({
            tenant_id: seed.tenantId,
            campaign_id: seed.campaignId,
            household_id: seed.householdId,
            first_name: 'Known',
            email: EMAIL,
            ...by,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (!status) return;
        await db
          .insertInto('campaign_subscriptions')
          .values({
            tenant_id: seed.tenantId,
            campaign_id: seed.campaignId,
            person_id: person.id,
            email: EMAIL,
            status,
            consent_source: 'form',
            ...by,
          })
          .execute();
      };

      it('sends the link, and sends it again while they have not confirmed, at most three times a day', async () => {
        await addContact();
        const sentAfterEach: number[] = [];
        for (let i = 0; i < 4; i++) {
          await submit();
          sentAfterEach.push(await confirmationJobs());
        }
        expect(sentAfterEach).toEqual([1, 2, 3, 3]);
        expect(await consentStatuses()).toEqual(['pending']);
      });

      it('sends one link to a person the form creates', async () => {
        await submit();
        expect(await confirmationJobs()).toBe(1);
      });

      it('sends nothing to a person who is subscribed', async () => {
        await addContact('subscribed');
        await submit();
        expect(await submissions()).toHaveLength(1);
        expect(await confirmationJobs()).toBe(0);
        expect(await consentStatuses()).toEqual(['subscribed']);
      });

      it('sends the link to a person who is unsubscribed, and leaves them unsubscribed until they open it', async () => {
        await addContact('unsubscribed');
        await submit();
        expect(await submissions()).toHaveLength(1);
        expect(await confirmationJobs()).toBe(1);
        expect(await consentStatuses()).toEqual(['unsubscribed']);
      });
    });

    describe('workspace API key (server-side integrations)', () => {
      // Mirrors the settings flow: only the SHA-256 hash and a preview are stored.
      async function createWorkspaceKey(tenantId: string): Promise<string> {
        const key = generateApiKey();
        await db
          .insertInto('workspace_api_keys')
          .values({ tenant_id: tenantId, key_hash: hashApiKey(key), key_preview: getKeyPreview(key) })
          .execute();
        return key;
      }

      // No ?t= and no subdomain — the key alone must identify the tenant.
      const postKeyed = (slug: string, key: string, payload: Record<string, string>, ip?: string) =>
        app.inject({
          method: 'POST',
          url: `/api/forms/submit/${slug}`,
          remoteAddress: ip ?? nextIp(),
          headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${key}` },
          payload,
        });

      it('identifies the tenant from the key alone and stamps last_used_at', async () => {
        const key = await createWorkspaceKey(seed.tenantId);
        const res = await postKeyed(seed.publishedSlug, key, {
          full_name: 'Server Side',
          email: 'server@example.com',
        });

        expect(res.statusCode).toBe(200);
        expect(await submissions()).toHaveLength(1);
        const keyRow = await db
          .selectFrom('workspace_api_keys')
          .selectAll()
          .where('tenant_id', '=', seed.tenantId)
          .executeTakeFirstOrThrow();
        expect(keyRow.last_used_at).not.toBeNull();
      });

      it('rejects an unknown key with 401 and writes nothing', async () => {
        const res = await postKeyed(seed.publishedSlug, 'ws_definitely-not-a-real-key', {
          full_name: 'Nope',
          email: 'nope@example.com',
        });

        expect(res.statusCode).toBe(401);
        expect(await submissions()).toHaveLength(0);
        expect(await persons()).toHaveLength(0);
      });

      it("never reaches across tenants — tenant B's key cannot submit tenant A's form", async () => {
        const otherKey = await createWorkspaceKey(seed.otherTenantId);
        const res = await postKeyed(seed.publishedSlug, otherKey, {
          full_name: 'Cross Tenant',
          email: 'cross-key@example.com',
        });

        expect(res.statusCode).toBe(404);
        expect(await submissions()).toHaveLength(0);
        expect(await persons()).toHaveLength(0);
      });

      it('bypasses the per-IP limit — server integrations share one IP', async () => {
        const key = await createWorkspaceKey(seed.tenantId);
        const ip = nextIp();
        for (let i = 0; i < 6; i++) {
          const ok = await postKeyed(
            seed.publishedSlug,
            key,
            { full_name: 'Batch Import', email: `batch-${i}@example.com`, _hp: '' },
            ip,
          );
          expect(ok.statusCode).toBe(200);
        }
        // The anonymous per-IP cap is 5/minute; all six keyed submissions landed.
        expect(await submissions()).toHaveLength(6);
      });
    });

    // ------------------------------------------------------------------------------------------
    // The post-submit redirect address.
    //
    // A browser submission answers with a Location header built from the form's stored
    // redirect_url. The value is set by anyone who can edit a form, and rows written before the
    // http/https check existed are never re-validated when read, so the route re-checks at the
    // sink. Sending a visitor from the workspace's own form address to an arbitrary one is worth
    // refusing on its own, quite apart from the script-execution problem on the SPA page.
    // ------------------------------------------------------------------------------------------

    describe('post-submit redirect', () => {
      const UNSAFE = 'javascript:alert(document.domain)';

      /** A published form written straight to the table, so no validation ever ran on it. */
      async function seedFormWithRedirect(slug: string, redirectUrl: string): Promise<void> {
        await db
          .insertInto('web_forms')
          .values({
            tenant_id: seed.tenantId,
            campaign_id: seed.campaignId,
            name: `Legacy ${slug}`,
            slug,
            status: 'published',
            form_type: 'standard',
            type: 'signup',
            redirect_url: redirectUrl,
            fields: JSON.stringify(PUBLISHED_FIELDS),
            target_tags: JSON.stringify([]),
            createdby_id: seed.userId,
            updatedby_id: seed.userId,
          })
          .execute();
      }

      const postForm = (slug: string) =>
        app.inject({
          method: 'POST',
          url: `/api/forms/submit/${slug}?t=${seed.tenantSlug}`,
          remoteAddress: nextIp(),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: 'full_name=Vi+Sitor&email=vi%40example.com&_hp=',
        });

      it('sends a browser to the success page instead of a stored javascript: value', async () => {
        await seedFormWithRedirect('legacy-bad-redirect', UNSAFE);

        const res = await postForm('legacy-bad-redirect');

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(`/api/forms/success?t=${seed.tenantSlug}`);
        // The submission itself still succeeded — the refusal drops the redirect, not the response.
        expect(await submissions()).toHaveLength(1);
      });

      it('still honours a stored https redirect, cross-origin included', async () => {
        await seedFormWithRedirect('legacy-good-redirect', 'https://someone-elses-site.example/thanks');

        const res = await postForm('legacy-good-redirect');

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe('https://someone-elses-site.example/thanks');
      });

      it('returns null rather than the stored javascript: value to a JSON caller', async () => {
        await seedFormWithRedirect('legacy-json-redirect', UNSAFE);

        const res = await postJson('legacy-json-redirect', seed.tenantSlug, {
          full_name: 'Vi Sitor',
          email: 'vi-json@example.com',
          _hp: '',
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, redirect_url: null });
      });

      // The controller already filters on read, so the route's own re-check is unreachable through
      // a stored row. These two drive it directly: the controller is stubbed to hand back a raw
      // value, which is what the route would face if the controller guard were ever bypassed.
      it('refuses a javascript: value handed to it by the controller', async () => {
        vi.spyOn(WebFormsController.prototype, 'submitFormPublic').mockResolvedValue({
          redirect_url: UNSAFE,
        } as never);

        const res = await postForm(seed.publishedSlug);

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(`/api/forms/success?t=${seed.tenantSlug}`);
      });

      it('refuses a credential-carrying URL handed to it by the controller', async () => {
        vi.spyOn(WebFormsController.prototype, 'submitFormPublic').mockResolvedValue({
          redirect_url: 'https://accounts.example.org@evil.test/',
        } as never);

        const res = await postForm(seed.publishedSlug);

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(`/api/forms/success?t=${seed.tenantSlug}`);
      });

      it('passes through an http(s) value handed to it by the controller', async () => {
        vi.spyOn(WebFormsController.prototype, 'submitFormPublic').mockResolvedValue({
          redirect_url: 'http://example.org/done',
        } as never);

        const res = await postForm(seed.publishedSlug);

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe('http://example.org/done');
      });
    });

    it('rejects an oversized payload at the body-size limit', async () => {
      const res = await postJson(seed.publishedSlug, seed.tenantSlug, {
        full_name: 'Big Payload',
        email: 'big@example.com',
        notes: 'x'.repeat(1_100_000), // over Fastify's default 1 MiB bodyLimit
      });

      expect(res.statusCode).toBe(413);
      expect(await submissions()).toHaveLength(0);
    });
  });

  // GET /success --------------------------------------------------------------------------------

  describe('GET /success', () => {
    it('never records a mock donation when ALLOW_MOCK_PAYMENTS is off (fail-closed)', async () => {
      const spy = vi.spyOn(DonationsController.prototype, 'confirmMockDonation').mockResolvedValue(undefined as any);

      // Local dev .env.test files may opt in to mock payments; pin the gate OFF so this test
      // always asserts the production (fail-closed) posture. Restored below.
      const previous = env.allowMockPayments;
      (env as any).allowMockPayments = false;
      try {
        const res = await app.inject({
          method: 'GET',
          url:
            `/api/forms/success?is_mock=true&checkout_session_id=cs_test_123&person_id=1` +
            `&tenant_id=${seed.tenantId}&amount_cents=5000&user_id=${seed.userId}`,
          remoteAddress: nextIp(),
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toContain('Thank you!');
        // Attacker-controlled params must not mint donations unless mock payments are explicitly on.
        expect(spy).not.toHaveBeenCalled();
      } finally {
        (env as any).allowMockPayments = previous;
      }
    });
  });

  it('says a refused submission was not submitted, and an unknown result could not be confirmed', async () => {
    const submit = vi.spyOn(WebFormsController.prototype, 'submitFormPublic');
    submit.mockRejectedValueOnce(Object.assign(new Error('internal detail'), { statusCode: 422 }));
    const refused = await postJson(seed.publishedSlug, seed.tenantSlug, {});
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error).toBe('Your response wasn’t submitted. Check your answers and try again.');

    submit.mockRejectedValueOnce(new Error('internal detail'));
    const unknown = await postJson(seed.publishedSlug, seed.tenantSlug, {});
    expect(unknown.statusCode).toBe(500);
    expect(unknown.json().error).toBe(
      'We couldn’t confirm your response. Check with the organizer before submitting it again.',
    );
    submit.mockRestore();
  });
});
