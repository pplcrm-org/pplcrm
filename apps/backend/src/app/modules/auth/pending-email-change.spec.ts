import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BadRequestError, ForbiddenError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { hashPassword, verifyPassword } from '../../lib/password-hash';
import { AuthController } from './controller';

/**
 * Somebody who changes their own email address is unverified and holds the viewer role until the new
 * address is confirmed. The account still is what it was before: an Owner stays protected from Admins
 * (G1-1), a member is not a new invitation (G1-4), and the app is told that a change is waiting (G1-2).
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 1_000_000_000) + 10_000_000);
const PASSWORD = 'Correct-Horse-Battery-42!';

describe('an account whose changed email waits for confirmation', () => {
  const auth = new AuthController();
  let passwordHash: string;
  let tenantId: string;
  let owner: string;
  let admin: string;
  let editor: string;

  const as = (userId: string, role: string): IAuthKeyPayload => ({
    tenant_id: tenantId,
    user_id: userId,
    role,
    session_id: `s-${userId}`,
    name: 'T U',
  });
  const user = (id: string): Promise<any> =>
    db.selectFrom('authusers').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const mails = async (): Promise<any[]> =>
    (await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute()).map(
      (job: any) => job.payload,
    );

  async function addUser(role: string): Promise<string> {
    const id = rand();
    const by = { tenant_id: tenantId, createdby_id: id, updatedby_id: id };
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id,
        email: `pending-${id}@example.com`,
        password: passwordHash,
        first_name: role,
        last_name: 'U',
        verified: true,
        role,
      })
      .execute();
    await db
      .insertInto('profiles')
      .values({ ...by, id, auth_id: id })
      .execute();
    return id;
  }

  const newAddress = (id: string): string => `new-${id}@example.com`;
  const changeOwnEmail = (id: string, role: string): Promise<unknown> =>
    auth.updateUser(as(id, role), id, { email: newAddress(id) }, { method: 'password', password: PASSWORD });

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
  });

  beforeEach(async () => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Pending', subscription_plan: 'movement', approval_status: 'approved' })
      .execute();
    owner = await addUser('owner');
    admin = await addUser('admin');
    editor = await addUser('user');
  });

  afterEach(async () => {
    for (const table of ['background_jobs', 'user_activity', 'sessions', 'passkeys', 'profiles', 'authusers'])
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('an owner', () => {
    beforeEach(async () => {
      await changeOwnEmail(owner, 'owner');
    });

    it.each([
      ['delete', () => auth.deleteUser(as(admin, 'admin'), owner)],
      ['deactivate', () => auth.adminDeactivateUser(as(admin, 'admin'), owner)],
      ['send a password reset to', () => auth.adminTriggerPasswordReset(as(admin, 'admin'), owner)],
      ['resend an invitation to', () => auth.adminResendInvite(as(admin, 'admin'), owner)],
      ['demote', () => auth.updateUser(as(admin, 'admin'), owner, { role: 'user' })],
    ])('an admin cannot %s them, and does not become owner', async (_action, act) => {
      const before = await user(owner);
      const mailsBefore = (await mails()).length;

      await expect(act()).rejects.toBeInstanceOf(ForbiddenError);

      expect(await user(owner)).toEqual(before);
      expect((await user(admin)).role).toBe('admin');
      expect(await mails()).toHaveLength(mailsBefore);
    });

    it('an admin cannot reactivate them after another owner deactivated them', async () => {
      const second = await addUser('owner');
      await auth.adminDeactivateUser(as(second, 'owner'), owner);
      await expect(auth.adminReactivateUser(as(admin, 'admin'), owner)).rejects.toBeInstanceOf(ForbiddenError);
      expect((await user(owner)).deactivated_at).not.toBeNull();
      await auth.adminReactivateUser(as(second, 'owner'), owner);
      expect((await user(owner)).deactivated_at).toBeNull();
    });

    // The user page shows the real role, so an owner can pick Viewer for them. The stored role already
    // reads 'viewer', and the choice must not be mistaken for "nothing changed".
    it('another owner who makes them a viewer is not undone when the address is confirmed', async () => {
      const second = await addUser('owner');
      await auth.updateUser(as(second, 'owner'), owner, { role: 'viewer' });
      expect(await user(owner)).toMatchObject({ role: 'viewer', previous_role: 'viewer' });
    });
  });

  it('an admin can still delete an editor who waits to confirm', async () => {
    await changeOwnEmail(editor, 'user');
    await auth.deleteUser(as(admin, 'admin'), editor);
    expect((await user(editor)).deleted_at).not.toBeNull();
  });

  it('"Resend invite" is refused: the password stays, and nothing is sent to the unconfirmed address', async () => {
    await changeOwnEmail(editor, 'user');
    const mailsBefore = (await mails()).length;

    await expect(auth.adminResendInvite(as(admin, 'admin'), editor)).rejects.toBeInstanceOf(BadRequestError);

    expect(await verifyPassword(PASSWORD, (await user(editor)).password)).toBe(true);
    expect(await mails()).toHaveLength(mailsBefore);
  });

  it('an invitation that was never accepted can still be sent again', async () => {
    await db.updateTable('authusers').set({ verified: false }).where('id', '=', editor).execute();
    await auth.adminResendInvite(as(admin, 'admin'), editor);
    expect((await mails()).map((mail) => mail.to)).toEqual([`pending-${editor}@example.com`]);
  });

  it('the signed-in user, the user page and the Users list say that a change is waiting', async () => {
    await changeOwnEmail(editor, 'user');
    const waiting = { previous_email: `pending-${editor}@example.com` };

    expect(await auth.currentUser(as(editor, 'viewer'))).toMatchObject({ ...waiting, email_verified: false });
    const withRole = { ...waiting, previous_role: 'user' };
    expect(await auth.getUserById(as(admin, 'admin'), editor)).toMatchObject(withRole);
    const { rows } = await auth.getAllUsers(as(admin, 'admin'));
    expect(rows.find((row) => row.id === editor)).toMatchObject(withRole);
    // The pickers' list, which all staff can read, does not give away the address they had before.
    const picker = (await auth.getUsersList(as(admin, 'admin'))).find((row) => row.id === editor);
    expect(picker).toMatchObject({ previous_email: null, previous_role: null });
    expect(await auth.currentUser(as(admin, 'admin'))).toMatchObject({ previous_email: null, email_verified: true });
  });
});
