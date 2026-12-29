import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { runWithTenant } from '../../lib/tenant-context';
import { AuthController } from './controller';
import { AuthUsersRepo } from './repositories/authusers.repo';
import { isEmailTakenViolation } from './services/auth-service-base';

/**
 * Q5: an email address belongs to one account in all of pplCRM (`authusers_email_key`). Inside a
 * request the database shows the caller's workspace only, so a lookup for the address did not see
 * an account of another workspace, and the write then failed on the constraint as a server error.
 *
 * Every call here runs in the workspace scope of a request (`runWithTenant`). Outside one, a spec
 * reads all workspaces and could not see the defect.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

describe('an email address that has an account in another workspace', () => {
  const auth = new AuthController();
  let ours: string;
  let theirs: string;
  let owner: string;
  let colleague: string;
  let takenEmail: string;

  async function addUser(tenantId: string, role: string): Promise<{ id: string; email: string }> {
    const id = rand();
    const email = `across-${id}@example.com`;
    const by = { tenant_id: tenantId, createdby_id: id, updatedby_id: id };
    await db
      .insertInto('authusers')
      .values({ ...by, id, email, password: 'not-a-real-hash', first_name: role, last_name: 'U', verified: true, role })
      .execute();
    await db
      .insertInto('profiles')
      .values({ ...by, id, auth_id: id })
      .execute();
    return { id, email };
  }

  const asOwner = (): IAuthKeyPayload => ({
    tenant_id: ours,
    user_id: owner,
    role: 'owner',
    session_id: `s-${owner}`,
    name: 'O U',
  });
  const countWithEmail = async (email: string): Promise<number> =>
    (await db.selectFrom('authusers').select('id').where('email', '=', email).execute()).length;

  beforeEach(async () => {
    [ours, theirs] = [rand(), rand()];
    for (const id of [ours, theirs]) {
      await db
        .insertInto('tenants')
        .values({ id, name: `Across ${id}`, subscription_plan: 'movement' })
        .execute();
    }
    owner = (await addUser(ours, 'owner')).id;
    colleague = (await addUser(ours, 'user')).id;
    // An owner may correct the address of an account that was never verified, such as an invitation.
    await db.updateTable('authusers').set({ verified: false }).where('id', '=', colleague).execute();
    takenEmail = (await addUser(theirs, 'owner')).email;
  });

  afterEach(async () => {
    for (const id of [ours, theirs]) {
      for (const table of [
        'background_jobs',
        'user_activity',
        'settings',
        'sessions',
        'profiles',
        'authusers',
      ] as const) {
        await db.deleteFrom(table).where('tenant_id', '=', id).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', id).execute();
    }
  });

  it('control: a request sees no account of another workspace without asking for all of them', async () => {
    expect(await runWithTenant(ours, () => new AuthUsersRepo().existsByEmail(takenEmail))).toBe(false);
  });

  it('refuses an invitation with a conflict, and adds no account', async () => {
    const invite = runWithTenant(ours, () =>
      auth.inviteUser(asOwner(), {
        email: takenEmail.toUpperCase(),
        first_name: 'New',
        last_name: 'Person',
        role: 'user',
      }),
    );

    await expect(invite).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'An account with this email already exists. Did you want to sign in?',
    });
    expect(await countWithEmail(takenEmail)).toBe(1);
  });

  it('refuses a correction of an invited colleague’s email address with a conflict, and keeps the old address', async () => {
    const before = await db
      .selectFrom('authusers')
      .select('email')
      .where('id', '=', colleague)
      .executeTakeFirstOrThrow();

    const change = runWithTenant(ours, () => auth.updateUser(asOwner(), colleague, { email: takenEmail }));

    await expect(change).rejects.toMatchObject({ code: 'CONFLICT', message: 'That email address is already in use.' });
    const after = await db
      .selectFrom('authusers')
      .select('email')
      .where('id', '=', colleague)
      .executeTakeFirstOrThrow();
    expect(after.email).toBe(before.email);
  });

  // The second guard, for an address that is taken between the lookup and the write.
  it('recognises the database’s refusal of a second account with the same address', async () => {
    const id = rand();
    const refusal: unknown = await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: ours,
        email: takenEmail,
        password: 'x',
        first_name: 'Dup',
        createdby_id: id,
        updatedby_id: id,
      })
      .execute()
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(isEmailTakenViolation(refusal)).toBe(true);
    expect(isEmailTakenViolation(new Error('another fault'))).toBe(false);
  });

  it('control: an address that nobody has can still be invited', async () => {
    const email = `free-${rand()}@example.com`;
    await runWithTenant(ours, () =>
      auth.inviteUser(asOwner(), { email, first_name: 'New', last_name: 'Person', role: 'user' }),
    );
    expect(await countWithEmail(email)).toBe(1);
  });
});
