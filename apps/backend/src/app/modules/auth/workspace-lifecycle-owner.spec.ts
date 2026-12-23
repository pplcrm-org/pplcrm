import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';
import { AuthController } from './controller';
import { AuthRouter } from './trpc.router';

/**
 * AUTH-5: only the Owner may schedule deletion of the workspace or pause it. Each call goes through
 * the real router with a real session, because the role is read from the database there.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const PASSWORD = 'Correct-Horse-Battery-42!';
const ROLES = ['owner', 'admin', 'user', 'viewer'] as const;
type Role = (typeof ROLES)[number];

let tenantId: string;
const users = {} as Record<Role, string>;
const token = (role: Role): string => `lifecycle-${tenantId}-${role}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the context fields these procedures read
const callerFor = (userId: string, session: string, claimedRole?: Role) =>
  AuthRouter.createCaller({
    auth: { tenant_id: tenantId, user_id: userId, session_id: session, role: claimedRole },
  } as any);
const as = (role: Role, claimedRole?: Role) => callerFor(users[role], token(role), claimedRole);

async function signIn(userId: string, session: string): Promise<void> {
  await db
    .insertInto('sessions')
    .values({
      session_id: hashToken(session),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    })
    .execute();
}

async function signInEveryone(): Promise<void> {
  for (const role of ROLES) await signIn(users[role], token(role));
}

let passwordHash: string;
async function addUser(id: string, role: Role, extra: Record<string, unknown> = {}): Promise<void> {
  await db
    .insertInto('authusers')
    .values({
      id,
      tenant_id: tenantId,
      email: `lifecycle-${id}@example.com`,
      password: passwordHash,
      first_name: role,
      last_name: 'Person',
      verified: true,
      role,
      createdby_id: id,
      updatedby_id: id,
      ...extra,
    })
    .execute();
}

async function state() {
  const tenant = await db
    .selectFrom('tenants')
    .select(['deletion_scheduled_at', 'paused_at'])
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  const count = async (table: string): Promise<number> =>
    (await db.selectFrom(table).select('id').where('tenant_id', '=', tenantId).execute()).length;
  return { ...tenant, sessions: await count('sessions'), jobs: await count('background_jobs') };
}

/** Jobs queued so far that make Stripe invoicing match the workspace's state. */
async function invoiceJobs(): Promise<number> {
  const rows: { payload: unknown }[] = await db
    .selectFrom('background_jobs')
    .select('payload')
    .where('tenant_id', '=', tenantId)
    .execute();
  return rows.filter((row) => JSON.stringify(row.payload).includes('sync_subscription_collection')).length;
}

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
  tenantId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Lifecycle', approval_status: 'approved' }).execute();
  // Two owners who left. They are written first and have lower ids than everyone else (rand() starts at
  // 10000000), so a read that does not exclude them finds them first.
  const left = new Date();
  const lowId = (): string => String(Math.floor(Math.random() * 9000000) + 1000000);
  await addUser(lowId(), 'owner', { deleted_at: left, deactivated_at: left });
  await addUser(lowId(), 'owner', { deactivated_at: left });
  for (const role of ROLES) {
    users[role] = rand();
    await addUser(users[role], role);
  }
  await signInEveryone();
});

afterAll(async () => {
  for (const table of ['background_jobs', 'user_activity', 'sessions', 'authusers']) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

describe('who may delete or pause a workspace', () => {
  it.each(['admin', 'user', 'viewer'] as const)('refuses %s, and changes nothing', async (role) => {
    const before = await state();
    expect(before).toEqual({ deletion_scheduled_at: null, paused_at: null, sessions: ROLES.length, jobs: 0 });
    // Viewers are stopped by the rule that they cannot change anything.
    const message = (action: string): string =>
      role === 'viewer'
        ? 'Viewers are not allowed to make changes.'
        : `Only the workspace owner can ${action} this workspace.`;
    // The second caller claims to be the owner in the token; only the stored role counts.
    for (const caller of [as(role), as(role, 'owner')]) {
      await expect(caller.scheduleTenantDeletion()).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: message('delete'),
      });
      await expect(caller.pauseTenant()).rejects.toMatchObject({ code: 'FORBIDDEN', message: message('pause') });
    }
    expect(await state()).toEqual(before);
  });

  it('lets the owner pause and delete; an admin can still undo either', async () => {
    await as('owner').pauseTenant();
    expect(await invoiceJobs()).toBe(1);
    expect(await state()).toMatchObject({ paused_at: expect.any(Date), sessions: 0 });
    await signInEveryone();
    await as('admin').resumeTenant();
    expect(await invoiceJobs()).toBe(2);

    await as('owner').scheduleTenantDeletion({ reauth: { method: 'password', password: PASSWORD } });
    expect(await invoiceJobs()).toBe(3);
    expect(await state()).toMatchObject({ paused_at: null, deletion_scheduled_at: expect.any(Date), sessions: 0 });
    await signInEveryone();
    await as('admin').cancelTenantDeletion();
    expect((await state()).deletion_scheduled_at).toBeNull();
    expect(await invoiceJobs()).toBe(4);

    await as('owner').scheduleTenantDeletion({ reauth: { method: 'password', password: PASSWORD } });
    const cancelToken = new AuthController().makeDeletionCancelToken(tenantId);
    await as('viewer').cancelTenantDeletionByToken({ tenantId, token: cancelToken });
    expect((await state()).deletion_scheduled_at).toBeNull();
    expect(await invoiceJobs()).toBe(6);
  });
});

/**
 * accounts-public-5: the recipient was any row with the role 'owner', so the email with the cancel
 * link could go to an owner who had left, or to an owner who had not asked for the deletion.
 */
describe('which owner is told', () => {
  const mailTo = (id: string): string => `lifecycle-${id}@example.com`;

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ paused_at: null }).where('id', '=', tenantId).execute();
  });

  it('writes to an active owner about undoing a deletion or a pause', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    const closed = { deletion_scheduled_at: new Date(Date.now() + 60 * 60 * 1000), paused_at: new Date() };
    const close = () => db.updateTable('tenants').set(closed).where('id', '=', tenantId).execute();
    await signInEveryone();

    await close();
    await as('admin').cancelTenantDeletion();
    await as('admin').resumeTenant();
    await close();
    await as('viewer').cancelTenantDeletionByToken({
      tenantId,
      token: new AuthController().makeDeletionCancelToken(tenantId),
    });

    const owner = mailTo(users.owner);
    expect(sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([owner, owner, owner]);
  });

  it('writes to the owner who asked, when there is an earlier owner', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    // Ids from rand() are below 110000010, so this owner comes after the other one.
    const second = String(200000000 + Math.floor(Math.random() * 1000000));
    await addUser(second, 'owner');
    const asSecond = async () => {
      await signIn(second, `lifecycle-${second}`);
      return callerFor(second, `lifecycle-${second}`);
    };

    await (await asSecond()).pauseTenant();
    expect(sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([mailTo(second)]);

    await (await asSecond()).scheduleTenantDeletion({ reauth: { method: 'password', password: PASSWORD } });
    const jobs: { payload: { type?: string; to?: string } }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'desc')
      .execute();
    expect(jobs.find((job) => job.payload.type === 'send-transactional-email')?.payload.to).toBe(mailTo(second));
  });
});
