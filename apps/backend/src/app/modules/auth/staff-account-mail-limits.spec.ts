import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { TooManyRequestsError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { AuthController } from './controller';
import { AuthRouter } from './trpc.router';

/**
 * Account emails that an Admin or Owner causes for somebody else (F-1): at most 30 an hour and 100 a day for
 * a workspace, all kinds together, and 3 an hour to one address from every workspace together. The counts
 * are in the database, so they are the same for every process and after a restart.
 */
// Untyped on purpose: the generated insert types require every column that has a database default.
const db = BaseRepository.dbInstance as any;
const rand = (): string => String(Math.floor(Math.random() * 1_000_000_000) + 10_000_000);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface Workspace {
  owner: IAuthKeyPayload;
  /** Invited, not answered. */
  invited: string;
  /** Has an account in use. */
  colleague: string;
}

describe('account emails that staff cause for others', () => {
  const auth = new AuthController();
  let a: Workspace;
  let b: Workspace;

  async function addUser(tenantId: string, role: string, verified: boolean): Promise<string> {
    const id = rand();
    const by = { tenant_id: tenantId, createdby_id: id, updatedby_id: id };
    await db
      .insertInto('authusers')
      .values({ ...by, id, email: mailOf(id), password: 'x', first_name: role, last_name: 'U', verified, role })
      .execute();
    await db
      .insertInto('profiles')
      .values({ ...by, id, auth_id: id })
      .execute();
    return id;
  }
  const mailOf = (id: string): string => `staff-mail-${id}@example.com`;

  async function workspace(): Promise<Workspace> {
    const tenant_id = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenant_id, name: 'Staff mail', subscription_plan: 'movement', approval_status: 'approved' })
      .execute();
    const user_id = await addUser(tenant_id, 'owner', true);
    return {
      owner: { tenant_id, user_id, role: 'owner', session_id: `s-${user_id}`, name: 'Olive Owner' },
      invited: await addUser(tenant_id, 'user', false),
      colleague: await addUser(tenant_id, 'user', true),
    };
  }

  beforeEach(async () => {
    // Early in a day, so that no test runs over the end of an hour or a day.
    vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / DAY_MS) * DAY_MS + 5 * 60 * 1000 });
    a = await workspace();
    b = await workspace();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const { owner, invited, colleague } of [a, b]) {
      const { tenant_id } = owner;
      for (const table of ['background_jobs', 'user_activity', 'sessions', 'profiles', 'authusers'])
        await db.deleteFrom(table).where('tenant_id', '=', tenant_id).execute();
      await db.deleteFrom('tenants').where('id', '=', tenant_id).execute();
      await db
        .deleteFrom('rate_limits')
        .where((eb: any) =>
          eb.or([tenant_id, mailOf(invited), mailOf(colleague)].map((part) => eb('key', 'like', `%${part}%`))),
        )
        .execute();
    }
  });

  const mails = async (w: Workspace): Promise<number> =>
    (await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', w.owner.tenant_id).execute()).length;
  const invite = (w: Workspace) => {
    const email = mailOf(rand());
    return auth.inviteUser(w.owner, { email, first_name: 'New', role: 'user', confirm_extra_seat: true } as never);
  };
  /** As if this many emails were already sent in the window that holds the present moment. */
  async function used(w: Workspace, window: 'hour' | 'day', count: number): Promise<void> {
    const ms = window === 'hour' ? HOUR_MS : DAY_MS;
    await db
      .insertInto('rate_limits')
      .values({
        key: `staffAccountMail:${window}:${w.owner.tenant_id}`,
        window_start: new Date(Math.floor(Date.now() / ms) * ms),
        count,
      })
      .execute();
  }

  it('sends the 30th email of an hour and refuses the 31st, for that workspace only and until the next hour', async () => {
    await used(a, 'hour', 28);
    const passwordBefore = await db
      .selectFrom('authusers')
      .select('password')
      .where('id', '=', a.invited)
      .executeTakeFirst();

    // Reset and invitation count together.
    await auth.adminTriggerPasswordReset(a.owner, a.colleague);
    await auth.adminTriggerPasswordReset(a.owner, a.colleague);
    const refused = auth.adminResendInvite(a.owner, a.invited);
    await expect(refused).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(refused).rejects.toThrow('30 invitations and password resets an hour. Try again in about 55 minutes.');
    await expect(auth.adminTriggerPasswordReset(a.owner, a.invited)).rejects.toThrow(TooManyRequestsError);

    expect(await mails(a)).toBe(2);
    expect(await db.selectFrom('authusers').select('password').where('id', '=', a.invited).executeTakeFirst()).toEqual(
      passwordBefore,
    );
    await auth.adminResendInvite(b.owner, b.invited);
    expect(await mails(b)).toBe(1);

    vi.setSystemTime(Date.now() + HOUR_MS);
    await auth.adminResendInvite(a.owner, a.invited);
    expect(await mails(a)).toBe(3);
  });

  it('sends the 100th email of a day and refuses the 101st, and a refused invitation adds no user', async () => {
    await used(a, 'day', 99);
    await auth.adminResendInvite(a.owner, a.invited);
    const users = () => db.selectFrom('authusers').select('id').where('tenant_id', '=', a.owner.tenant_id).execute();
    const before = await users();

    await expect(invite(a)).rejects.toThrow('100 invitations and password resets a day. Try again in about 24 hours.');

    expect(await users()).toEqual(before);
    expect(await mails(a)).toBe(1);
  });

  it('refuses the 31st when many are asked for at once', async () => {
    await used(a, 'hour', 29);
    const results = await Promise.allSettled([
      auth.adminResendInvite(a.owner, a.invited),
      auth.adminTriggerPasswordReset(a.owner, a.colleague),
      auth.adminTriggerPasswordReset(a.owner, a.invited),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await mails(a)).toBe(1);
  });

  it('sends three an hour to one address, and others in the workspace still get theirs', async () => {
    for (let i = 0; i < 3; i++) await auth.adminResendInvite(a.owner, a.invited);
    await expect(auth.adminTriggerPasswordReset(a.owner, a.invited)).rejects.toThrow('sent to this address recently');
    await auth.adminTriggerPasswordReset(a.owner, a.colleague);
    expect(await mails(a)).toBe(4);
  });

  it('counts a changed address of an invited user, and never a person’s own request', async () => {
    await used(a, 'hour', 29);
    await auth.updateUser(a.owner, a.invited, { email: mailOf(rand()) });
    await expect(auth.updateUser(a.owner, a.invited, { email: mailOf(rand()) })).rejects.toThrow(TooManyRequestsError);
    // Other changes to the same user send nothing and are not counted.
    await auth.updateUser(a.owner, a.invited, { first_name: 'Renamed' });

    const before = await mails(a);
    const visitor = AuthRouter.createCaller({
      req: { ip: `2001:db8::${rand().slice(0, 4)}`, headers: {}, cookies: {} },
    } as any);
    await visitor.sendPasswordResetEmail({ email: mailOf(a.colleague) });
    expect(await mails(a)).toBe(before + 1);
  });
});
