import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Transaction, sql } from 'kysely';

import type { IAuthKeyPayload } from '@common';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ConflictError, NotFoundError, UnauthorizedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CampaignsController } from '../campaigns/controller';
import { createTokens as createPasskeyTokens } from './auth-tokens';
import { AuthController } from './controller';
import { AuthUsersRepo } from './repositories/authusers.repo';
import { SessionsRepo } from './repositories/sessions.repo';
import { AuthSessionService } from './services/session.service';
import { AuthUserAdminService } from './services/user-admin.service';

/**
 * Two account actions at the same moment (REVIEW12 D4:2, D4:5, D4:9, D2:13 and D4:11). Each case has
 * a control that runs the two actions one after the other.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 1_000_000_000) + 10_000_000);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const DAY_MS = 86_400_000;
const OTP_LIFETIME_MS = 600_000;
/** How long one caller waits for the other. A row lock keeps the other away, so then the wait ends here. */
const MEETING_WAIT_MS = 700;
const LOCK_POLL_MS = 25;
const LOCK_POLLS = 120;

/** Both callers must have finished `name` before either goes on. */
function meetAfter(proto: any, name: string): void {
  const original = proto[name];
  let arrived = 0;
  let open: () => void = () => undefined;
  const both = new Promise<void>((resolve) => (open = resolve));
  const meet = async (result: Promise<unknown>): Promise<unknown> => {
    const out = await result;
    arrived += 1;
    if (arrived === 2) open();
    await Promise.race([both, sleep(MEETING_WAIT_MS)]);
    return out;
  };
  vi.spyOn(proto, name).mockImplementation(function (this: unknown, ...args: unknown[]): any {
    return meet(original.apply(this, args));
  });
}

/**
 * Resolves once `count` connections wait, directly or behind one another, for the transaction `holder`.
 * Spec files share the database, so a lock that another file waits for must not count.
 */
async function waitForBlockedConnections(count: number, holder: Transaction<Models>): Promise<void> {
  const own = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(holder);
  const holderPid = own.rows[0]?.pid ?? 0;
  for (let i = 0; i < LOCK_POLLS; i += 1) {
    const { rows } = await sql<{ blocked: number }>`
      WITH RECURSIVE waiting(pid) AS (
        SELECT ${holderPid}::int
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN waiting ON waiting.pid = ANY (pg_blocking_pids(a.pid))
      )
      SELECT count(*)::int - 1 AS blocked FROM waiting`.execute(db);
    if ((rows[0]?.blocked ?? 0) >= count) return;
    await sleep(LOCK_POLL_MS);
  }
  throw new Error(`Fewer than ${count} connections waited for a lock`);
}

describe('account actions at the same moment', () => {
  let tenantId: string;
  let a: string;
  let b: string;
  let campaignId: string;

  const authOf = (userId: string, role = 'owner'): IAuthKeyPayload =>
    ({ tenant_id: tenantId, user_id: userId, role, name: 'T U', session_id: `s-${userId}` }) as IAuthKeyPayload;
  const user = (id: string): Promise<any> =>
    db.selectFrom('authusers').selectAll().where('id', '=', id).executeTakeFirst();

  async function addOwner(id: string): Promise<void> {
    const by = { tenant_id: tenantId, createdby_id: a, updatedby_id: a };
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id,
        email: `race-${id}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        role: 'owner',
      })
      .execute();
    await db
      .insertInto('profiles')
      .values({ ...by, id, auth_id: id })
      .execute();
  }

  beforeEach(async () => {
    [tenantId, a, b, campaignId] = [rand(), rand(), rand(), rand()];
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Races', subscription_plan: 'movement', approval_status: 'approved' })
      .execute();
    await addOwner(a);
    await addOwner(b);
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: a,
        name: 'Office',
        kind: 'office',
        status: 'active',
        createdby_id: a,
        updatedby_id: a,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['background_jobs', 'user_activity', 'sessions', 'passkeys', 'profiles', 'campaigns']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  // REVIEW12 D4:2
  describe('renewing a session', () => {
    const activeSessions = async (): Promise<number> =>
      (await db.selectFrom('sessions').select('id').where('user_id', '=', b).where('status', '=', 'active').execute())
        .length;

    beforeEach(async () => {
      await db
        .insertInto('sessions')
        .values({
          user_id: b,
          tenant_id: tenantId,
          ip_address: '',
          user_agent: '',
          status: 'active',
          session_id: hashToken(`sid-${b}`),
          refresh_token: hashToken(`ref-${b}`),
          expires_at: new Date(Date.now() + DAY_MS),
          last_used_at: new Date(),
        })
        .execute();
    });

    /** Renews b's session and runs `between` after the old session is read and before the new one is written. */
    async function renewWhile(between: () => Promise<unknown>): Promise<unknown> {
      const original = AuthSessionService.prototype.createTokens;
      let reached: () => void = () => undefined;
      let release: () => void = () => undefined;
      const atWrite = new Promise<void>((resolve) => (reached = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      vi.spyOn(AuthSessionService.prototype, 'createTokens').mockImplementation(async function (
        this: AuthSessionService,
        ...args
      ) {
        reached();
        await released;
        return original.apply(this, args);
      });
      const renewal = new AuthController().renewAuthToken(`ref-${b}`).then(
        () => 'renewed',
        (err: unknown) => err,
      );
      await atWrite;
      await between();
      release();
      return renewal;
    }

    it('control: a renewal with nothing in between replaces the session', async () => {
      expect(await renewWhile(() => Promise.resolve())).toBe('renewed');
      expect(await activeSessions()).toBe(1);
    });

    it('control: two renewals with the same cookie at once both succeed', async () => {
      const controller = new AuthController();
      await Promise.all([controller.renewAuthToken(`ref-${b}`), controller.renewAuthToken(`ref-${b}`)]);
      expect(await activeSessions()).toBe(2);
    });

    it('fails as signed out when the user is deactivated meanwhile, and leaves no session', async () => {
      const outcome = await renewWhile(() => new AuthController().adminDeactivateUser(authOf(a), b));
      expect(await activeSessions()).toBe(0);
      expect(outcome).toBeInstanceOf(UnauthorizedError);
    });

    it('fails as signed out when the user is deleted meanwhile, and leaves no session', async () => {
      const outcome = await renewWhile(() => new AuthController().deleteUser(authOf(a), b));
      expect(await activeSessions()).toBe(0);
      expect(outcome).toBeInstanceOf(UnauthorizedError);
    });

    it('fails as signed out when the sessions of the user were ended meanwhile, as a password reset does', async () => {
      const outcome = await renewWhile(() => db.deleteFrom('sessions').where('user_id', '=', b).execute());
      expect(await activeSessions()).toBe(0);
      expect(outcome).toBeInstanceOf(UnauthorizedError);
    });

    /** Lets a renewal lock the user's row, then starts `ending`, and completes the renewal once `ending` waits. */
    async function endDuringRenewal(ending: () => Promise<unknown>): Promise<unknown> {
      let outcome: Promise<unknown> = Promise.resolve();
      const original = SessionsRepo.prototype.existsById;
      vi.spyOn(SessionsRepo.prototype, 'existsById').mockImplementation(async function (this: SessionsRepo, ...args) {
        const found = await original.apply(this, args);
        outcome = ending().then(
          () => 'ended',
          (err: unknown) => err,
        );
        // Without the lock it does not wait, and has ended the old session by now.
        const renewal = args[2];
        if (!renewal) throw new Error('A renewal checks its session inside its transaction');
        await waitForBlockedConnections(1, renewal).catch(() => undefined);
        return found;
      });
      await new AuthController().renewAuthToken(`ref-${b}`);
      return outcome;
    }

    it('signing out all other devices also ends the session that a renewal is writing', async () => {
      expect(await endDuringRenewal(() => new AuthController().revokeOtherSessions(authOf(b)))).toBe('ended');
      expect(await activeSessions()).toBe(0);
    });

    it('signing out one device does not report success when a renewal has just replaced its session', async () => {
      const { id } = await db.selectFrom('sessions').select('id').where('user_id', '=', b).executeTakeFirst();
      const outcome = await endDuringRenewal(() => new AuthController().revokeSession(authOf(b), String(id)));
      expect(outcome).toBeInstanceOf(NotFoundError);
      const [listed, ...others] = await new AuthController().listSessions(authOf(b));
      expect(others).toEqual([]);
      await new AuthController().revokeSession(authOf(b), String(listed?.id));
      expect(await activeSessions()).toBe(0);
    });

    it('scheduling the deletion of the account during a renewal does not end in a deadlock', async () => {
      const renewal = await db.startTransaction().execute();
      try {
        expect(await new AuthUsersRepo().lockForNewSession({ user_id: b, tenant_id: tenantId }, renewal)).toBe(true);
        const scheduling = new AuthController().scheduleAccountDeletion(authOf(b));
        await waitForBlockedConnections(1, renewal);
        await renewal
          .insertInto('sessions')
          .values({
            user_id: b,
            tenant_id: tenantId,
            ip_address: '',
            user_agent: '',
            status: 'active',
            session_id: hashToken(`new-${b}`),
            refresh_token: hashToken(`new-ref-${b}`),
          })
          .execute();
        await renewal.commit().execute();
        await expect(scheduling).resolves.toMatchObject({ success: true });
      } finally {
        if (!renewal.isCommitted) await renewal.rollback().execute();
      }
    });

    it('a passkey sign-in cannot open a session for a user who was deactivated after the check', async () => {
      await new AuthController().adminDeactivateUser(authOf(a), b);
      await expect(createPasskeyTokens({ user_id: b, tenant_id: tenantId, name: 'T' })).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
      expect(await activeSessions()).toBe(0);
    });
  });

  // REVIEW12 D4:9, D2:13
  describe('saving parts of the user preferences', () => {
    const preferences = async (): Promise<any> =>
      (await db.selectFrom('profiles').select('preferences').where('auth_id', '=', a).executeTakeFirst()).preferences;

    /** Starts both saves while the profile row is locked, so that both begin before either is written. */
    async function saveTogether(...saves: (() => Promise<unknown>)[]): Promise<void> {
      const holder = await db.startTransaction().execute();
      let running: Promise<unknown>[];
      try {
        await holder.selectFrom('profiles').select('id').where('auth_id', '=', a).forUpdate().execute();
        running = saves.map((save) => save());
        await waitForBlockedConnections(saves.length, holder);
      } finally {
        await holder.commit().execute();
      }
      await Promise.all(running);
    }

    it('control: a tour step and a campaign switch one after the other are both kept', async () => {
      await new AuthController().setTourState(authOf(a), { lastStep: 2 });
      await new CampaignsController().setActiveCampaign(campaignId, authOf(a));
      expect(await preferences()).toMatchObject({ active_campaign_id: campaignId, tour: { lastStep: 2 } });
    });

    it('a tour step and a campaign switch at once are both kept', async () => {
      await saveTogether(
        () => new CampaignsController().setActiveCampaign(campaignId, authOf(a)),
        () => new AuthController().setTourState(authOf(a), { lastStep: 2 }),
      );
      expect(await preferences()).toMatchObject({ active_campaign_id: campaignId, tour: { lastStep: 2 } });
    });

    it('a campaign switch and a notification choice at once are both kept', async () => {
      const current = (await new AuthController().getUserById(authOf(a), a)).notification_preferences;
      await saveTogether(
        () => new CampaignsController().setActiveCampaign(campaignId, authOf(a)),
        () =>
          new AuthController().updateUser(authOf(a), a, {
            notification_preferences: { ...current, export_ready: false },
          }),
      );
      expect(await preferences()).toMatchObject({
        active_campaign_id: campaignId,
        notifications: { export_ready: false, task_due: true },
      });
    });

    it('saving a name does not write the preferences back', async () => {
      await new CampaignsController().setActiveCampaign(campaignId, authOf(a));
      await new AuthController().updateUser(authOf(a), a, { last_name: 'Renamed' });
      expect(await preferences()).toEqual({ active_campaign_id: campaignId });
    });
  });

  // REVIEW12 D4:5
  describe('two owners who act on each other', () => {
    const liveOwners = async (): Promise<number> =>
      (
        await db
          .selectFrom('authusers')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('role', '=', 'owner')
          .where('deactivated_at', 'is', null)
          .where('deletion_scheduled_at', 'is', null)
          .execute()
      ).length;

    const actions = {
      demoting: (c: AuthController, by: string, target: string) => c.updateUser(authOf(by), target, { role: 'user' }),
      deleting: (c: AuthController, by: string, target: string) => c.deleteUser(authOf(by), target),
      deactivating: (c: AuthController, by: string, target: string) => c.adminDeactivateUser(authOf(by), target),
    };
    const names = ['demoting', 'deleting', 'deactivating'] as const;

    it.each(names)('control: one owner %s the other leaves one owner', async (name) => {
      await actions[name](new AuthController(), a, b);
      expect(await liveOwners()).toBe(1);
    });

    it.each(names)('%s each other at once leaves one owner, and one of the two is refused', async (name) => {
      const controller = new AuthController();
      meetAfter(AuthUserAdminService.prototype, 'ensureAtLeastOneOwner');
      const results = await Promise.allSettled([actions[name](controller, a, b), actions[name](controller, b, a)]);
      expect(await liveOwners()).toBe(1);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    it.each(names)('an admin %s somebody who has just become an owner is refused', async (name) => {
      const c = rand();
      await addOwner(c);
      await db.updateTable('authusers').set({ role: 'admin' }).where('id', '=', a).execute();
      await db.updateTable('authusers').set({ role: 'viewer' }).where('id', '=', b).execute();

      // The promotion holds the workspace row, and is stored while the admin's request waits for it.
      const promotion = await db.startTransaction().execute();
      await promotion.selectFrom('tenants').select('id').where('id', '=', tenantId).forNoKeyUpdate().execute();
      const asAdmin = { ...authOf(a, 'admin') };
      const controller = new AuthController();
      const attempt = {
        demoting: () => controller.updateUser(asAdmin, b, { role: 'user' }),
        deleting: () => controller.deleteUser(asAdmin, b),
        deactivating: () => controller.adminDeactivateUser(asAdmin, b),
      }
        [name]()
        .then(
          () => 'done',
          (err: unknown) => err,
        );
      try {
        await waitForBlockedConnections(1, promotion);
        await promotion.updateTable('authusers').set({ role: 'owner' }).where('id', '=', b).execute();
      } finally {
        await promotion.commit().execute();
      }
      expect(await attempt).toBeInstanceOf(ConflictError);
      expect(await user(b)).toMatchObject({ role: 'owner', deactivated_at: null, deleted_at: null });
    });

    it('an owner who is leaving cannot delete the last other owner', async () => {
      await new AuthController().scheduleAccountDeletion(authOf(a));
      await expect(new AuthController().deleteUser(authOf(a), b)).rejects.toThrow('at least one owner');
      expect(await liveOwners()).toBe(1);
    });
  });

  // REVIEW12 D4:11
  describe('entering a sign-in code', () => {
    const CODE = '123456';
    const LIMIT = 5;

    beforeEach(async () => {
      await db
        .updateTable('authusers')
        .set({
          two_factor_code: hashToken(CODE),
          two_factor_expires_at: new Date(Date.now() + OTP_LIFETIME_MS),
          two_factor_attempts: 0,
        })
        .where('id', '=', a)
        .execute();
    });

    const guess = (code: string): Promise<unknown> =>
      new AuthController().verify2FA(`race-${a}@example.com`, code).then(
        () => 'signed in',
        (err: Error) => err.message,
      );
    const wrong = (n: number): string => String(n).padStart(6, '0');

    it('control: five wrong codes in turn cancel the code', async () => {
      for (let i = 0; i < LIMIT; i += 1) await guess(wrong(i));
      expect((await user(a)).two_factor_code).toBeNull();
    });

    it('fifteen wrong codes at once cancel the code, and only one of them reports it', async () => {
      const answers = await Promise.all(Array.from({ length: 15 }, (_, i) => guess(wrong(i))));
      const row = await user(a);
      expect({ code: row.two_factor_code, attempts: row.two_factor_attempts }).toEqual({ code: null, attempts: 0 });
      expect(answers.filter((answer) => /Too many incorrect codes/.test(String(answer)))).toHaveLength(1);
    });

    it('four wrong codes at once are all counted and leave the code valid', async () => {
      await Promise.all(Array.from({ length: LIMIT - 1 }, (_, i) => guess(wrong(i))));
      expect(Number((await user(a)).two_factor_attempts)).toBe(LIMIT - 1);
      expect(await guess(CODE)).toBe('signed in');
    });

    it('the right code is refused when five wrong ones were counted after it was compared', async () => {
      const { AuthUsersRepo } = await import('./repositories/authusers.repo');
      const stale = await user(a);
      for (let i = 0; i < LIMIT; i += 1) await guess(wrong(i));
      // The row as this attempt read it, before the wrong ones were counted.
      vi.spyOn(AuthUsersRepo.prototype, 'getByEmail').mockResolvedValue(stale);
      expect(await guess(CODE)).toBe('That code is not correct. Check it and try again.');
    });

    it('the right code entered twice at once signs in once', async () => {
      const answers = await Promise.all([guess(CODE), guess(CODE)]);
      expect(answers.filter((answer) => answer === 'signed in')).toHaveLength(1);
    });
  });
});
