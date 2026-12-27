import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const guard = vi.hoisted(() => ({ resolve: vi.fn(() => Promise.resolve()) }));
vi.mock('../../lib/outbound-url-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/outbound-url-guard')>()),
  resolveSafeOutboundHost: guard.resolve,
}));

import { BaseRepository } from '../../lib/base.repo';
import { BadRequestError, ConflictError } from '../../errors/app-errors';
import { OutsideServiceError } from '../../lib/jobs/job-errors';
import { MAX_SUBSCRIPTIONS_PER_TENANT, queueZapierTrigger, ZapierService } from './zapier.service';

/**
 * Database invariants for Zapier REST-hook subscriptions (2026-08-28-zapier-rest-hooks).
 *
 * The constraint change these pin down: a tenant may hold SEVERAL subscriptions per event
 * type (one per Zap), deduped only on the exact (tenant, event, URL) triple. A mock cannot
 * see any of that — the uniqueness lives in uq_zapier_subscriptions_tenant_event_url.
 */
describe('ZapierService subscriptions (database invariants)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test access to the shared Kysely instance
  const db = (BaseRepository as any)._db;
  const service = new ZapierService();

  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  let tenantId: string;

  const countRows = async (): Promise<number> => {
    const rows = await db.selectFrom('zapier_subscriptions').select('id').where('tenant_id', '=', tenantId).execute();
    return rows.length;
  };

  beforeEach(async () => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Zapier service spec', subscription_plan: 'grassroots' })
      .execute();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('zapier_subscriptions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('holds several subscriptions for the same event — one per Zap hook URL', async () => {
    const first = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    const second = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/b');

    expect(first.id).not.toBe(second.id);
    expect(await countRows()).toBe(2);
  });

  it('dedupes an identical re-subscribe onto the existing row and returns the same id', async () => {
    const first = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    const again = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');

    expect(again.id).toBe(first.id);
    expect(await countRows()).toBe(1);
  });

  it('unsubscribeById removes exactly that subscription', async () => {
    const first = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    const second = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/b');

    await service.unsubscribeById(tenantId, first.id);

    const rows = await db.selectFrom('zapier_subscriptions').select('id').where('tenant_id', '=', tenantId).execute();
    expect(rows.map((r: { id: string }) => String(r.id))).toEqual([second.id]);
  });

  it('unsubscribeById is tenant-scoped — another tenant cannot delete the subscription', async () => {
    const otherTenant = rand();
    await db.insertInto('tenants').values({ id: otherTenant, name: 'Other tenant' }).execute();
    try {
      const sub = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');

      await service.unsubscribeById(otherTenant, sub.id);

      expect(await countRows()).toBe(1);
    } finally {
      await db.deleteFrom('zapier_subscriptions').where('tenant_id', '=', otherTenant).execute();
      await db.deleteFrom('tenants').where('id', '=', otherTenant).execute();
    }
  });

  it('unsubscribe(event) removes every subscription for that event and no other', async () => {
    await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/b');
    await service.subscribe(tenantId, 'person_deleted', 'https://hooks.zapier.com/c');

    await service.unsubscribe(tenantId, 'person_created');

    const rows = await db
      .selectFrom('zapier_subscriptions')
      .select('event_type')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(rows.map((r: { event_type: string }) => r.event_type)).toEqual(['person_deleted']);
  });

  it('refuses a non-https hook URL and a private-address target (SSRF guard)', async () => {
    await expect(service.subscribe(tenantId, 'person_created', 'http://example.com/hook')).rejects.toBeInstanceOf(
      BadRequestError,
    );
    await expect(
      service.subscribe(tenantId, 'person_created', 'https://169.254.169.254/latest'),
    ).rejects.toBeInstanceOf(BadRequestError);
    expect(await countRows()).toBe(0);
  });

  it('refuses a new webhook past the limit, but accepts one that already exists', async () => {
    const url = (n: number) => `https://hooks.zapier.com/${n}`;
    await db
      .insertInto('zapier_subscriptions')
      .values(
        Array.from({ length: MAX_SUBSCRIPTIONS_PER_TENANT }, (_, n) => ({
          tenant_id: tenantId,
          event_type: 'person_created',
          webhook_url: url(n),
        })),
      )
      .execute();
    await expect(service.subscribe(tenantId, 'person_updated', url(0))).rejects.toBeInstanceOf(ConflictError);
    await expect(service.subscribe(tenantId, 'person_created', url(0))).resolves.toMatchObject({
      id: expect.any(String),
    });
  });

  it('queues one delivery job per webhook of the event', async () => {
    const first = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    const second = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/b');
    await service.subscribe(tenantId, 'person_deleted', 'https://hooks.zapier.com/c');

    await queueZapierTrigger(db, tenantId, 'person_created', { id: '1' });

    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    expect(jobs.map((j: { payload: { subscription_id: string } }) => j.payload.subscription_id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });

  it('splits a job that names no webhook into one job per webhook', async () => {
    const { id } = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');

    await service.fireTrigger(tenantId, 'person_created', { id: '1' });

    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    expect(jobs.map((j: { payload: unknown }) => j.payload)).toEqual([
      expect.objectContaining({ subscription_id: id, data: { id: '1' } }),
    ]);
  });

  it('checks where the host name leads before each delivery, and sends nothing when the check refuses it', async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', send);
    const url = 'https://hooks.zapier.com/a';
    const { id } = await service.subscribe(tenantId, 'person_created', url);
    guard.resolve.mockRejectedValueOnce(new BadRequestError('refused'));
    await expect(service.fireTrigger(tenantId, 'person_created', {}, id)).rejects.toBeInstanceOf(OutsideServiceError);
    expect(send).not.toHaveBeenCalled();

    await service.fireTrigger(tenantId, 'person_created', { id: '1' }, id);
    expect(guard.resolve).toHaveBeenLastCalledWith(url);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: '1' }), redirect: 'manual' }),
    );
  });

  it.each([500, 429, 404])('asks for a retry when the webhook answers %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    const { id } = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    await expect(service.fireTrigger(tenantId, 'person_created', {}, id)).rejects.toBeInstanceOf(OutsideServiceError);
    expect(await countRows()).toBe(1);
  });

  it('removes the subscription when the webhook answers 410', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 410 })));
    const { id } = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    await service.fireTrigger(tenantId, 'person_created', {}, id);
    expect(await countRows()).toBe(0);
  });

  it('keeps a webhook after a few recent failures', async () => {
    const { id } = await service.subscribe(tenantId, 'person_created', 'https://hooks.zapier.com/a');
    await db
      .insertInto('background_jobs')
      .values(
        Array.from({ length: 6 }, () => ({
          tenant_id: tenantId,
          queue: 'default',
          status: 'failed',
          payload: JSON.stringify({ type: 'zapier_trigger', tenant_id: tenantId, subscription_id: id }),
          run_at: new Date(),
        })),
      )
      .execute();
    await service.removeIfDead(tenantId, id);
    expect(await countRows()).toBe(1);
  });
});
