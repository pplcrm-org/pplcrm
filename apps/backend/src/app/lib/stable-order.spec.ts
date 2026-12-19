import type { KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, Transaction } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { AuthUsersRepo } from '../modules/auth/repositories/authusers.repo';
import { CompaniesRepo } from '../modules/companies/repositories/companies.repo';
import { DeliveryRequestsRepo } from '../modules/deliveries/repositories/delivery-requests.repo';
import { DonationsRepo } from '../modules/donations/repositories/donations.repo';
import { EventsRepo } from '../modules/events/repositories/events.repo';
import { FilesRepo } from '../modules/files/repositories/files.repo';
import { HouseholdRepo } from '../modules/households/repositories/households.repo';
import { ListsRepo } from '../modules/lists/repositories/lists.repo';
import { NewslettersRepo } from '../modules/newsletters/repositories/newsletters.repo';
import { NotificationsRepo } from '../modules/notifications/repositories/notifications.repo';
import { PersonsRepo } from '../modules/persons/repositories/persons.repo';
import { TagsRepo } from '../modules/tags/repositories/tags.repo';
import { TasksRepo } from '../modules/tasks/repositories/tasks.repo';
import { TeamsRepo } from '../modules/teams/repositories/teams.repo';
import { VolunteerEventsRepo } from '../modules/volunteer-events/repositories/volunteer-events.repo';
import { WebFormsRepo } from '../modules/web-forms/repositories/web-forms.repo';
import { WorkflowEnrollmentsRepo } from '../modules/workflows/repositories/workflow-enrollments.repo';
import { WorkflowsRepo } from '../modules/workflows/repositories/workflows.repo';
import { useTestTransaction } from './test-utils/db-test-isolation';

/**
 * DATA-8: pages are cut with OFFSET, so every paged list query must end its ORDER BY in the primary
 * key. Postgres often returns equal rows in the same order by luck, so reading pages back does not
 * prove the column is there. The first block therefore reads the last sort column out of the query
 * each repository builds; the second block pages through real rows with equal sort values.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: reads Kysely's query tree
type Node = any;

class OrderSpy implements KyselyPlugin {
  /** Name of the last ORDER BY column of every top-level query with a LIMIT. */
  public readonly lastSort: (string | undefined)[] = [];

  public transformQuery(args: PluginTransformQueryArgs) {
    const node: Node = args.node;
    if (node.kind === 'SelectQueryNode' && node.limit) {
      const last: Node = node.orderBy?.items.at(-1);
      this.lastSort.push(last?.orderBy?.column?.column?.name);
    }
    return args.node;
  }

  public async transformResult(args: PluginTransformResultArgs) {
    return args.result;
  }
}

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const EMPTY_TENANT = '1';

describe('paged lists have a total order', () => {
  const ctx = useTestTransaction();

  type Run = (trx: Transaction<Models>, sort: 'none' | 'asc') => Promise<unknown>;
  const page = { startRow: 0, endRow: 10 };
  const grid = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each repository has its own option type
    repo: any,
    colId: string,
    method = 'getAllWithCounts',
  ): Run => {
    return (trx, sort) =>
      repo[method](
        { tenant_id: EMPTY_TENANT, options: sort === 'none' ? page : { ...page, sortModel: [{ colId, sort }] } },
        trx,
      );
  };

  const lists: [string, Run][] = [
    ['people', grid(new PersonsRepo(), 'last_name', 'getAllWithAddress')],
    ['households', grid(new HouseholdRepo(), 'city', 'getAllWithPeopleCount')],
    ['companies', grid(new CompaniesRepo(), 'name')],
    ['tags', grid(new TagsRepo(), 'use_count_people')],
    ['lists', grid(new ListsRepo(), 'list_size')],
    ['teams', grid(new TeamsRepo(), 'volunteer_count')],
    ['users', grid(new AuthUsersRepo(), 'role')],
    ['newsletters', grid(new NewslettersRepo(), 'status')],
    ['events', grid(new EventsRepo(), 'name')],
    ['volunteer events', grid(new VolunteerEventsRepo(), 'name')],
    ['forms', grid(new WebFormsRepo(), 'status')],
    ['automations', grid(new WorkflowsRepo(), 'status')],
    ['donations', grid(new DonationsRepo(), 'amount')],
    ['delivery requests', grid(new DeliveryRequestsRepo(), 'status')],
    ['files', grid(new FilesRepo(), 'filename')],
    // The base class's list, which the remaining tables use.
    ['base list', grid(new TasksRepo(), 'status', 'getAll')],
    [
      'tasks',
      (trx, sort) =>
        new TasksRepo().getAllExcludingArchivedWithCount(
          EMPTY_TENANT,
          sort === 'none' ? page : { ...page, sortModel: [{ colId: 'priority', sort }] },
          trx,
        ),
    ],
    [
      'automation enrolments',
      (trx) =>
        new WorkflowEnrollmentsRepo().getEnrollmentsWithPersonDetails(
          { tenant_id: EMPTY_TENANT, workflow_id: '1', options: page },
          trx,
        ),
    ],
    ['notifications', (trx) => new NotificationsRepo().getLatestForUser(EMPTY_TENANT, '1', 10, 10, trx)],
  ];

  it.each(lists)('%s: the last sort column is the id, sorted or not', async (_label, run) => {
    for (const sort of ['none', 'asc'] as const) {
      const spy = new OrderSpy();
      await run(ctx.trx.withPlugin(spy), sort);
      expect(spy.lastSort.length, sort).toBeGreaterThan(0);
      expect(new Set(spy.lastSort), sort).toEqual(new Set(['id']));
    }
  });

  describe('paging through rows with equal sort values', () => {
    const ROWS = 25;
    const PAGE = 10;
    let tenantId: string;
    const ids: Record<'people' | 'households', string[]> = { people: [], households: [] };

    beforeEach(async () => {
      tenantId = rand();
      const userId = rand();
      await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Stable order' }).execute();
      await ctx.trx
        .insertInto('authusers')
        .values({
          id: userId,
          tenant_id: tenantId,
          email: `stable-${userId}@example.com`,
          password: 'password',
          first_name: 'Stable',
          last_name: 'Order',
          verified: true,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
      const households = await ctx.trx
        .insertInto('households')
        .values(Array.from({ length: ROWS }, () => ({ ...audit, city: 'Same City' })))
        .returning('id')
        .execute();
      ids.households = households.map((r) => String(r.id));
      const people = await ctx.trx
        .insertInto('persons')
        .values(
          ids.households.map((household_id, i) => ({
            ...audit,
            household_id,
            first_name: `P${i}`,
            last_name: 'Same Name',
          })),
        )
        .returning('id')
        .execute();
      ids.people = people.map((r) => String(r.id));
      // Tagged rows go through the GROUP BY with more than one joined row each.
      for (const name of ['one', 'two']) {
        const tag = await ctx.trx
          .insertInto('tags')
          .values({ ...audit, name })
          .returning('id')
          .executeTakeFirstOrThrow();
        await ctx.trx
          .insertInto('map_peoples_tags')
          .values(ids.people.slice(5, 15).map((person_id) => ({ ...audit, person_id, tag_id: tag.id })))
          .execute();
      }
    });

    it.each([
      ['people', 'last_name', 'asc'],
      ['people', 'last_name', 'desc'],
      ['people', null, null],
      ['households', 'city', 'asc'],
      ['households', 'city', 'desc'],
      ['households', null, null],
    ] as const)('returns every row of %s exactly once (sort: %s %s)', async (kind, colId, sort) => {
      const seen: string[] = [];
      for (let startRow = 0; startRow < ROWS; startRow += PAGE) {
        const options = {
          startRow,
          endRow: startRow + PAGE,
          ...(colId ? { sortModel: [{ colId, sort }] } : {}),
        };
        const { rows } =
          kind === 'people'
            ? await new PersonsRepo().getAllWithAddress({ tenant_id: tenantId, options }, ctx.trx)
            : await new HouseholdRepo().getAllWithPeopleCount({ tenant_id: tenantId, options }, ctx.trx);
        seen.push(...rows.map((r) => String(r['id'])));
      }
      expect(seen).toHaveLength(ROWS);
      expect([...seen].sort()).toEqual([...ids[kind]].sort());
    });
  });
});
