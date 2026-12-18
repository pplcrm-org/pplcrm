import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { hashToken } from '../../lib/token-hash';
import {
  COMPANY_LOOKUPS_PER_TENANT_PER_DAY,
  CompaniesEnrichmentService,
  SWEEP_LOOKUPS_PER_TENANT_PER_DAY,
} from './services/companies-enrichment.service';
import { CompaniesRouter } from './trpc.router';

/**
 * Google Places company lookups are billed per request (REVIEW9 JOB-3). These tests configure a
 * real-looking API key and count the HTTP requests that would reach Google, because the plan gate
 * and the daily limit deliberately do not apply to the free mock lookups.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const REQUESTS_PER_LOOKUP = 2;
const SESSION_ID = 'lookup-limits-session';
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('Google Places lookup plan gate and daily limit', () => {
  const ctx = useTestTransaction();
  const originalKey = env.googleMapsApiKey;
  const googleRequests = vi.fn();
  let tenantId: string;
  let userId: string;

  const limitKey = (): string => `companyLookup:day:${tenantId}`;

  async function addTenant(plan: string, demo = false): Promise<void> {
    tenantId = rand();
    userId = rand();
    await ctx.trx
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Lookup Tenant',
        subscription_plan: plan,
        demo_mode_at: demo ? new Date() : null,
      })
      .execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `lookup-${userId}@example.com`,
        password: 'password',
        first_name: 'Look',
        last_name: 'Up',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await ctx.trx
      .insertInto('sessions')
      .values({
        id: rand(),
        session_id: hashToken(SESSION_ID),
        tenant_id: tenantId,
        user_id: userId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
  }

  async function addCompanies(count: number, enriched = false): Promise<string[]> {
    const rows = await ctx.trx
      .insertInto('companies')
      .values(
        Array.from({ length: count }, (_, i) => ({
          tenant_id: tenantId,
          name: `Acme ${i}`,
          enrichment: enriched ? JSON.stringify({ google_enriched: true }) : null,
          createdby_id: userId,
          updatedby_id: userId,
        })),
      )
      .returning('id')
      .execute();
    return rows.map((r) => String(r.id));
  }

  async function addCompany(enriched = false): Promise<string> {
    const [id] = await addCompanies(1, enriched);
    return id ?? '';
  }

  /** Records `count` lookups as already made today. */
  async function useLookups(count: number): Promise<void> {
    await ctx.trx
      .insertInto('rate_limits')
      .values({ key: limitKey(), window_start: new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS), count })
      .execute();
  }

  async function lookupsUsed(): Promise<number> {
    const row = await ctx.trx
      .selectFrom('rate_limits')
      .select('count')
      .where('key', '=', limitKey())
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  async function queuedJobs(): Promise<number> {
    const rows = await ctx.trx
      .selectFrom('background_jobs')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      .execute();
    return rows.length;
  }

  const caller = () =>
    CompaniesRouter.createCaller({
      auth: { tenant_id: tenantId, user_id: userId, session_id: SESSION_ID, role: 'admin' },
    } as any);
  /** Open the company's page. The base repository reads outside the test transaction, so stub the row. */
  const viewCompany = (id: string) => {
    vi.spyOn(BaseRepository.prototype, 'getOneById').mockResolvedValue({ id, enrichment: null } as never);
    return caller().getById(id);
  };
  const service = (): CompaniesEnrichmentService => new CompaniesEnrichmentService(ctx.trx);

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development');
    (env as { googleMapsApiKey?: string }).googleMapsApiKey = 'real-looking-key';
    googleRequests.mockReset();
    vi.stubGlobal('fetch', (url: string) => {
      googleRequests(url);
      const body = url.includes('textsearch')
        ? { status: 'OK', results: [{ place_id: 'p1' }] }
        : { status: 'OK', result: { website: 'https://acme.example' } };
      return Promise.resolve(new Response(JSON.stringify(body)));
    });
    // Everything, including the sign-in check and the limiter, runs in the rolled-back transaction.
    vi.spyOn(BaseRepository.prototype, 'db', 'get').mockReturnValue(ctx.trx as never);
    vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue(ctx.trx as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (env as { googleMapsApiKey?: string }).googleMapsApiKey = originalKey;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe('plan gate', () => {
    it.each(['free', 'grassroots'])('refuses the New Company lookup on %s without a Google request', async (plan) => {
      await addTenant(plan);
      await expect(caller().lookupEnrichment({ name: 'Acme' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining('Movement'),
      });
      expect(googleRequests).not.toHaveBeenCalled();
    });

    it('refuses Enrich on Free and queues nothing', async () => {
      await addTenant('free');
      const id = await addCompany();
      await expect(caller().enrich({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await queuedJobs()).toBe(0);
    });

    it('opening a company on Free still returns it, and queues nothing', async () => {
      await addTenant('free');
      const id = await addCompany();
      expect(await viewCompany(id)).toMatchObject({ id });
      expect(await queuedJobs()).toBe(0);
    });

    it('opening a company on Movement queues a lookup', async () => {
      await addTenant('movement');
      await viewCompany(await addCompany());
      expect(await queuedJobs()).toBe(1);
    });

    it('a job queued before a downgrade makes no Google request', async () => {
      await addTenant('free');
      await service().enrichCompany(await addCompany(), tenantId);
      expect(googleRequests).not.toHaveBeenCalled();
    });

    it('the daily sweep skips a Free tenant', async () => {
      await addTenant('free');
      await addCompanies(2);
      expect(await service().queueUnenrichedCompanies(tenantId)).toBe(0);
    });

    it('looks the company up on Movement, and counts one lookup', async () => {
      await addTenant('movement');
      expect(await caller().lookupEnrichment({ name: 'Acme' })).toMatchObject({ website: 'https://acme.example' });
      expect(googleRequests).toHaveBeenCalledTimes(REQUESTS_PER_LOOKUP);
      expect(await lookupsUsed()).toBe(1);
    });

    it('gates a demo workspace as Movement, as geocoding does', async () => {
      await addTenant('free', true);
      await caller().lookupEnrichment({ name: 'Acme' });
      expect(googleRequests).toHaveBeenCalledTimes(REQUESTS_PER_LOOKUP);
    });
  });

  describe('daily limit', () => {
    it('allows the last lookup of the day and refuses the next', async () => {
      await addTenant('movement');
      await useLookups(COMPANY_LOOKUPS_PER_TENANT_PER_DAY - 1);
      await caller().lookupEnrichment({ name: 'Acme' });
      await expect(caller().lookupEnrichment({ name: 'Other' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(googleRequests).toHaveBeenCalledTimes(REQUESTS_PER_LOOKUP);
    });

    it('refuses Enrich once the limit is used, and queues nothing', async () => {
      await addTenant('movement');
      await useLookups(COMPANY_LOOKUPS_PER_TENANT_PER_DAY);
      const id = await addCompany();
      await expect(caller().enrich({ id, force: true })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(await queuedJobs()).toBe(0);
    });

    it('opening a company once the limit is used queues nothing', async () => {
      await addTenant('movement');
      await useLookups(COMPANY_LOOKUPS_PER_TENANT_PER_DAY);
      await viewCompany(await addCompany());
      expect(await queuedJobs()).toBe(0);
    });

    it('a job that runs after the limit is used makes no request and leaves the company for a later sweep', async () => {
      await addTenant('movement');
      await useLookups(COMPANY_LOOKUPS_PER_TENANT_PER_DAY);
      const id = await addCompany();
      await service().enrichCompany(id, tenantId);
      expect(googleRequests).not.toHaveBeenCalled();
      const row = await ctx.trx
        .selectFrom('companies')
        .select('enrichment')
        .where('id', '=', id)
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst();
      expect(row?.enrichment).toBeNull();
    });

    it('counts each lookup a job makes, and none for a company already enriched', async () => {
      await addTenant('movement');
      await service().enrichCompany(await addCompany(), tenantId);
      await service().enrichCompany(await addCompany(true), tenantId);
      expect(await lookupsUsed()).toBe(1);
    });

    it('the sweep queues no more than its share for one tenant', async () => {
      await addTenant('movement');
      await addCompanies(SWEEP_LOOKUPS_PER_TENANT_PER_DAY + 5);
      expect(await service().queueUnenrichedCompanies(tenantId)).toBe(SWEEP_LOOKUPS_PER_TENANT_PER_DAY);
    });
  });

  it('two Enrich calls for one company queue one job', async () => {
    await addTenant('movement');
    const id = await addCompany(true);
    expect(await caller().enrich({ id, force: true })).toEqual({ queued: true });
    expect(await caller().enrich({ id, force: true })).toEqual({ queued: true });
    expect(await queuedJobs()).toBe(1);
  });
});
