import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { SmsService } from '../../lib/sms/sms.service';
import { TooManyRequestsError } from '../../errors/app-errors';
import { CompanionAccessController } from './controller';

/**
 * Per-join-code daily ceiling on `joinStart` (JOIN_START_PER_CODE_PER_DAY = 400 in
 * companion-access/controller.ts): once a code has been used 400 times in a UTC day, the next
 * request is refused BEFORE any code is generated or any SMS is queued.
 *
 * The ceiling is the controller's private constant, mirrored below. Reaching it with 400 real
 * requests would take a transaction each, so the counter row the limiter keeps in `rate_limits`
 * is pre-set to just under the ceiling; one test also drives real requests from zero to show
 * the counter is incremented by the real code path.
 *
 * Sends go through `SmsService.enqueueSms` (the transactional outbox the Twilio worker drains) —
 * mocked here, together with `sendSms` and `fetch`, so nothing can reach Twilio. The assertions
 * are on the mock's call count, not only the response.
 *
 * `Date` is faked (and fixed at midday UTC) so the day window cannot roll over mid-test and so
 * "the next day" is a clock move, not a wait.
 */

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const CEILING = 400; // JOIN_START_PER_CODE_PER_DAY
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface Fixture {
  tenantId: string;
  adminId: string;
  campaignId: string;
  codeA: { id: string; code: string };
  codeB: { id: string; code: string };
}

async function seedFixture(): Promise<Fixture> {
  const tenantId = rand();
  const adminId = rand();
  const campaignId = rand();
  const householdId = rand();
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Join ceiling spec',
      subscription_plan: 'grassroots',
      campaign_addon_status: 'active',
    })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: adminId,
      tenant_id: tenantId,
      email: `jc-${adminId}@example.com`,
      password: 'x',
      first_name: 'Avery',
      last_name: 'Admin',
      role: 'admin',
      verified: true,
      createdby_id: adminId,
      updatedby_id: adminId,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: adminId,
      name: 'C',
      createdby_id: adminId,
      updatedby_id: adminId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: adminId,
      updatedby_id: adminId,
    })
    .execute();
  await db.updateTable('tenants').set({ placeholder_household_id: householdId }).where('id', '=', tenantId).execute();

  const makeCode = async (suffix: string): Promise<{ id: string; code: string }> => {
    const code = `JC${suffix}${rand()}`;
    const row = await db
      .insertInto('campaign_join_codes')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        code,
        status: 'active',
        createdby_id: adminId,
        updatedby_id: adminId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: String(row.id), code };
  };
  return { tenantId, adminId, campaignId, codeA: await makeCode('A'), codeB: await makeCode('B') };
}

async function cleanFixture(f: Fixture): Promise<void> {
  const t = f.tenantId;
  await db.deleteFrom('rate_limits').where('key', 'like', `%${t}%`).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', t).execute();
  await db.deleteFrom('companion_volunteers').where('tenant_id', '=', t).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', t).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', t).execute();
  await db.deleteFrom('campaign_join_codes').where('tenant_id', '=', t).execute();
  await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', t).execute();
  await db.deleteFrom('households').where('tenant_id', '=', t).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', t).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', t).execute();
  await db.deleteFrom('tenants').where('id', '=', t).execute();
}

describe('join-code daily send ceiling (joinStart)', () => {
  let controller: CompanionAccessController;
  let f: Fixture;
  let midday: number;
  let phoneCounter = 0;
  let ipCounter = 0;
  let enqueueSms: ReturnType<typeof vi.spyOn>;
  let sendSms: ReturnType<typeof vi.spyOn>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  const nextPhone = (): string => {
    phoneCounter += 1;
    return `+1613555${String(1000 + phoneCounter).padStart(4, '0')}`;
  };
  // The per-IP burst limit (5 / 15 min, in-memory) is a different guard; give every call its own IP.
  const nextIp = (): string => {
    ipCounter += 1;
    return `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  };

  const join = (code: string) => controller.joinStart({ code, first_name: 'Vol', mobile: nextPhone() }, nextIp());

  /** The bucket the limiter reads for `code` in the UTC day containing `atMs`. */
  const bucketKey = (code: { id: string }): string => `companionJoin:day:${f.tenantId}:${code.id}`;
  const bucketStart = (atMs: number): Date => new Date(Math.floor(atMs / DAY_MS) * DAY_MS);

  async function setBucket(code: { id: string }, count: number, atMs = midday): Promise<void> {
    await db
      .insertInto('rate_limits')
      .values({ key: bucketKey(code), window_start: bucketStart(atMs), count })
      .execute();
  }
  async function bucketCount(code: { id: string }, atMs = midday): Promise<number> {
    const row = await db
      .selectFrom('rate_limits')
      .select('count')
      .where('key', '=', bucketKey(code))
      .where('window_start', '=', bucketStart(atMs))
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  beforeEach(async () => {
    f = await seedFixture();
    controller = new CompanionAccessController();
    const today = new Date();
    midday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 12);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(midday);
    enqueueSms = vi
      .spyOn(SmsService.prototype, 'enqueueSms')
      .mockImplementation(() => Promise.resolve({ status: 'queued' as const }));
    sendSms = vi.spyOn(SmsService.prototype, 'sendSms').mockImplementation((): Promise<void> => Promise.resolve());
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('network call attempted in a spec');
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await cleanFixture(f);
  });

  it('real requests from zero advance the counter and each queues one text', async () => {
    await join(f.codeA.code);
    await join(f.codeA.code);
    await join(f.codeA.code);
    expect(await bucketCount(f.codeA)).toBe(3);
    expect(enqueueSms).toHaveBeenCalledTimes(3);
  });

  it('sends up to the ceiling queue a text each; the next request is refused and queues none', async () => {
    await setBucket(f.codeA, CEILING - 2);

    await join(f.codeA.code); // 399th use of the day
    await join(f.codeA.code); // 400th: still at the ceiling, accepted
    expect(enqueueSms).toHaveBeenCalledTimes(2);

    const err = await join(f.codeA.code).catch((e: unknown) => e); // 401st
    expect(err).toBeInstanceOf(TooManyRequestsError);
    expect((err as Error).message).toBe(
      'That code is not accepting new volunteers. Ask your organizer for a new link.',
    );
    expect(enqueueSms).toHaveBeenCalledTimes(2); // provider not called again

    // and it stays refused
    await expect(join(f.codeA.code)).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(enqueueSms).toHaveBeenCalledTimes(2);

    // no person was created for the refused requests
    const people = await db.selectFrom('persons').select('id').where('tenant_id', '=', f.tenantId).execute();
    expect(people).toHaveLength(2);

    // the provider itself was never reached
    expect(sendSms).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a different join code is unaffected when another code is at its ceiling', async () => {
    await setBucket(f.codeA, CEILING);
    await expect(join(f.codeA.code)).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(enqueueSms).toHaveBeenCalledTimes(0);

    await join(f.codeB.code);
    expect(enqueueSms).toHaveBeenCalledTimes(1);
    expect(await bucketCount(f.codeB)).toBe(1);
  });

  it('the count resets the next UTC day: a code at its ceiling is accepted again', async () => {
    await setBucket(f.codeA, CEILING);
    await expect(join(f.codeA.code)).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(enqueueSms).toHaveBeenCalledTimes(0);

    // Same day, a few hours later: still refused.
    vi.setSystemTime(midday + 6 * HOUR_MS - 1);
    await expect(join(f.codeA.code)).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(enqueueSms).toHaveBeenCalledTimes(0);

    // Next UTC day.
    vi.setSystemTime(bucketStart(midday).getTime() + DAY_MS + HOUR_MS);
    await join(f.codeA.code);
    expect(enqueueSms).toHaveBeenCalledTimes(1);
    expect(await bucketCount(f.codeA, midday + DAY_MS)).toBe(1);
  });
});
