import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SettingsController } from './controller';
import { SendGridWhitelabelService } from '../../lib/mail/sendgrid-whitelabel.service';
import { BaseRepository } from '../../lib/base.repo';
import { TRPCError } from '@trpc/server';
import { createSigner } from 'fast-jwt';
import { env } from '../../../env';
import { HouseholdsController } from '../households/controller';
import { assertPlanSelected } from '../../lib/demo-guard';
import { DEMO_MANIFEST_SETTINGS_KEY } from '../../lib/demo-manifest';
import { STRIPE_ACCOUNT_ID_KEY, STRIPE_ACCOUNT_STATUS_KEY } from '../donations/stripe-connect';
import { sql } from 'kysely';
import { runWithTenant } from '../../lib/tenant-context';
import { executeJob } from '../../jobs/job-handlers';

async function createTestSeed(db: any) {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();

  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Test Tenant Settings',
      // Sender/phone/domain verification is gated on a settled plan (see demo-guard); the
      // baseline tenant has one so these specs exercise the behaviour under test, not the gate.
      subscription_plan: 'free',
      subscription_status: 'active',
    })
    .execute();

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();

  return { tenantId, userId };
}

async function cleanTenant(db: any, tenantId: string) {
  // Durable rate-limit buckets embed the tenant id in their key rather than a tenant_id column.
  await db.deleteFrom('rate_limits').where('key', 'like', `%${tenantId}%`).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('workspace_api_keys').where('tenant_id', '=', tenantId).execute();
  // Activity rows reference authusers, so they have to go first — any controller method under
  // test that logs activity would otherwise break teardown for the whole file.
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('SettingsController Integration', () => {
  const controller = new SettingsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    // verifyDmarc/verifyCname do live DNS against third-party nameservers with no timeout —
    // ratelimit.com started answering SERVFAIL (2026-08-01) and blew the 5s test budget.
    // These specs assert controller behaviour, not real DNS; `false` is exactly what an
    // unresolvable record yields, so the fail-closed spec keeps its meaning.
    vi.spyOn(SendGridWhitelabelService.prototype, 'verifyDmarc').mockResolvedValue(false);
    vi.spyOn(SendGridWhitelabelService.prototype, 'verifyCname').mockResolvedValue(false);
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanTenant(db, tenantId);
  });

  it('should block direct updates to communications.verified_emails', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    await expect(
      controller.upsert(auth, [{ key: 'communications.verified_emails', value: ['spam@example.com'] }]),
    ).rejects.toThrow(
      new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Verified emails list cannot be modified directly.',
      }),
    );
  });

  it('should block direct updates to every server-managed settings key', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    await expect(
      controller.upsert(auth, [
        { key: 'communications.verified_domains', value: [{ domain: 'evil.com', status: 'verified' }] },
      ]),
    ).rejects.toThrow(/cannot be modified directly/);

    // Forging the Stripe Connect status would bypass the donations fail-closed gate.
    await expect(
      controller.upsert(auth, [{ key: STRIPE_ACCOUNT_STATUS_KEY, value: { chargesEnabled: true } }]),
    ).rejects.toThrow(/cannot be modified directly/);
    await expect(controller.upsert(auth, [{ key: STRIPE_ACCOUNT_ID_KEY, value: 'acct_evil' }])).rejects.toThrow(
      /cannot be modified directly/,
    );

    await expect(controller.upsert(auth, [{ key: DEMO_MANIFEST_SETTINGS_KEY, value: {} }])).rejects.toThrow(
      /cannot be modified directly/,
    );
  });

  it('should allow ordinary settings updates while the tenant is in demo mode', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;
    await db.updateTable('tenants').set({ demo_mode_at: new Date() }).where('id', '=', tenantId).execute();

    const snapshot = await controller.upsert(auth, [{ key: 'organization.name', value: 'Demo Org' }]);
    expect(snapshot['organization.name']).toBe('Demo Org');
  });

  it('should show the workspace name until an organization name is saved', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;
    const { name } = await db.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirstOrThrow();

    expect((await controller.getSnapshot(auth))['organization.name']).toBe(name);
    await controller.upsert(auth, [{ key: 'organization.name', value: 'New Name' }]);
    expect((await controller.getSnapshot(auth))['organization.name']).toBe('New Name');
  });

  it('should block sender verification until a plan is chosen', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;
    await db.updateTable('tenants').set({ subscription_status: null }).where('id', '=', tenantId).execute();

    await expect(controller.requestEmailVerification(auth, 'no-plan@example.com')).rejects.toThrow(/plan/i);
    await expect(controller.addVerifiedDomain(auth, 'no-plan.com')).rejects.toThrow(/plan/i);
    await expect(controller.requestPhoneVerification(auth, '+14165550123')).rejects.toThrow(/plan/i);
  });

  it('should not gate sender verification on demo mode once a plan is chosen', async () => {
    // The go-live wizard verifies the phone and the sending domain BEFORE the demo data is
    // removed. Gating those on demo mode deadlocked it — the step that unblocks demo removal
    // was itself blocked by the demo.
    await db
      .updateTable('tenants')
      .set({ demo_mode_at: new Date(), subscription_status: 'active', subscription_plan: 'free' })
      .where('id', '=', tenantId)
      .execute();

    await expect(assertPlanSelected(db, tenantId)).resolves.toBeUndefined();
  });

  it('should block a From address on an unverified domain, and an unverified reply_to', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    // The From address is gated on the DOMAIN, matching the send guard.
    await expect(
      controller.upsert(auth, [{ key: 'communications.default_from_email', value: 'unverified@example.com' }]),
    ).rejects.toThrow(/domain you have verified/i);

    // Reply-to is gated on single-address verification, which is unchanged: it only has to be
    // an address the tenant proved it controls, since nothing is sent *from* it.
    await expect(
      controller.upsert(auth, [{ key: 'communications.reply_to', value: 'unverified@example.com' }]),
    ).rejects.toThrow(
      new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Verify this email address before you use it as the Reply-to address.',
      }),
    );
  });

  /**
   * Single-sender verification proves an address is yours; it does NOT make bulk mail from it
   * deliverable, because DMARC aligns on the domain. Accepting a verified Gmail as the From
   * address used to save fine and then fail at the moment of sending — the exact trap this
   * asserts is gone.
   */
  it('should refuse a verified single-sender address whose domain is not verified', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;
    await controller.getRepo().upsertMany({
      tenant_id: tenantId,
      user_id: userId,
      entries: [{ key: 'communications.verified_emails', value: ['someone@gmail.com'] }],
    });

    await expect(
      controller.upsert(auth, [{ key: 'communications.default_from_email', value: 'someone@gmail.com' }]),
    ).rejects.toThrow(/domain you have verified|pplCRM sending address/i);

    // ...but it is perfectly good as a Reply-to, which is the whole point of the shared-domain path.
    const result = await controller.upsert(auth, [{ key: 'communications.reply_to', value: 'someone@gmail.com' }]);
    expect(result['communications.reply_to']).toBe('someone@gmail.com');
  });

  it('should allow a From address on a verified domain', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;
    await controller.getRepo().upsertMany({
      tenant_id: tenantId,
      user_id: userId,
      entries: [
        { key: 'communications.verified_domains', value: [{ domain: 'vote-jane.org', status: 'verified' }] },
        { key: 'communications.verified_emails', value: ['news@vote-jane.org'] },
      ],
    });

    const result = await controller.upsert(auth, [
      { key: 'communications.default_from_email', value: 'news@vote-jane.org' },
      { key: 'communications.reply_to', value: 'news@vote-jane.org' },
    ]);

    expect(result['communications.default_from_email']).toBe('news@vote-jane.org');
    expect(result['communications.reply_to']).toBe('news@vote-jane.org');
  });

  describe('platform sending domain', () => {
    let savedDomain: string | undefined;

    beforeEach(async () => {
      savedDomain = env.sendgridSharedSendingDomain;
      env.sendgridSharedSendingDomain = 'send.pplcrm.test';
      await db
        .updateTable('tenants')
        .set({ slug: `t-${tenantId}` })
        .where('id', '=', tenantId)
        .execute();
    });

    afterEach(() => {
      env.sendgridSharedSendingDomain = savedDomain;
    });

    it('accepts this tenant’s own platform address with nothing verified', async () => {
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      const result = await controller.upsert(auth, [
        { key: 'communications.default_from_email', value: `t-${tenantId}@send.pplcrm.test` },
      ]);

      expect(result['communications.default_from_email']).toBe(`t-${tenantId}@send.pplcrm.test`);
    });

    // The domain is shared, so a domain-only check would let any tenant send as any other.
    it('refuses another workspace’s platform address', async () => {
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      await expect(
        controller.upsert(auth, [{ key: 'communications.default_from_email', value: 'someone-else@send.pplcrm.test' }]),
      ).rejects.toThrow(/belongs to another workspace/i);
    });

    it('refuses the platform address when the feature is switched off', async () => {
      env.sendgridSharedSendingDomain = undefined;
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      await expect(
        controller.upsert(auth, [
          { key: 'communications.default_from_email', value: `t-${tenantId}@send.pplcrm.test` },
        ]),
      ).rejects.toThrow(/domain you have verified/i);
    });
  });

  it('should enqueue a verification email on requestEmailVerification', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    const res = await controller.requestEmailVerification(auth, 'verify-me@example.com');
    expect(res.success).toBe(true);

    // Verify background job was enqueued
    const job = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).executeTakeFirst();

    expect(job).toBeDefined();
    const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
    expect(payload.type).toBe('send-transactional-email');
    expect(payload.to).toBe('verify-me@example.com');
    expect(payload.subject).toContain('Verify your sender email address');
  });

  it('should enforce requestEmailVerification rate limit', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    // First request should pass
    await controller.requestEmailVerification(auth, 'ratelimit@example.com');

    // Second request within a minute should fail with TOO_MANY_REQUESTS
    await expect(controller.requestEmailVerification(auth, 'ratelimit@example.com')).rejects.toThrow(
      /^Wait \d+ seconds/,
    );
  });

  it('should enforce verifyVerifiedDomain rate limit', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    // Add the domain first
    await controller.addVerifiedDomain(auth, 'ratelimit.com');

    // First check should pass
    await controller.verifyVerifiedDomain(auth, 'ratelimit.com');

    // Second check within a minute should fail with TOO_MANY_REQUESTS
    await expect(controller.verifyVerifiedDomain(auth, 'ratelimit.com')).rejects.toThrow(/^Wait \d+ seconds/);
  });

  it('should cap phone verification SMS per tenant with a durable counter', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;
    // Random numbers per run: the per-number bucket lives in Postgres and would otherwise
    // collide across test runs inside the same hour window.
    const base = 2000000 + Math.floor(Math.random() * 7000000);
    const number = (i: number) => `+1416${base + i}`;
    const usedKeys = [0, 1, 2, 3].map((i) => `phoneVerifyRequest:${number(i)}`);

    try {
      for (let i = 0; i < 3; i++) {
        const res = await controller.requestPhoneVerification(auth, number(i));
        expect(res.success).toBe(true);
      }
      // Distinct destination each time, so only the per-tenant ceiling can refuse this one.
      await expect(controller.requestPhoneVerification(auth, number(3))).rejects.toThrow(/too many requests/i);

      // The counter must live in Postgres, not a per-process Map: each pass costs a Twilio
      // SMS, so the ceiling has to survive a deploy and be shared across replicas.
      const bucket = await db
        .selectFrom('rate_limits')
        .select(['count'])
        .where('key', '=', `phoneVerifyRequest:${tenantId}`)
        .executeTakeFirst();
      expect(bucket).toBeDefined();
    } finally {
      await db.deleteFrom('rate_limits').where('key', 'in', usedKeys).execute();
    }
  });

  it('should cap phone verification SMS per destination number across tenants', async () => {
    // SMS-bombing a victim from several workspaces: the per-number bucket is shared, so a
    // fresh tenant gets refused once the number itself is exhausted.
    const victimNumber = `+1416${2000000 + Math.floor(Math.random() * 7000000)}`;
    const other = await createTestSeed(db);
    try {
      const authA = { tenant_id: tenantId, user_id: userId } as any;
      for (let i = 0; i < 3; i++) {
        await controller.requestPhoneVerification(authA, victimNumber);
      }
      const authB = { tenant_id: other.tenantId, user_id: other.userId } as any;
      await expect(controller.requestPhoneVerification(authB, victimNumber)).rejects.toThrow(/too many requests/i);
    } finally {
      await db.deleteFrom('rate_limits').where('key', '=', `phoneVerifyRequest:${victimNumber}`).execute();
      await cleanTenant(db, other.tenantId);
    }
  });

  it('keeps the confirmed sending phone while another one waits for its code, and shows neither in full', async () => {
    const auth: any = { tenant_id: tenantId, user_id: userId };
    const middle = String(2000000 + Math.floor(Math.random() * 7000000));
    const [first, second] = [`+1416${middle}`, `+1647${middle}`];
    /** Asks for a code and reads it from the text message that is waiting to be sent. */
    const requestCode = async (phone: string): Promise<string> => {
      await controller.requestPhoneVerification(auth, phone);
      const jobs: { payload: { to?: string; body?: string } }[] = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenantId)
        .execute();
      const text = jobs.find((job) => job.payload.to === phone)?.payload.body ?? '';
      return /\b\d{6}\b/.exec(text)?.[0] ?? '';
    };
    try {
      await controller.confirmPhoneVerification(auth, await requestCode(first));
      await requestCode(second);
      // Codes start at 100000, so this one is never right.
      await expect(controller.confirmPhoneVerification(auth, '000000')).rejects.toThrow('Incorrect code');
      const stored = await db
        .selectFrom('tenants')
        .select(['sending_phone', 'pending_phone'])
        .where('id', '=', tenantId)
        .executeTakeFirstOrThrow();
      expect(stored).toEqual({ sending_phone: first, pending_phone: second });
      const status = await controller.getPhoneVerificationStatus(auth);
      expect(status.verified).toBe(true);
      expect(JSON.stringify(status)).not.toContain(middle);
    } finally {
      const keys = [`phoneVerifyRequest:${first}`, `phoneVerifyRequest:${second}`];
      await db.deleteFrom('rate_limits').where('key', 'in', keys).execute();
    }
  });

  it('should add the email to verified_emails upon verifySenderEmail', async () => {
    const key = process.env['SHARED_SECRET'] || env.sharedSecret;
    const signer = createSigner({
      algorithm: 'HS256',
      key,
      expiresIn: '24h',
    });

    const token = signer({
      tenant_id: tenantId,
      email: 'success@example.com',
      purpose: 'verify-sender-email',
    });

    const res = await controller.verifySenderEmail(token);
    expect(res.success).toBe(true);
    expect(res.email).toBe('success@example.com');

    // Retrieve settings
    const snapshot = await controller.getSnapshot({ tenant_id: tenantId } as any);
    expect(snapshot['communications.verified_emails']).toContain('success@example.com');
  });

  it('should add a pending domain entry on addVerifiedDomain', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    const list = await controller.addVerifiedDomain(auth, 'testorg.com');
    expect(list).toBeDefined();
    expect(list.length).toBe(1);

    const domainEntry = list[0];
    expect(domainEntry.domain).toBe('testorg.com');
    expect(domainEntry.status).toBe('pending');
    expect(domainEntry.spf).toBe(false);
    expect(domainEntry.dkim).toBe(false);
    expect(domainEntry.dmarc).toBe(false);
    expect(domainEntry.domainAuthId).toBeDefined();
    expect(domainEntry.linkBrandingId).toBeDefined();
    expect(domainEntry.domainAuthDns?.mail_cname?.host).toBe('em.testorg.com');
    expect(domainEntry.linkBrandingDns?.domain?.host).toBe('email.testorg.com');

    // Check settings snapshot
    const snapshot = await controller.getSnapshot(auth);
    const verifiedDomains = snapshot['communications.verified_domains'] as any[];
    expect(verifiedDomains).toBeDefined();
    expect(verifiedDomains.length).toBe(1);
    expect(verifiedDomains[0].domain).toBe('testorg.com');
  });

  describe('one workspace per sending domain (N-5)', () => {
    let other: { tenantId: string; userId: string };
    beforeEach(async () => {
      other = await createTestSeed(db);
    });
    afterEach(async () => {
      await cleanTenant(db, other.tenantId);
    });
    const authFor = (seed: { tenantId: string; userId: string }) =>
      ({ tenant_id: seed.tenantId, user_id: seed.userId }) as any;

    it('refuses a domain another workspace has added, verified or not, inside a request context', async () => {
      const create = vi.spyOn(SendGridWhitelabelService.prototype, 'createDomainAuthentication');
      await controller.addVerifiedDomain(authFor(other), 'claimed-elsewhere.com');
      create.mockClear();

      // A signed-in request sees only its own workspace's rows; the check must still find the other one.
      await expect(
        runWithTenant(tenantId, () =>
          controller.addVerifiedDomain(authFor({ tenantId, userId }), ' Claimed-Elsewhere.com. '),
        ),
      ).rejects.toThrow(/already added in another pplCRM workspace/);
      expect(create).not.toHaveBeenCalled();

      await controller.verifyVerifiedDomain(authFor(other), 'claimed-elsewhere.com');
      await expect(
        controller.addVerifiedDomain(authFor({ tenantId, userId }), 'claimed-elsewhere.com'),
      ).rejects.toThrow(/already added in another pplCRM workspace/);
    });

    it('lets only one of two workspaces adding it together keep it, and removes the loser’s SendGrid records', async () => {
      const removed = vi.spyOn(SendGridWhitelabelService.prototype, 'deleteDomainAuthentication');
      // Hold both requests at SendGrid until both have passed the first check.
      const original = SendGridWhitelabelService.prototype.createLinkBranding;
      let waiting = 0;
      let release: () => void = () => undefined;
      const bothArrived = new Promise<void>((resolve) => (release = resolve));
      vi.spyOn(SendGridWhitelabelService.prototype, 'createLinkBranding').mockImplementation(async function (
        this: SendGridWhitelabelService,
        ...args: Parameters<typeof original>
      ) {
        if (++waiting === 2) release();
        await bothArrived;
        return original.apply(this, args);
      });

      const results = await Promise.allSettled([
        controller.addVerifiedDomain(authFor({ tenantId, userId }), 'raced.com'),
        controller.addVerifiedDomain(authFor(other), 'raced.com'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(removed).toHaveBeenCalledTimes(1);
    });

    it('does not verify a domain another workspace already verified', async () => {
      // Both lists hold it, as they could before the rule existed.
      const entry = { domain: 'shared-before.com', status: 'pending' };
      for (const [seed, status] of [
        [{ tenantId, userId }, 'pending'],
        [other, 'verified'],
      ] as const) {
        await db
          .insertInto('settings')
          .values({
            tenant_id: seed.tenantId,
            key: 'communications.verified_domains',
            value: JSON.stringify([{ ...entry, status }]),
            createdby_id: seed.userId,
            updatedby_id: seed.userId,
          })
          .execute();
      }
      await expect(controller.verifyVerifiedDomain(authFor({ tenantId, userId }), 'shared-before.com')).rejects.toThrow(
        /already added in another pplCRM workspace/,
      );
    });

    it('frees the domain when the other workspace removes it', async () => {
      await controller.addVerifiedDomain(authFor(other), 'handed-over.com');
      await controller.deleteVerifiedDomain(authFor(other), 'handed-over.com');
      const list = await controller.addVerifiedDomain(authFor({ tenantId, userId }), 'handed-over.com');
      expect(list.map((d) => d.domain)).toEqual(['handed-over.com']);
    });

    it.each(['pplcrm.com', 'PPLCRM.com.', 'mail.pplcrm.com'])('refuses pplCRM’s own domain %s', async (domain) => {
      await expect(controller.addVerifiedDomain(authFor({ tenantId, userId }), domain)).rejects.toThrow(
        /belongs to pplCRM/,
      );
    });

    it('allows a domain that only ends with the same letters', async () => {
      const list = await controller.addVerifiedDomain(authFor({ tenantId, userId }), 'notpplcrm.com');
      expect(list).toHaveLength(1);
    });
  });

  /** A real-looking platform key, with every SendGrid call replaced. */
  describe('with a SendGrid key', () => {
    const PLATFORM_KEY = `SG.${'k'.repeat(30)}`;
    const SUBUSER = 'free-tier';
    const sendgrid = SendGridWhitelabelService.prototype;
    const VALID = { valid: true, validationResults: { mail_cname: true, dkim1: true, dkim2: true } };
    let saved: Pick<typeof env, 'sendgridApiKey' | 'sendgridFreeTierSubuser'>;
    let nextId: number;
    const auth = (): any => ({ tenant_id: tenantId, user_id: userId });

    beforeEach(async () => {
      saved = { sendgridApiKey: env.sendgridApiKey, sendgridFreeTierSubuser: env.sendgridFreeTierSubuser };
      env.sendgridApiKey = PLATFORM_KEY;
      env.sendgridFreeTierSubuser = SUBUSER;
      nextId = 100;
      await db.updateTable('tenants').set({ subscription_plan: 'movement' }).where('id', '=', tenantId).execute();
      vi.spyOn(sendgrid, 'createDomainAuthentication').mockImplementation(async (domain) => ({
        id: nextId++,
        domain,
        subdomain: 'em',
        dns: {},
      }));
      vi.spyOn(sendgrid, 'createLinkBranding').mockImplementation(async (domain, _key, _subuser, subdomain) => ({
        id: nextId++,
        domain,
        subdomain: subdomain ?? 'email',
        valid: false,
        dns: {},
      }));
      vi.spyOn(sendgrid, 'validateDomainAuthentication').mockResolvedValue(VALID);
      vi.spyOn(sendgrid, 'validateLinkBranding').mockResolvedValue(true);
      vi.spyOn(sendgrid, 'associateDomainWithSubuser').mockResolvedValue(true);
      vi.spyOn(sendgrid, 'associateLinkWithSubuser').mockResolvedValue(true);
      vi.spyOn(sendgrid, 'deleteDomainAuthentication').mockResolvedValue(undefined);
      vi.spyOn(sendgrid, 'deleteLinkBranding').mockResolvedValue(undefined);
    });

    afterEach(() => {
      Object.assign(env, saved);
    });

    async function storedDomains(): Promise<any[]> {
      const row = await db
        .selectFrom('settings')
        .select('value')
        .where('tenant_id', '=', tenantId)
        .where('key', '=', 'communications.verified_domains')
        .executeTakeFirst();
      return row?.value ?? [];
    }

    // mail2-2
    it('stores nothing and removes the first record when the second cannot be created', async () => {
      vi.mocked(sendgrid.createLinkBranding).mockRejectedValue(new Error('refused'));

      await expect(controller.addVerifiedDomain(auth(), 'half-made.org')).rejects.toThrow('refused');

      expect(sendgrid.deleteDomainAuthentication).toHaveBeenCalledWith(100, PLATFORM_KEY, undefined);
      expect(await storedDomains()).toEqual([]);
    });

    it('keeps the working link record when its replacement cannot be created', async () => {
      await controller.addVerifiedDomain(auth(), 'keep-link.org');
      const before = await storedDomains();
      vi.mocked(sendgrid.createLinkBranding).mockRejectedValue(new Error('refused'));

      await expect(controller.setLinkSubdomain(auth(), 'keep-link.org', 'links')).rejects.toThrow('refused');

      expect(sendgrid.deleteLinkBranding).not.toHaveBeenCalled();
      expect(await storedDomains()).toEqual(before);
    });

    // mail2-11: each action wrote back the whole list as it was when the action started.
    // REVIEW6 T2-9: a sender address may not outlive the domain it was allowed for.
    it('takes the sender, reply and confirmed addresses of a removed domain with it, and its SendGrid records', async () => {
      await controller.addVerifiedDomain(auth(), 'gone.example');
      await controller.addVerifiedDomain(auth(), 'kept.example');
      const [gone, kept] = await storedDomains();
      const setting = (key: string, value: unknown) => ({ tenant_id: tenantId, key, value: JSON.stringify(value) });
      await db
        .insertInto('settings')
        .values([
          setting('communications.default_from_email', 'Office@Gone.example'),
          setting('communications.reply_to', 'reply@kept.example'),
          setting('communications.verified_emails', ['office@gone.example', 'reply@kept.example', 'a@x-gone.example']),
        ])
        .execute();

      await controller.deleteVerifiedDomain(auth(), 'Gone.example');
      const snapshot = await controller.getSnapshot(auth());
      expect(snapshot['communications.default_from_email']).toBe('');
      expect(snapshot['communications.reply_to']).toBe('reply@kept.example');
      expect(snapshot['communications.verified_emails']).toEqual(['reply@kept.example', 'a@x-gone.example']);
      expect((await storedDomains()).map((entry) => entry.domain)).toEqual(['kept.example']);
      expect(vi.mocked(sendgrid.deleteDomainAuthentication).mock.calls.map(([id]) => id)).toEqual([gone.domainAuthId]);
      expect(vi.mocked(sendgrid.deleteLinkBranding).mock.calls.map(([id]) => id)).toEqual([gone.linkBrandingId]);

      await controller.deleteVerifiedDomain(auth(), kept.domain);
      expect((await controller.getSnapshot(auth()))['communications.reply_to']).toBe('');
    });

    describe('two changes at the same time', () => {
      /** Starts verifying `domain` and holds it at SendGrid, runs `during`, then lets it finish. */
      async function whileVerifying(domain: string, during: () => Promise<unknown>): Promise<any[]> {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        let arrived: () => void = () => undefined;
        const atSendGrid = new Promise<void>((resolve) => (arrived = resolve));
        vi.mocked(sendgrid.validateDomainAuthentication).mockImplementationOnce(async () => {
          arrived();
          await held;
          return VALID;
        });
        const verifying = controller.verifyVerifiedDomain(auth(), domain);
        const settled = verifying.catch(() => undefined);
        await atSendGrid;
        try {
          await during();
        } finally {
          release();
          await settled;
        }
        return verifying;
      }

      beforeEach(async () => {
        await controller.addVerifiedDomain(auth(), 'first.org');
      });

      it('keeps a domain added while another is being verified', async () => {
        await whileVerifying('first.org', () => controller.addVerifiedDomain(auth(), 'second.org'));
        expect((await storedDomains()).map((d) => [d.domain, d.status])).toEqual([
          ['first.org', 'verified'],
          ['second.org', 'pending'],
        ]);
      });

      it('does not bring back a domain deleted while another is being verified', async () => {
        await controller.addVerifiedDomain(auth(), 'second.org');
        await whileVerifying('first.org', () => controller.deleteVerifiedDomain(auth(), 'second.org'));
        expect((await storedDomains()).map((d) => [d.domain, d.status])).toEqual([['first.org', 'verified']]);
      });

      it('does not bring back the domain itself when it is deleted during its own check', async () => {
        await expect(
          whileVerifying('first.org', () => controller.deleteVerifiedDomain(auth(), 'first.org')),
        ).rejects.toMatchObject({ status: 404 });
        expect(await storedDomains()).toEqual([]);
      });

      it('keeps a new link record made during the check, and does not count the old one’s result', async () => {
        await whileVerifying('first.org', () => controller.setLinkSubdomain(auth(), 'first.org', 'links'));
        const [entry] = await storedDomains();
        expect(entry).toMatchObject({ linkSubdomain: 'links', linkBrandingId: 102, status: 'pending' });
      });

      it('keeps both of two domains added together', async () => {
        await Promise.all([
          controller.addVerifiedDomain(auth(), 'second.org'),
          controller.addVerifiedDomain(auth(), 'third.org'),
        ]);
        expect((await storedDomains()).map((d) => d.domain).sort()).toEqual(['first.org', 'second.org', 'third.org']);
      });

      it('removes the new link record when the domain is deleted while it is being made', async () => {
        vi.mocked(sendgrid.createLinkBranding).mockImplementationOnce(async (domain) => {
          await controller.deleteVerifiedDomain(auth(), domain);
          return { id: 555, domain, subdomain: 'links', valid: false, dns: {} };
        });
        await expect(controller.setLinkSubdomain(auth(), 'first.org', 'links')).rejects.toMatchObject({ status: 404 });
        expect(sendgrid.deleteLinkBranding).toHaveBeenCalledWith(555, PLATFORM_KEY, undefined);
        expect(await storedDomains()).toEqual([]);
      });

      it('leaves no link record behind when the link is changed while the domain is being deleted', async () => {
        const atSendGrid = new Set([101]);
        vi.mocked(sendgrid.createLinkBranding).mockImplementationOnce(async (domain) => {
          atSendGrid.add(555);
          return { id: 555, domain, subdomain: 'links', valid: false, dns: {} };
        });
        vi.mocked(sendgrid.deleteLinkBranding).mockImplementation(async (id) => {
          atSendGrid.delete(id);
        });
        vi.mocked(sendgrid.deleteDomainAuthentication).mockImplementationOnce(async () => {
          await controller.setLinkSubdomain(auth(), 'first.org', 'links');
        });

        await controller.deleteVerifiedDomain(auth(), 'first.org');

        expect(await storedDomains()).toEqual([]);
        expect([...atSendGrid]).toEqual([]);
      });
    });

    // mail2-7: on Free, mail goes out through the shared subuser, which signs only for domains linked to it.
    describe('after a move from a paid plan to Free', () => {
      const runJob = (): Promise<void> => executeJob({ type: 'associate_free_tier_domains', tenant_id: tenantId }, db);

      beforeEach(async () => {
        await controller.addVerifiedDomain(auth(), 'paid.org');
        await controller.verifyVerifiedDomain(auth(), 'paid.org');
        expect((await storedDomains())[0]).toMatchObject({ status: 'verified' });
        await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', tenantId).execute();
      });

      it('links the verified domain to the free-tier subuser once, and only then lets it send', async () => {
        const chooseFrom = (): Promise<unknown> =>
          controller.upsert(auth(), [{ key: 'communications.default_from_email', value: 'news@paid.org' }]);
        await expect(chooseFrom()).rejects.toThrow(/Free plan/);

        await runJob();
        await runJob();

        expect(vi.mocked(sendgrid.associateDomainWithSubuser).mock.calls).toEqual([[100, SUBUSER, PLATFORM_KEY]]);
        expect(vi.mocked(sendgrid.associateLinkWithSubuser).mock.calls).toEqual([[101, SUBUSER, PLATFORM_KEY]]);
        expect((await storedDomains())[0]).toMatchObject({ status: 'verified', subuserAssociated: true });
        await expect(chooseFrom()).resolves.toBeDefined();
      });

      it('fails, so that it is tried again, when SendGrid does not accept the link', async () => {
        vi.mocked(sendgrid.associateLinkWithSubuser).mockResolvedValueOnce(false);
        await expect(runJob()).rejects.toThrow(/paid\.org/);
        expect((await storedDomains())[0].subuserAssociated).not.toBe(true);
        await runJob();
        expect((await storedDomains())[0].subuserAssociated).toBe(true);
      });

      it('does nothing when the workspace has moved back to a paid plan', async () => {
        await db.updateTable('tenants').set({ subscription_plan: 'movement' }).where('id', '=', tenantId).execute();
        await runJob();
        expect(sendgrid.associateDomainWithSubuser).not.toHaveBeenCalled();
      });
    });
  });

  it('should honour a chosen link subdomain when adding a domain', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    const list = await controller.addVerifiedDomain(auth, 'chosen-label.com', 'links');
    const entry = list[0];
    expect(entry.linkSubdomain).toBe('links');
    expect(entry.linkBrandingDns?.domain?.host).toBe('links.chosen-label.com');
  });

  it('should reject a link subdomain that is not a single DNS label', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    // A dot would silently produce a deeper host than the checklist shows the user.
    await expect(controller.addVerifiedDomain(auth, 'bad-label.com', 'a.b')).rejects.toThrow(/with no dots/);
    await expect(controller.addVerifiedDomain(auth, 'bad-label.com', '-nope')).rejects.toThrow(/with no dots/);
  });

  /**
   * The collision that makes a different label necessary usually surfaces AFTER the domain is
   * added — you find out `email.<domain>` is taken when you go to create the record — so this has
   * to work without discarding the rest of the setup.
   */
  it('should move the link subdomain without touching the domain authentication', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    const added = await controller.addVerifiedDomain(auth, 'moveme.com');
    const originalAuthId = added[0].domainAuthId;
    expect(added[0].linkBrandingDns?.domain?.host).toBe('email.moveme.com');

    const moved = await controller.setLinkSubdomain(auth, 'moveme.com', 'Go ');
    const entry = moved.find((d: any) => d.domain === 'moveme.com');

    expect(entry.linkSubdomain).toBe('go');
    expect(entry.linkBrandingDns?.domain?.host).toBe('go.moveme.com');
    // The DKIM/SPF side is untouched — re-doing it would throw away possibly-validated records.
    expect(entry.domainAuthId).toBe(originalAuthId);
    // The new CNAME cannot be in DNS yet, so the domain drops back to pending.
    expect(entry.linkBranded).toBe(false);
    expect(entry.status).toBe('pending');
  });

  it('should verify a domain successfully on verifyVerifiedDomain', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    // First add the domain
    await controller.addVerifiedDomain(auth, 'mytestdomain.com');

    // Perform verification (auto-passes only because ALLOW_MOCK_DOMAIN_VERIFICATION=true in .env.test)
    const list = await controller.verifyVerifiedDomain(auth, 'mytestdomain.com');
    expect(list).toBeDefined();

    const entry = list.find((d) => d.domain === 'mytestdomain.com');
    expect(entry).toBeDefined();
    expect(entry.status).toBe('verified');
    expect(entry.spf).toBe(true);
    expect(entry.dkim).toBe(true);
    expect(entry.dmarc).toBe(true);
    expect(entry.linkBranded).toBe(true);
  });

  it('should NOT auto-verify a domain without the explicit mock opt-in (fail closed)', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    await controller.addVerifiedDomain(auth, 'failclosed.example');

    // Simulate a deploy with no SendGrid key and no ALLOW_MOCK_DOMAIN_VERIFICATION: the
    // real DNS checks fail (the domain doesn't exist) and nothing may auto-pass.
    const original = env.allowMockDomainVerification;
    (env as { allowMockDomainVerification: boolean }).allowMockDomainVerification = false;
    try {
      const list = await controller.verifyVerifiedDomain(auth, 'failclosed.example');
      const entry = list.find((d) => d.domain === 'failclosed.example');
      expect(entry).toBeDefined();
      expect(entry.status).toBe('pending');
      expect(entry.spf).toBe(false);
      expect(entry.dkim).toBe(false);
      expect(entry.linkBranded).toBe(false);
    } finally {
      (env as { allowMockDomainVerification: boolean }).allowMockDomainVerification = original;
    }
  });

  it('should remove the domain from verified list on deleteVerifiedDomain', async () => {
    const auth = { tenant_id: tenantId, user_id: userId } as any;

    // Add domain
    await controller.addVerifiedDomain(auth, 'deleteme.com');

    // Delete it
    const list = await controller.deleteVerifiedDomain(auth, 'deleteme.com');
    expect(list.length).toBe(0);

    // Snapshot check
    const snapshot = await controller.getSnapshot(auth);
    const verifiedDomains = snapshot['communications.verified_domains'] as any[];
    expect(verifiedDomains.length).toBe(0);
  });

  it('should enforce recomputeAddressFingerprints rate limit of once a month', async () => {
    const householdsController = new HouseholdsController();

    // First recompute request should successfully queue a job
    await householdsController.recomputeAddressFingerprints(tenantId);

    // Verify a background job was created
    const job = await db
      .selectFrom('background_jobs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where(sql`payload->>'type'`, '=', 'recompute_address_fingerprints')
      .executeTakeFirst();

    expect(job).toBeDefined();

    // Second request should fail since one exists in the 30-day window
    await expect(householdsController.recomputeAddressFingerprints(tenantId)).rejects.toThrow(
      /Addresses can be checked once a month/,
    );
  });

  describe('workspace API keys', () => {
    /** API access is Grassroots+ (GATED_FEATURES.api); the baseline seed is Free. */
    async function entitle(id: string) {
      await db.updateTable('tenants').set({ subscription_plan: 'grassroots' }).where('id', '=', id).execute();
    }

    it('should refuse to issue a key on the Free plan', async () => {
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      await expect(controller.createApiKey(auth)).rejects.toThrow(/plan/i);
      expect(await controller.listApiKeys(auth)).toEqual([]);
    });

    it('should return the raw key exactly once, then only a preview', async () => {
      await entitle(tenantId);
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      const created = await controller.createApiKey(auth);
      expect(created.key).toMatch(/\S/);
      expect(created.slot).toBe(1);

      const [stored] = await controller.listApiKeys(auth);
      // The preview is a prefix, never the key — anything else means the key is retrievable twice.
      expect(stored.preview).toBe(created.preview);
      expect(stored.preview).not.toBe(created.key);
      expect(created.key).toContain(created.preview);
      expect(stored.lastUsedAt).toBeNull();
    });

    it('should hold two keys at once so a rotation can overlap, and refuse a third', async () => {
      await entitle(tenantId);
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      const first = await controller.createApiKey(auth);
      const second = await controller.createApiKey(auth);

      // The whole point: issuing the second key must NOT invalidate the first, or rotation is
      // still an outage.
      expect(second.key).not.toBe(first.key);
      expect([first.slot, second.slot].sort()).toEqual([1, 2]);
      expect((await controller.listApiKeys(auth)).length).toBe(2);

      await expect(controller.createApiKey(auth)).rejects.toThrow(/Revoke one/i);
    });

    it('should free the slot on revoke so a replacement can be issued', async () => {
      await entitle(tenantId);
      const auth = { tenant_id: tenantId, user_id: userId } as any;

      await controller.createApiKey(auth);
      const second = await controller.createApiKey(auth);
      await controller.revokeApiKey(auth, 1);

      const remaining = await controller.listApiKeys(auth);
      expect(remaining.length).toBe(1);
      expect(remaining[0].preview).toBe(second.preview);

      const replacement = await controller.createApiKey(auth);
      expect(replacement.slot).toBe(1);
    });

    it('should let a downgraded tenant still list and revoke keys it can no longer use', async () => {
      await entitle(tenantId);
      const auth = { tenant_id: tenantId, user_id: userId } as any;
      await controller.createApiKey(auth);

      await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', tenantId).execute();

      // Taking a credential out of service must never require an upgrade.
      expect((await controller.listApiKeys(auth)).length).toBe(1);
      await controller.revokeApiKey(auth, 1);
      expect(await controller.listApiKeys(auth)).toEqual([]);
    });

    it('should not let one tenant revoke another tenant key', async () => {
      const victim = await createTestSeed(db);
      try {
        await entitle(tenantId);
        await entitle(victim.tenantId);
        const victimAuth = { tenant_id: victim.tenantId, user_id: victim.userId } as any;
        const attackerAuth = { tenant_id: tenantId, user_id: userId } as any;

        const victimKey = await controller.createApiKey(victimAuth);
        await controller.createApiKey(attackerAuth);
        // Same slot number, different tenant — revoke is keyed on both.
        await controller.revokeApiKey(attackerAuth, 1);

        const survivors = await controller.listApiKeys(victimAuth);
        expect(survivors.length).toBe(1);
        expect(survivors[0].preview).toBe(victimKey.preview);
      } finally {
        await cleanTenant(db, victim.tenantId);
      }
    });
  });
});
