import { Client } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

import { computeDashboardSnapshot } from '../modules/dashboard/dashboard-stats.service';
import { DashboardRepo } from '../modules/dashboard/repositories/dashboard.repo';
import { EmailRepo } from '../modules/emails/repositories/email.repo';
import { PersonsRepo } from '../modules/persons/repositories/persons.repo';
import { BaseRepository } from './base.repo';
import { countRowsRead } from './test-utils/rows-read';

/**
 * How many rows Postgres may read for an operation. query-budgets.spec.ts counts statements, which
 * does not notice one statement that reads the whole workspace once per row. Never a duration.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const HOUR_MS = 3_600_000;
const INBOX = '11';
const SENT = '3';
const PAGE = 25;
const SMALL = 150;
const LARGE = 600; // four times SMALL
/** In a small table Postgres rightly prefers one scan to an index lookup per email of the page. */
const MANY_PEOPLE = 4000;
/** Four times the data may cost about four times the rows. Once per row would be sixteen times. */
const MAX_GROWTH = 7;

interface Workspace {
  tenantId: string;
  userId: string;
  campaignId: string;
}

const workspaces: string[] = [];

async function createWorkspace(): Promise<Workspace> {
  const ws = { tenantId: rand(), userId: rand(), campaignId: rand() };
  workspaces.push(ws.tenantId);
  const by = { createdby_id: ws.userId, updatedby_id: ws.userId };
  await db.insertInto('tenants').values({ id: ws.tenantId, name: 'Rows read' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: ws.userId,
      tenant_id: ws.tenantId,
      email: `rows-${ws.userId}@example.com`,
      password: 'x',
      first_name: 'Rows',
      last_name: 'Read',
      verified: true,
      ...by,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ id: ws.campaignId, tenant_id: ws.tenantId, admin_id: ws.userId, name: 'Office', ...by })
    .execute();
  return ws;
}

/**
 * Refreshes the row estimates that autovacuum keeps up to date in production; without them Postgres
 * guesses. Uses the migration role, as global-setup.ts does: for the application's role ANALYZE only
 * prints a warning and does nothing.
 */
async function updatePlannerStatistics(): Promise<void> {
  const owner = new Client({
    host: process.env['DB_HOST'] ?? 'localhost',
    port: Number(process.env['DB_PORT'] ?? 5432),
    user: process.env['DB_MIGRATION_USER'] ?? process.env['DB_USER'],
    password: process.env['DB_MIGRATION_PASSWORD'] ?? process.env['DB_PASSWORD'],
    database: process.env['DB_NAME'],
    ssl: process.env['DB_SSL'] === 'true' ? { rejectUnauthorized: false } : false,
  });
  await owner.connect();
  try {
    await owner.query('ANALYZE emails, email_recipients, email_comments, persons, households');
  } finally {
    await owner.end();
  }
}

/** `count` open inbox emails from different senders, each answered from Sent one hour later. */
async function seedAnsweredMail(ws: Workspace, count: number): Promise<void> {
  const common = {
    tenant_id: ws.tenantId,
    campaign_id: ws.campaignId,
    createdby_id: ws.userId,
    updatedby_id: ws.userId,
  };
  const arrived = new Date(Date.now() - 48 * HOUR_MS);
  const answered = new Date(arrived.getTime() + HOUR_MS);
  const index = Array.from({ length: count }, (_, i) => i);
  await db
    .insertInto('emails')
    .values(
      index.map((i) => ({
        ...common,
        folder_id: INBOX,
        status: 'open',
        from_email: `Sender${i}@Example.org`,
        date_sent: arrived,
        created_at: arrived,
      })),
    )
    .execute();
  const sent = await db
    .insertInto('emails')
    .values(index.map(() => ({ ...common, folder_id: SENT, status: 'open', created_at: answered })))
    .returning('id')
    .execute();
  await db
    .insertInto('email_recipients')
    .values(
      index.map((i) => ({
        tenant_id: ws.tenantId,
        email_id: sent[i].id,
        kind: 'to',
        email: `sender${i}@example.org`,
        pos: 0,
        createdby_id: ws.userId,
        updatedby_id: ws.userId,
      })),
    )
    .execute();
}

async function seedPeople(ws: Workspace, count: number): Promise<void> {
  const common = {
    tenant_id: ws.tenantId,
    campaign_id: ws.campaignId,
    createdby_id: ws.userId,
    updatedby_id: ws.userId,
  };
  const household = await db.insertInto('households').values(common).returning('id').executeTakeFirstOrThrow();
  await db
    .insertInto('persons')
    .values(
      Array.from({ length: count }, (_, i) => ({
        ...common,
        household_id: household.id,
        first_name: 'Pat',
        last_name: `Person${String(i).padStart(4, '0')}`,
        email: `sender${i}@example.org`,
      })),
    )
    .execute();
}

afterEach(async () => {
  for (const tenantId of workspaces.splice(0)) {
    for (const table of ['email_recipients', 'emails', 'persons', 'households', 'campaigns', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  }
});

describe('rows read grow in step with the mailbox, not with its square', () => {
  const longAgo = (): Date => new Date(Date.now() - 24 * HOUR_MS);

  it.each([
    [
      'dashboard statistics',
      async (ws: Workspace) => (await computeDashboardSnapshot(db, ws.tenantId)).windows.d7.responseCount,
    ],
    [
      'the overdue email list',
      async (ws: Workspace) =>
        (await new DashboardRepo().findBreachedEmailCandidates(ws.tenantId, null, longAgo())).filter(
          (email) => email.first_outbound_at != null,
        ).length,
    ],
  ])('%s', async (_name, answeredCount) => {
    const read: number[] = [];
    for (const count of [SMALL, LARGE]) {
      const ws = await createWorkspace();
      await seedAnsweredMail(ws, count);
      await updatePlannerStatistics();
      expect(await answeredCount(ws)).toBe(count); // every email and its answer is found
      read.push((await countRowsRead(ws.tenantId, () => answeredCount(ws))).total);
    }
    const [small = 0, large = 0] = read;
    expect(small).toBeGreaterThan(SMALL);
    expect(large / small).toBeLessThan(MAX_GROWTH);
  });
});

describe('looking up a few people does not read every person', () => {
  const findOne = (ws: Workspace) =>
    new PersonsRepo().findByEmail({ tenant_id: ws.tenantId, email: 'Sender7@Example.org' });
  const inboxPage = (ws: Workspace) =>
    new EmailRepo().getByFolderWithAttachmentFlag(ws.userId, ws.tenantId, ws.campaignId, INBOX, PAGE, 0);
  const sortedPeople = (ws: Workspace) =>
    new PersonsRepo().getAllWithAddress({
      tenant_id: ws.tenantId,
      options: {
        startRow: 0,
        endRow: PAGE,
        campaignId: ws.campaignId,
        sortModel: [{ colId: 'last_name', sort: 'asc' }],
      } as never,
    });

  // Control for the cases below: same fixtures, and the answers are right.
  it('returns the right people', async () => {
    const ws = await createWorkspace();
    await seedAnsweredMail(ws, PAGE);
    await seedPeople(ws, LARGE);
    expect(await findOne(ws)).toMatchObject({ email: 'sender7@example.org' });
    const page = await inboxPage(ws);
    expect(page).toHaveLength(PAGE);
    expect(page.every((email) => email.sender_first_name === 'Pat')).toBe(true);
    const people = await sortedPeople(ws);
    expect(people.count).toBe(LARGE);
    expect(people.rows).toHaveLength(PAGE);
    expect(people.rows[0]).toMatchObject({ last_name: 'Person0000' });
  });

  // A comparison through lower(email) cannot use an index under row-level security (DB-1, REVIEW9.md).
  it('one person by email address', async () => {
    const ws = await createWorkspace();
    await seedPeople(ws, LARGE);
    await updatePlannerStatistics();
    const read = await countRowsRead(ws.tenantId, () => findOne(ws));
    expect(read.rowsFrom('persons')).toBeGreaterThan(0);
    expect(read.rowsFrom('persons')).toBeLessThan(LARGE / 10);
  });

  it('the senders on one inbox page', async () => {
    const ws = await createWorkspace();
    await seedAnsweredMail(ws, PAGE);
    await seedPeople(ws, MANY_PEOPLE);
    await updatePlannerStatistics();
    const read = await countRowsRead(ws.tenantId, () => inboxPage(ws));
    expect(read.rowsFrom('persons')).toBeGreaterThan(0);
    expect(read.rowsFrom('persons')).toBeLessThan(MANY_PEOPLE / 10);
  });

  it('activity statistics for one page of the people list', async () => {
    const ws = await createWorkspace();
    await seedPeople(ws, LARGE);
    await updatePlannerStatistics();
    const read = await countRowsRead(ws.tenantId, () => sortedPeople(ws));
    // At least once: the page still has to carry the statistics.
    expect(read.scansOf('donation_pledges')).toBeGreaterThan(0);
    expect(read.scansOf('donation_pledges')).toBeLessThanOrEqual(PAGE);
  });
});
