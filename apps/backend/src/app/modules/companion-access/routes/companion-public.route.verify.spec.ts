import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import { generateToken, hashToken } from '../../../lib/token-hash';
import companionPublicRoute from './companion-public.route';

/**
 * The two public addresses that decide who becomes a volunteer: confirming the code sent to a phone
 * or email, and an organizer approving people from the link on their own phone.
 */

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

interface Workspace {
  tenantId: string;
  link: string;
  personId: string;
}

describe('confirming a code, and approving from the organizer page', () => {
  let app: FastifyInstance;
  let tenantIds: string[];

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(companionPublicRoute);
    await app.ready();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    tenantIds = [];
  });
  afterEach(async () => {
    for (const tenantId of tenantIds) {
      await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
      for (const table of [
        'background_jobs',
        'notifications',
        'companion_sessions',
        'companion_approval_tokens',
        'companion_organizer_tokens',
        'companion_volunteers',
        'campaign_join_codes',
        'turf_assignments',
        'turfs',
        'user_activity',
        'persons',
        'households',
        'campaigns',
        'authusers',
      ] as const)
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    }
  });

  /** A workspace with an admin, and a person holding a turf link. */
  async function workspace(): Promise<Workspace & { userId: string; householdId: string }> {
    const [tenantId, userId, campaignId, householdId, turfId, personId] = [
      rand(),
      rand(),
      rand(),
      rand(),
      rand(),
      rand(),
    ];
    const link = generateToken();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Volunteers', subscription_plan: 'grassroots', campaign_addon_status: 'active' })
      .execute();
    tenantIds.push(tenantId);
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `admin-${userId}@example.com`,
        password: 'x',
        first_name: 'Avery',
        last_name: 'Admin',
        role: 'admin',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, id: campaignId, admin_id: userId, name: 'C' })
      .execute();
    await db
      .insertInto('households')
      .values({ ...by, id: householdId, campaign_id: campaignId })
      .execute();
    await db
      .insertInto('persons')
      .values({ ...by, id: personId, household_id: householdId, first_name: 'Jordan', email: 'jordan@example.com' })
      .execute();
    await db
      .insertInto('turfs')
      .values({ ...by, id: turfId, campaign_id: campaignId, name: 'Elm', status: 'active' })
      .execute();
    await db
      .insertInto('turf_assignments')
      .values({
        ...by,
        turf_id: turfId,
        token_hash: hashToken(link),
        status: 'active',
        volunteer_person_id: personId,
      })
      .execute();
    return { tenantId, link, personId, userId, householdId };
  }

  const post = async (url: string, payload: object, remoteAddress = '127.0.0.1') => {
    const res = await app.inject({ method: 'POST', url, payload, remoteAddress });
    return { status: res.statusCode, body: res.json() };
  };
  const volunteers = (tenantId: string) =>
    db.selectFrom('companion_volunteers').selectAll().where('tenant_id', '=', tenantId).orderBy('id').execute();
  const sessions = (tenantId: string) =>
    db.selectFrom('companion_sessions').selectAll().where('tenant_id', '=', tenantId).execute();
  /** The code as the email job would send it. */
  const sentCode = async (w: Workspace): Promise<string> => {
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', w.tenantId).execute();
    const code = /\b(\d{6})\b/.exec(jobs.map((job) => JSON.stringify(job.payload)).join(' '))?.[1];
    if (!code) throw new Error('no code was queued to be sent');
    return code;
  };

  describe('POST /verify/confirm', () => {
    const start = (w: Workspace) => post('/verify/start', { kind: 'turf', token: w.link, channel: 'email' });
    const confirm = (w: Workspace, code: string) => post('/verify/confirm', { kind: 'turf', token: w.link, code });
    it('gives the device a session that still waits for approval, and stores only its hash', async () => {
      const w = await workspace();
      const started = await start(w);
      expect(started.status).toBe(200);
      const code = await sentCode(w);
      expect(JSON.stringify(started.body)).not.toContain(code);

      const { status, body } = await confirm(w, code);
      expect([status, body.status]).toEqual([200, 'pending_approval']);
      const rows = await sessions(w.tenantId);
      expect(rows.map((row) => row.token_hash)).toEqual([hashToken(body.sessionToken)]);
      expect(JSON.stringify(rows)).not.toContain(body.sessionToken);

      // The code works once.
      expect((await confirm(w, code)).status).toBe(400);
      expect(await sessions(w.tenantId)).toHaveLength(1);
    });

    it('gives no session for a wrong code, or for a code sent for another link', async () => {
      const [w, other] = [await workspace(), await workspace()];
      await start(w);
      await start(other);
      const code = await sentCode(w);
      const wrong = code === '000000' ? '000001' : '000000';
      expect((await confirm(w, wrong)).status).toBe(400);
      const otherCode = await sentCode(other);
      if (otherCode !== code) expect((await confirm(other, code)).status).toBe(400);
      expect([await sessions(w.tenantId), await sessions(other.tenantId)]).toEqual([[], []]);
    });

    it.each([
      { kind: 'turf', token: 'some-link-code' },
      { kind: 'turf', token: 'some-link-code', code: '12345' },
      { kind: 'turf', token: 'some-link-code', code: 'abcdef' },
      { kind: 'staff', token: 'some-link-code', code: '123456' },
    ])('refuses %j', async (payload) => {
      expect(await post('/verify/confirm', payload)).toEqual({
        status: 400,
        body: { error: 'Enter the 6-digit code.' },
      });
    });

    it('answers 404 for a link that does not exist', async () => {
      const res = await post('/verify/confirm', { kind: 'turf', token: generateToken(), code: '123456' });
      expect(res).toEqual({ status: 404, body: { error: 'This link is not active.' } });
    });
  });

  // Everyone at a launch on one venue's wifi shares an address, and a waiting phone keeps asking.
  describe('more requests from one address than it may send', () => {
    const PER_ADDRESS = 300;
    const MINUTE = 60_000;

    beforeEach(() => {
      // Only the clock: the database driver needs real timers.
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Asks for the state of a malformed link, which is answered without the database. */
    const ask = async (remoteAddress: string): Promise<number> =>
      (await app.inject({ method: 'GET', url: '/access?kind=turf&token=abc', remoteAddress })).statusCode;

    it('refuses only the excess when more phones wait than the limit fits', async () => {
      const phones = 110;
      const minutes = 5;
      // Each phone asks three times a minute.
      const requests = phones * 3 * minutes;
      const start = Date.now();
      let answered = 0;
      for (let i = 0; i < requests; i++) {
        vi.setSystemTime(start + Math.floor((i * MINUTE * minutes) / requests));
        if ((await ask('203.0.113.10')) === 200) answered++;
      }
      expect(answered).toBeGreaterThanOrEqual(PER_ADDRESS * (minutes - 1));
      expect(answered).toBeLessThanOrEqual(PER_ADDRESS * minutes);
    });

    it('answers an address no more often than the limit, however often it asks', async () => {
      const address = '203.0.113.11';
      const answers: number[] = [];
      for (let i = 0; i < PER_ADDRESS * 2; i++) answers.push(await ask(address));
      expect(answers.filter((status) => status === 200)).toHaveLength(PER_ADDRESS);
      vi.setSystemTime(Date.now() + MINUTE);
      expect(await ask(address)).toBe(200);
    });

    it('stops guessing at a code after five tries, also when each try comes from another address', async () => {
      const w = await workspace();
      const link = { kind: 'turf', token: w.link };
      expect((await post('/verify/start', { ...link, channel: 'email' })).status).toBe(200);
      const code = await sentCode(w);
      const wrong = code === '000000' ? '000001' : '000000';
      for (let i = 0; i < 5; i++) {
        const tried = await post('/verify/confirm', { ...link, code: wrong }, `203.0.113.${20 + i}`);
        expect(tried).toEqual({ status: 400, body: { error: 'That code didn’t match. Check it and try again.' } });
      }
      const right = await post('/verify/confirm', { ...link, code }, '203.0.113.30');
      expect(right).toEqual({ status: 400, body: { error: 'Too many attempts. Request a new code.' } });
      expect(await sessions(w.tenantId)).toEqual([]);
    });
  });

  describe('POST /organizer/:token/decide', () => {
    /** An organizer link for one join code, and a person who joined with that code and waits. */
    async function waiting() {
      const w = await workspace();
      const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
      const joinCode = async (): Promise<string> =>
        String(
          (
            await db
              .insertInto('campaign_join_codes')
              .values({ ...by, code: `JC${rand()}`, status: 'active' })
              .returning('id')
              .executeTakeFirstOrThrow()
          ).id,
        );
      const joined = async (join_code_id: string): Promise<string> => {
        const personId = rand();
        await db
          .insertInto('persons')
          .values({
            ...by,
            id: personId,
            household_id: w.householdId,
            first_name: 'Priya',
            email: `priya-${personId}@example.com`,
          })
          .execute();
        const row = await db
          .insertInto('companion_volunteers')
          .values({ ...by, person_id: personId, status: 'verified', verified_at: new Date(), join_code_id })
          .returning('id')
          .executeTakeFirstOrThrow();
        return String(row.id);
      };
      const codeId = await joinCode();
      const token = generateToken();
      await db
        .insertInto('companion_organizer_tokens')
        .values({
          tenant_id: w.tenantId,
          join_code_id: codeId,
          admin_user_id: w.userId,
          token_hash: hashToken(token),
          expires_at: new Date(Date.now() + 3_600_000),
        })
        .execute();
      return { ...w, token, listed: await joined(codeId), otherCode: await joined(await joinCode()) };
    }
    const decide = (token: string, volunteer_id: string, decision: string) =>
      post(`/organizer/${token}/decide`, { volunteer_id, decision });
    const statuses = async (tenantId: string): Promise<Record<string, string>> =>
      Object.fromEntries((await volunteers(tenantId)).map((v) => [String(v.id), v.status]));

    it.each([
      ['approve', 'approved'],
      ['decline', 'revoked'],
    ])('%s changes the person who joined with that code', async (decision, status) => {
      const w = await waiting();
      const { status: http, body } = await decide(w.token, w.listed, decision);
      expect([http, body.state, body.pending]).toEqual([200, 'live', []]);
      expect(await statuses(w.tenantId)).toEqual({ [w.listed]: status, [w.otherCode]: 'verified' });
    });

    it('refuses someone who joined with another code, or in another workspace', async () => {
      const [w, other] = [await waiting(), await waiting()];
      for (const id of [w.otherCode, other.listed, '999999999999'])
        expect(await decide(w.token, id, 'approve')).toEqual({
          status: 404,
          body: { error: 'That volunteer is not on this list.' },
        });
      expect(await statuses(w.tenantId)).toEqual({ [w.listed]: 'verified', [w.otherCode]: 'verified' });
      expect(await statuses(other.tenantId)).toEqual({ [other.listed]: 'verified', [other.otherCode]: 'verified' });
    });

    it.each(['unknown', 'revoked', 'expired'])('a link that is %s approves nobody', async (kind) => {
      const w = await waiting();
      const change = kind === 'revoked' ? { revoked_at: new Date() } : { expires_at: new Date(Date.now() - 1000) };
      if (kind !== 'unknown')
        await db.updateTable('companion_organizer_tokens').set(change).where('tenant_id', '=', w.tenantId).execute();
      const token = kind === 'unknown' ? generateToken() : w.token;
      expect(await decide(token, w.listed, 'approve')).toEqual({ status: 200, body: { state: 'dead' } });
      expect((await statuses(w.tenantId))[w.listed]).toBe('verified');
    });

    it('refuses a decision that is not approve or decline', async () => {
      const w = await waiting();
      expect(await decide(w.token, w.listed, 'delete')).toEqual({ status: 400, body: { error: 'Invalid request.' } });
      expect((await statuses(w.tenantId))[w.listed]).toBe('verified');
    });
  });
});
