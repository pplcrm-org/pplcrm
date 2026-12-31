import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';

import { env } from '../../../env';
import { TooManyRequestsError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { SmsService } from '../../lib/sms/sms.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { CompanionAccessController } from './controller';
import { JOIN_DESTINATION_LIMIT_MESSAGE, joinDestinationKey } from './join-destination-limit';

/**
 * PUB-2: a public join code let an anonymous caller send verification codes to any phone number
 * or email address, without a limit per destination and, by default, without a maximum-use count.
 *
 * Every send is mocked at `enqueueSms` / `enqueueMail`, so nothing reaches Twilio or the mail
 * provider; the assertions are on how many messages were queued. `Date` is fixed at midday UTC so
 * the hour and day windows cannot roll over mid-test.
 */

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

// Mirrors of the private constants in join-destination-limit.ts and controller.ts.
const PER_HOUR = 5;
const PER_DAY = 10;
const DEFAULT_MAX_USES = 200; // JOIN_LINK_START_LIMIT
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface Fixture {
  tenantId: string;
  adminId: string;
  campaignId: string;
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
      name: 'Join destination spec',
      subscription_plan: 'grassroots',
      campaign_addon_status: 'active',
    })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: adminId,
      tenant_id: tenantId,
      email: `jd-${adminId}@example.com`,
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

  return { tenantId, adminId, campaignId };
}

async function cleanFixture(f: Fixture): Promise<void> {
  const t = f.tenantId;
  await db.deleteFrom('rate_limits').where('key', 'like', `%${t}%`).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', t).execute();
  await db.deleteFrom('notifications').where('tenant_id', '=', t).execute();
  await db.deleteFrom('companion_sessions').where('tenant_id', '=', t).execute();
  await db.deleteFrom('companion_approval_tokens').where('tenant_id', '=', t).execute();
  await db.deleteFrom('profiles').where('tenant_id', '=', t).execute();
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

describe('join codes: per-destination limit and default maximum uses (PUB-2)', () => {
  let controller: CompanionAccessController;
  let a: Fixture;
  let b: Fixture;
  let midday: number;
  let ipCounter = 0;
  const used = new Set<string>();
  let enqueueSms: ReturnType<typeof vi.spyOn>;
  let enqueueMail: ReturnType<typeof vi.spyOn>;

  // The per-IP burst limit is a different guard; give every call its own address.
  const nextIp = (): string => {
    ipCounter += 1;
    return `192.0.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  };
  const track = (destination: string): string => {
    used.add(joinDestinationKey(destination));
    return destination;
  };
  const newPhone = (): string => track(`+1613${rand().slice(0, 7)}`);
  const newEmail = (): string => track(`dest-${rand()}@example.com`);
  const authOf = (f: Fixture): IAuthKeyPayload => ({
    tenant_id: f.tenantId,
    user_id: f.adminId,
    name: 'Avery Admin',
    session_id: 'sess',
    role: 'admin',
  });
  const newCode = async (f: Fixture): Promise<string> => (await controller.createJoinCode(authOf(f), {})).code;
  const join = (code: string, contact: { mobile?: string; email?: string }, first_name = 'Vol') =>
    controller.joinStart({ code, first_name, ...contact }, nextIp());
  const failure = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e,
    );
  const lastCode = (): string =>
    String((enqueueSms.mock.calls.at(-1)?.[0] as { body?: string } | undefined)?.body).match(/\b\d{6}\b/)?.[0] ?? '';

  beforeEach(async () => {
    a = await seedFixture();
    b = await seedFixture();
    controller = new CompanionAccessController();
    const today = new Date();
    midday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 12);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(midday);
    enqueueSms = vi
      .spyOn(SmsService.prototype, 'enqueueSms')
      .mockImplementation(() => Promise.resolve({ status: 'queued' as const }));
    enqueueMail = vi
      .spyOn(TransactionalEmailService.prototype, 'enqueueMail')
      .mockImplementation((): Promise<void> => Promise.resolve());
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('network call attempted in a spec');
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const key of used) await db.deleteFrom('rate_limits').where('key', 'like', `${key}%`).execute();
    used.clear();
    await cleanFixture(a);
    await cleanFixture(b);
  });

  it('refuses the sixth text to one number in an hour, across workspaces, codes, addresses and spellings', async () => {
    const codes = [await newCode(a), await newCode(a), await newCode(b)];
    const local = `613${rand().slice(0, 7)}`;
    track(`+1${local}`);
    const spellings = [`+1${local}`, local, `(613) ${local.slice(3, 6)}-${local.slice(6)}`];
    for (let i = 0; i < PER_HOUR; i++) {
      await join(String(codes[i % codes.length]), { mobile: String(spellings[i % spellings.length]) });
    }
    expect(enqueueSms).toHaveBeenCalledTimes(PER_HOUR);

    const unusedCode = await newCode(b);
    const err = await failure(join(unusedCode, { mobile: local }));
    expect(err).toBeInstanceOf(TooManyRequestsError);
    expect((err as Error).message).toBe(JOIN_DESTINATION_LIMIT_MESSAGE);
    expect(enqueueSms).toHaveBeenCalledTimes(PER_HOUR);

    // The refusal used none of the poster's slots and created nobody.
    const row = await db.selectFrom('campaign_join_codes').select('use_count').where('code', '=', unusedCode).execute();
    expect(Number(row[0].use_count)).toBe(0);

    // Another number is unaffected, and so is this one an hour later.
    await join(unusedCode, { mobile: newPhone() });
    vi.setSystemTime(midday + HOUR_MS);
    await join(unusedCode, { mobile: local });
    expect(enqueueSms).toHaveBeenCalledTimes(PER_HOUR + 2);
  });

  it('limits one email inbox the same way, ignoring letter case and "+" suffixes', async () => {
    const code = await newCode(a);
    const local = `dest-${rand()}`;
    track(`${local}@example.com`);
    const variants = [`${local}@example.com`, `${local.toUpperCase()}@example.com`, `${local}+1@example.com`];
    for (let i = 0; i < PER_HOUR; i++) await join(code, { email: String(variants[i % variants.length]) });
    expect(await failure(join(code, { email: `${local}+new@example.com` }))).toBeInstanceOf(TooManyRequestsError);
    expect(enqueueMail).toHaveBeenCalledTimes(PER_HOUR);
  });

  it('stops at ten a day even when each hour stays under its limit', async () => {
    const code = await newCode(a);
    const mobile = newPhone();
    for (let i = 0; i < PER_DAY; i++) {
      vi.setSystemTime(midday + Math.floor(i / PER_HOUR) * HOUR_MS);
      await join(code, { mobile });
    }
    vi.setSystemTime(midday + 2 * HOUR_MS);
    expect(await failure(join(code, { mobile }))).toBeInstanceOf(TooManyRequestsError);
    expect(enqueueSms).toHaveBeenCalledTimes(PER_DAY);
    vi.setSystemTime(midday + DAY_MS);
    await join(code, { mobile });
    expect(enqueueSms).toHaveBeenCalledTimes(PER_DAY + 1);
  });

  it('counts resends, and a volunteer who resends three times and then types the right code gets in', async () => {
    const code = await newCode(a);
    const mobile = newPhone();
    const { claim } = await join(code, { mobile });
    for (let i = 0; i < 3; i++) await controller.verifyStart('join', claim, 'sms');
    expect(enqueueSms).toHaveBeenCalledTimes(4);
    const right = lastCode();
    const wrong = right === '000000' ? '000001' : '000000';
    await expect(controller.verifyConfirm('join', claim, wrong, null)).rejects.toThrow(/didn’t match/);
    expect((await controller.verifyConfirm('join', claim, right, null)).status).toBe('pending_approval');

    const again = await join(code, { mobile }); // fifth send in the hour
    expect(await failure(controller.verifyStart('join', again.claim, 'sms'))).toBeInstanceOf(TooManyRequestsError);
    expect(enqueueSms).toHaveBeenCalledTimes(5);
  });

  it('gives the same refusal for a known person, a stranger and a revoked volunteer', async () => {
    const code = await newCode(a);
    const [known, stranger, revoked] = [newEmail(), newEmail(), newEmail()];
    await join(code, { email: known });
    await join(code, { email: revoked });
    const person = await db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', a.tenantId)
      .where('email', '=', revoked)
      .executeTakeFirstOrThrow();
    await db
      .updateTable('companion_volunteers')
      .set({ status: 'revoked' })
      .where('tenant_id', '=', a.tenantId)
      .where('person_id', '=', person.id)
      .execute();

    const refusals: string[] = [];
    for (const [email, tries] of [
      [known, PER_HOUR - 1],
      [stranger, PER_HOUR],
      [revoked, PER_HOUR - 1],
    ] as const) {
      // `stranger` is asked for in the other workspace, so workspace A never hears of them.
      const via = email === stranger ? await newCode(b) : code;
      for (let i = 0; i < tries; i++) await failure(join(via, { email }));
      const err = await failure(join(code, { email }));
      expect(err).toBeInstanceOf(TooManyRequestsError);
      refusals.push((err as Error).message);
    }
    expect(refusals).toEqual(Array(3).fill(JOIN_DESTINATION_LIMIT_MESSAGE));
  });

  it('never stores the number or address in a limiter key', async () => {
    const code = await newCode(a);
    const mobile = newPhone();
    const email = newEmail();
    await join(code, { mobile });
    await join(code, { email });
    const rows = await db.selectFrom('rate_limits').select('key').where('key', 'like', 'companionJoin:%').execute();
    const keys = rows.map((r: { key: string }) => r.key).join('\n');
    expect(keys).toContain(joinDestinationKey(mobile));
    expect(keys).toContain(joinDestinationKey(email));
    expect(keys).not.toContain(mobile.slice(1));
    expect(keys).not.toContain(email);
  });

  it('a new code gets the starting limit, and editing it leaves the limit alone', async () => {
    const auth = authOf(a);
    const created = await controller.createJoinCode(auth, {});
    expect(created.max_uses).toBe(DEFAULT_MAX_USES);
    expect((await controller.updateJoinCode(auth, created.id, { label: 'x' })).max_uses).toBe(DEFAULT_MAX_USES);
  });

  it('a full code turns strangers away but not a volunteer who already signed up through it', async () => {
    const auth = authOf(a);
    const created = await controller.createJoinCode(auth, {});
    const { claim } = await join(created.code, { mobile: newPhone() });
    const { sessionToken } = await controller.verifyConfirm('join', claim, lastCode(), null);
    await db.updateTable('campaign_join_codes').set({ verified_count: 200 }).where('id', '=', created.id).execute();

    await expect(join(created.code, { mobile: newPhone() })).rejects.toThrow('not accepting new volunteers');
    // The page still asks who is there, so this volunteer could sign in on another phone.
    expect(await controller.getAccess('join', created.code, null)).toMatchObject({
      state: 'need_identity',
      full: true,
    });
    expect((await controller.getAccess('join', created.code, sessionToken)).state).toBe('pending_approval');

    const volunteers = await controller.getAllVolunteers(a.tenantId);
    await controller.approveVolunteer(auth, String(volunteers[0]?.id));
    expect((await controller.getAccess('join', created.code, sessionToken)).state).toBe('ready');
    expect(await controller.attachJoinCode(created.code, sessionToken)).toEqual({ turf_id: null });

    await controller.revokeJoinCode(auth, created.id);
    expect((await controller.getAccess('join', created.code, sessionToken)).state).toBe('dead');
  });

  it.each([
    ['https://evil.example/x', 'A volunteer'],
    ['evil.com', 'evil. com'],
    ["J.R. O'Néill-Smith", "J.R. O'Néill-Smith"],
  ])('the approval text to the inviter carries %j as %j', async (typed, shown) => {
    await db
      .insertInto('profiles')
      .values({
        tenant_id: a.tenantId,
        auth_id: a.adminId,
        mobile: '(613) 555-0177',
        createdby_id: a.adminId,
        updatedby_id: a.adminId,
      })
      .execute();
    const { claim } = await join(await newCode(a), { mobile: newPhone() }, typed);
    await controller.verifyConfirm('join', claim, lastCode(), null);
    const body = String((enqueueSms.mock.calls.at(-1)?.[0] as { body?: string }).body);
    const start = `Join destination spec: ${shown} wants to help. Approve: ${env.companionUrl}/a/`;
    expect(body.slice(0, start.length)).toBe(start);
  });
});
