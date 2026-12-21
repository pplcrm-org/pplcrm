import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from './test-utils/db-test-isolation';
import { assertAssigneeInTenant, findAssigneeForNotification } from './tenant-members';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);

/**
 * Every "you were assigned X" notice (tasks, contacts, inbox emails) looks its recipient up
 * through findAssigneeForNotification. A deactivated or deleted user's access was revoked, so the
 * lookup must not return them: before it filtered on that, an assignment emailed the task name or
 * contact details to someone who could no longer sign in.
 */
describe('findAssigneeForNotification', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let otherTenantId: string;

  const addUser = async (tenant: string, over: { deactivated_at?: Date; deleted_at?: Date } = {}): Promise<string> => {
    const id = rand();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenant,
        email: `user-${id}@example.com`,
        password: 'password',
        first_name: 'Sam',
        last_name: 'Tester',
        role: 'user',
        verified: true,
        deactivated_at: over.deactivated_at ?? null,
        deleted_at: over.deleted_at ?? null,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
    return id;
  };

  beforeEach(async () => {
    tenantId = rand();
    otherTenantId = rand();
    await ctx.trx
      .insertInto('tenants')
      .values([
        { id: tenantId, name: 'Assignee Tenant' },
        { id: otherTenantId, name: 'Other Tenant' },
      ])
      .execute();
  });

  it('returns a live member of the workspace', async () => {
    const id = await addUser(tenantId);

    const found = await findAssigneeForNotification(ctx.trx, tenantId, id);

    expect(found).toMatchObject({ email: `user-${id}@example.com`, first_name: 'Sam' });
  });

  it('returns nothing for a deactivated user', async () => {
    const id = await addUser(tenantId, { deactivated_at: new Date() });

    expect(await findAssigneeForNotification(ctx.trx, tenantId, id)).toBeUndefined();
  });

  it('returns nothing for a deleted user', async () => {
    const id = await addUser(tenantId, { deleted_at: new Date() });

    expect(await findAssigneeForNotification(ctx.trx, tenantId, id)).toBeUndefined();
  });

  it("returns nothing for another workspace's user", async () => {
    const id = await addUser(otherTenantId);

    expect(await findAssigneeForNotification(ctx.trx, tenantId, id)).toBeUndefined();
  });

  // The write path deliberately still accepts a deactivated member: refusing them would make every
  // edit of a task already assigned to that person fail. Only the notice is withheld.
  it('still lets work be assigned to a deactivated member', async () => {
    const id = await addUser(tenantId, { deactivated_at: new Date() });

    await expect(assertAssigneeInTenant(ctx.trx, tenantId, id)).resolves.toBeUndefined();
  });
});
