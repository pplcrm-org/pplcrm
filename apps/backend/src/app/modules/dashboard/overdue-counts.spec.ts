import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import { BaseRepository } from '../../lib/base.repo';
import { TasksController } from '../tasks/controller';
import { DashboardController } from './controller';

const INBOX = '11';
const SENT = '3';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('counting overdue emails and tasks', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    auth = { tenant_id: tenantId, user_id: userId, session_id: 's', role: 'owner' };
    const by = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['email_recipients', 'emails', 'tasks', 'background_jobs', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  // REVIEW12, S4:INBOX-3: the inbox shows such an email as replied (`replied_at`), the dashboard did not.
  describe('an email that staff answered', () => {
    async function seedEmail(folder: string, createdAt: Date, repliedAt: Date | null): Promise<string> {
      const row = await db
        .insertInto('emails')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          folder_id: folder,
          from_email: folder === INBOX ? 'no-reply@forms.example.org' : 'office@example.org',
          to_email: folder === INBOX ? 'office@example.org' : 'ana@example.org',
          subject: 'Pothole on Elm Street',
          status: 'open',
          is_favourite: false,
          replied_at: repliedAt,
          replied_by_id: repliedAt ? userId : null,
          created_at: createdAt,
          updated_at: createdAt,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    async function seedReply(address: string, at: Date): Promise<void> {
      const id = await seedEmail(SENT, at, null);
      await db
        .insertInto('email_recipients')
        .values({
          tenant_id: tenantId,
          email_id: id,
          kind: 'to',
          name: null,
          email: address,
          pos: 0,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }

    const overdueIds = async (): Promise<string[]> => {
      const page = await new DashboardController().getBreachedEmails(auth, { page: 1, limit: 25 });
      return page.items.map((email) => email.id);
    };

    it('is not overdue when the reply went to its From address (control)', async () => {
      const waiting = await seedEmail(INBOX, daysAgo(30), null);
      expect(await overdueIds()).toEqual([waiting]);

      await seedReply('no-reply@forms.example.org', daysAgo(29));
      expect(await overdueIds()).toEqual([]);
    });

    it('is not overdue when the reply went to its Reply-To address', async () => {
      const waiting = await seedEmail(INBOX, daysAgo(20), null);
      await seedEmail(INBOX, daysAgo(30), daysAgo(29));
      await seedReply('ana@example.org', daysAgo(29));

      expect(await overdueIds()).toEqual([waiting]);
      expect((await new DashboardController().getStats(auth)).unassignedEmailSlaBreaches).toBe(1);
    });
  });

  describe('the page of overdue tasks', () => {
    // A Wednesday, 12:00 in Toronto. The working day before it was a full one.
    const NOW = new Date('2026-03-11T16:00:00Z');
    const EIGHT_WORKING_HOURS_AGO = new Date('2026-03-10T16:00:00Z');
    const MINUTE_MS = 60 * 1000;

    const addTask = async (name: string, created_at: Date, status: 'todo' | 'done' = 'todo'): Promise<void> => {
      await db
        .insertInto('tasks')
        .values({ tenant_id: tenantId, name, status, created_at, createdby_id: userId, updatedby_id: userId })
        .execute();
    };
    const page = async (number: number, limit: number) => {
      const { items, ...rest } = await new DashboardController().getBreachedTasks(auth, { page: number, limit });
      return { names: items.map((task) => task.name), ...rest };
    };

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      const setting = (key: string, value: unknown) => ({ tenant_id: tenantId, key, value: JSON.stringify(value) });
      await db
        .insertInto('settings')
        .values([setting('sla.tasks_hours', 8), setting('organization.timezone', 'America/Toronto')])
        .execute();
    });

    afterEach(async () => {
      vi.useRealTimers();
      await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    });

    it('lists an open task once its working hours are over the limit of the workspace, not before', async () => {
      await addTask('a minute over', new Date(EIGHT_WORKING_HOURS_AGO.getTime() - MINUTE_MS));
      await addTask('exactly on the limit', EIGHT_WORKING_HOURS_AGO);
      await addTask('done long ago', new Date('2026-03-02T16:00:00Z'), 'done');
      expect(await page(1, 25)).toEqual({ names: ['a minute over'], totalCount: 1, hasMore: false });
    });

    it('comes in pages that together hold every overdue task once', async () => {
      for (const day of [2, 3, 4]) await addTask(`from March ${day}`, new Date(Date.UTC(2026, 2, day, 16)));
      const [first, second] = [await page(1, 2), await page(2, 2)];
      expect([first.names.length, first.totalCount, first.hasMore]).toEqual([2, 3, true]);
      expect([second.names.length, second.totalCount, second.hasMore]).toEqual([1, 3, false]);
      expect([...first.names, ...second.names].sort()).toEqual(['from March 2', 'from March 3', 'from March 4']);
      expect((await page(1, 3)).hasMore).toBe(false);
    });
  });

  // REVIEW12, P6:GRID-1: every open record walked each day since it was made and formatted four
  // dates per working day. Calls are counted, not time, so the load on the machine does not matter.
  describe('many open records that are a year old', () => {
    const RECORDS = 200;
    const MOST_CALLS_PER_RECORD = 20;

    async function callsPerRecord(run: () => Promise<void>): Promise<number> {
      const spy = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
      await run();
      const calls = spy.mock.calls.length;
      spy.mockRestore();
      return calls / RECORDS;
    }

    it('counts overdue tasks with little work for each', async () => {
      await sql`INSERT INTO tasks (tenant_id, name, status, createdby_id, updatedby_id, created_at)
        SELECT ${tenantId}, 'T' || i, 'todo', ${userId}, ${userId}, now() - interval '365 days'
        FROM generate_series(1, ${RECORDS}::int) i`.execute(db);

      const calls = await callsPerRecord(async () => {
        expect(await new TasksController().countSlaBreaches(auth)).toBe(RECORDS);
      });
      expect(calls).toBeLessThan(MOST_CALLS_PER_RECORD);
    });

    it('counts overdue emails with little work for each', async () => {
      await sql`INSERT INTO emails
          (tenant_id, campaign_id, folder_id, from_email, subject, status, createdby_id, updatedby_id, created_at)
        SELECT ${tenantId}, ${campaignId}, ${INBOX}, 's' || i || '@example.com', 'S', 'open', ${userId}, ${userId},
          now() - interval '365 days'
        FROM generate_series(1, ${RECORDS}::int) i`.execute(db);

      const calls = await callsPerRecord(async () => {
        const stats = await new DashboardController().getStats(auth);
        expect(stats.unassignedEmailSlaBreaches).toBe(RECORDS);
      });
      expect(calls).toBeLessThan(MOST_CALLS_PER_RECORD);
    });
  });
});
