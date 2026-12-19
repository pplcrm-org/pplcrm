import type {
  AddListType,
  IAuthKeyPayload,
  UpdateListType,
  getAllOptionsType,
} from '../../../../../../libs/common/src';
import { getAllOptions } from '../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';

import { BaseController } from '../../lib/base.controller';
import type { QueryParams } from '../../lib/base.repo';
import { FULL_SCAN_BATCH_SIZE } from '../../lib/paging';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { LONG_STATEMENT_TIMEOUT_MS, extendStatementTimeout, withStatementTimeout } from '../../lib/statement-timeout';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { HouseholdsController } from '../households/controller';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { PersonsController } from '../persons/controller';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { ListsRepo } from './repositories/lists.repo';
import { MapListsHouseholdsRepo } from './repositories/map-lists-households.repo';
import { MapListsPersonsRepo } from './repositories/map-lists-persons.repo';
import { ensureSystemLists, queueSystemListRefreshes } from './system-lists';
import type { OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';

/**
 * How many person ids ride in one queued `trigger_list_joined` job. One job per chunk keeps a
 * single jsonb payload small and bounds how much work one job does: a 100,000-member list becomes
 * 200 job rows rather than one job holding every id.
 */
const LIST_JOINED_TRIGGER_CHUNK_SIZE = 500;

/**
 * The live membership of a list at the moment of the call.
 *
 * - Smart lists (`is_dynamic = true`) re-run their stored `definition` against
 *   the tenant's people/households and return whoever matches *right now*.
 * - Static lists read the fixed snapshot saved in `map_lists_persons` /
 *   `map_lists_households` at creation time.
 *
 * Exported for downstream consumers that need "who is in this list today":
 * canvassing turf cutting (§13, universe = a smart list), automations
 * (§16, List-joined trigger), and CSV import add-to-static-list (§17).
 */
export interface ListCurrentMembers {
  object: 'people' | 'households';
  ids: string[];
  count: number;
}

/** One thing that references a list (drives "LAST USED IN" and delete confirms). */
export interface ListConsumer {
  id: string;
  name: string;
  kind: 'newsletter' | 'form' | 'team';
}

/**
 * Everything that references a list, grouped by kind. A caller limited to one campaign gets no name
 * for what other campaigns use it in, only `other_campaign_count`. `total` counts everything, so
 * `total === 0` always means the list really is unused.
 */
export interface ListConsumers {
  newsletters: ListConsumer[];
  forms: ListConsumer[];
  teams: ListConsumer[];
  other_campaign_count: number;
  total: number;
}

/** The subset of a list row this module reasons about (narrowed from the DB row). */
interface ListShape {
  id: string;
  object: 'people' | 'households';
  is_dynamic: boolean;
  definition: getAllOptionsType | null;
  campaign_id: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Narrow a raw list row (or the resolved controller shape) to the fields this
 * module needs, parsing the stored JSONB `definition` through its Zod schema
 * rather than casting it — so a malformed definition surfaces as `null`, not a
 * runtime blow-up deeper in the query pipeline.
 */
function toListShape(row: unknown): ListShape | null {
  if (!isRecord(row)) return null;
  const object = row['object'];
  if (object !== 'people' && object !== 'households') return null;
  const parsed = getAllOptions.safeParse(row['definition'] ?? undefined);
  const campaignId = row['campaign_id'];
  return {
    id: String(row['id']),
    object,
    is_dynamic: row['is_dynamic'] === true,
    definition: parsed.success ? (parsed.data ?? null) : null,
    campaign_id: campaignId == null ? null : String(campaignId),
  };
}

/**
 * Run a list's rules in the campaign context the list belongs to (§15).
 *
 * Rules can reach campaign-scoped facts — subscription status, support level,
 * voting status — and those joins resolve against `options.campaignId`. Without
 * this the built-in "All Subscribers" list (and any user rule on a
 * campaign-scoped field) would silently match nothing, because the repo falls
 * back to campaign '0'. A definition that already carries a campaignId keeps it.
 */
function scopedDefinition(definition: getAllOptionsType, campaign_id: string | null | undefined): getAllOptionsType {
  if (!campaign_id) return definition;
  return { ...(definition ?? {}), campaignId: (definition ?? {})?.campaignId ?? String(campaign_id) };
}

export class ListsController extends BaseController<'lists', ListsRepo> {
  private campaignsRepo = new CampaignsRepo();
  private householdsController = new HouseholdsController();
  private householdsRepo = new HouseholdRepo();
  private mapListsHouseholdsRepo = new MapListsHouseholdsRepo();
  private mapListsPersonsRepo = new MapListsPersonsRepo();
  private personsController = new PersonsController();
  private personsRepo = new PersonsRepo();

  constructor() {
    super(new ListsRepo());
  }

  /**
   * Every person id a set of list rules matches right now, read in batches.
   *
   * A list's membership is not a page of results, it is the whole result. The persons query caps
   * an ordinary request at 5000 rows so that no client can ask for a whole table in one call, and
   * that cap was silently cutting smart-list membership off at 5000 people. A list truncated that
   * way and then used as a newsletter's EXCLUDE list stopped excluding everyone past row 5000, so
   * the send reached people who had unsubscribed.
   *
   * This walks the same query in primary-key batches through the repository's backend-only
   * full-scan argument, keeping only the ids, so peak memory is one batch of wide joined rows
   * rather than the whole table. It calls the persons repository rather than PersonsController on
   * purpose: the controller is the surface the tRPC router calls, and the full-scan argument must
   * not exist there, where client-supplied input could reach it.
   */
  private async scanMatchingPersonIds(tenant_id: string, definition: getAllOptionsType): Promise<string[]> {
    const { tags, ...queryParams } = definition || {};
    const options = queryParams as QueryParams<'persons' | 'households' | 'tags' | 'map_peoples_tags'>;
    const ids: string[] = [];
    let afterId: string | null = null;

    for (;;) {
      // One short transaction per batch, only to carry the longer time limit.
      const fullScan = { afterId };
      const batch = await withStatementTimeout(this.personsRepo.db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
        this.personsRepo.getAllWithAddress({ tenant_id, options, tags, fullScan }, trx),
      );
      for (const row of batch.rows) ids.push(String(row['id']));
      if (batch.rows.length < FULL_SCAN_BATCH_SIZE) return ids;
      const lastId = ids[ids.length - 1] ?? '';
      // The cursor has to move or the next batch repeats this one for ever. It always does move —
      // the scan orders by id and asks for ids strictly greater than the cursor — so this is a
      // termination guarantee, not a case that happens.
      if (lastId === '' || lastId === afterId) return ids;
      afterId = lastId;
    }
  }

  /** Every household id a set of list rules matches right now. See `scanMatchingPersonIds`. */
  private async scanMatchingHouseholdIds(tenant_id: string, definition: getAllOptionsType): Promise<string[]> {
    const { tags, ...queryParams } = definition || {};
    const options = queryParams as QueryParams<'households' | 'tags' | 'map_households_tags' | 'persons'>;
    const ids: string[] = [];
    let afterId: string | null = null;

    for (;;) {
      const fullScan = { afterId };
      const batch = await withStatementTimeout(this.householdsRepo.db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
        this.householdsRepo.getAllWithPeopleCount({ tenant_id, options, tags, fullScan }, trx),
      );
      for (const row of batch.rows) ids.push(String(row['id']));
      if (batch.rows.length < FULL_SCAN_BATCH_SIZE) return ids;
      const lastId = ids[ids.length - 1] ?? '';
      if (lastId === '' || lastId === afterId) return ids;
      afterId = lastId;
    }
  }

  /**
   * The Lists read path. Creates any missing built-in lists for the context
   * being read first (§8) — that is what guarantees "All Subscribers" and "All
   * Volunteers" are there for tenants that predate the feature, for campaigns
   * created later, and after a tenant exits demo mode. It is a no-op insert on
   * every call after the first.
   *
   * A failure to seed must not blank the page, so it is logged and swallowed;
   * the user's own lists still load.
   */
  public async getAllForContext(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    try {
      // Archived campaigns are read-only history (§15) — resolveForWrite would
      // reject them, so skip seeding rather than log a failure on every read.
      const campaign_id = await this.resolveSeedableCampaign(auth.tenant_id, options?.campaignId);
      if (campaign_id) {
        const inserted = await ensureSystemLists({ tenant_id: auth.tenant_id, campaign_id, user_id: auth.user_id });
        if (inserted > 0) {
          await queueSystemListRefreshes({ tenant_id: auth.tenant_id, campaign_id, user_id: auth.user_id });
        }
      }
    } catch (err) {
      logger.error({ err }, 'Failed to ensure the built-in lists exist');
    }
    return this.getAllWithCounts(auth.tenant_id, options);
  }

  /** The active (non-archived) campaign to seed built-ins into, or null. */
  private async resolveSeedableCampaign(tenant_id: string, campaign_id?: string): Promise<string | null> {
    const row = await this.getRepo()
      .db.selectFrom('campaigns')
      .select(['id', 'status'])
      .where('tenant_id', '=', tenant_id)
      .$if(!!campaign_id, (qb) => qb.where('id', '=', campaign_id as string))
      .$if(!campaign_id, (qb) => qb.where('kind', '=', 'office'))
      .executeTakeFirst();
    if (!row || row.status === 'archived') return null;
    return String(row.id);
  }

  public async addList(payload: AddListType, auth: IAuthKeyPayload) {
    // Enforce unique list names per tenant. This check is the friendly path; two concurrent
    // creates can both pass it, so uq_lists_tenant_campaign_name is the real guarantee and the
    // 23505 below turns the loser of that race into the same CONFLICT rather than a 500.
    // Someone limited to one campaign is checked against that campaign's lists only (§15): they
    // cannot see another campaign's list of the same name, and the index allows it.
    const pin = pinnedCampaignId();
    const existing = await this.getRepo()
      .db.selectFrom('lists')
      .select('id')
      .where('tenant_id', '=', auth.tenant_id)
      .where('name', '=', payload.name)
      .$if(pin !== null, (qb) => qb.where('campaign_id', '=', pin))
      .executeTakeFirst();
    if (existing) throw new TRPCError({ code: 'CONFLICT', message: 'A list with this name already exists.' });

    const row = {
      name: payload.name,
      description: payload.description,
      object: payload.object,
      is_dynamic: payload.is_dynamic ?? false,
      definition: payload.definition ?? null,
      tenant_id: auth.tenant_id,
      // The context this segment belongs to (§15); defaults to the office.
      campaign_id: await this.campaignsRepo.resolveForWrite({
        tenant_id: auth.tenant_id,
        campaign_id: payload.campaign_id,
      }),
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
      status: (payload.is_dynamic ?? false) ? 'refreshing' : 'idle',
    };

    // A static list's membership is resolved BEFORE the write transaction opens: the rule scan is
    // a long read, and holding a transaction open across it would pin a connection for its whole
    // duration. Same ordering as executeListRefresh below.
    const explicitMemberIds = (payload.member_ids ?? []).map(String);
    let memberIds: string[] = [];
    if (!row.is_dynamic) {
      if (explicitMemberIds.length) {
        memberIds = explicitMemberIds;
      } else if (payload.definition) {
        const definition = scopedDefinition(payload.definition as getAllOptionsType, row.campaign_id);
        // The snapshot a static list is created with must be everyone the rules match, not the
        // first page of them — same reason the refresh below scans.
        memberIds =
          payload.object === 'people'
            ? await this.scanMatchingPersonIds(auth.tenant_id, definition)
            : await this.scanMatchingHouseholdIds(auth.tenant_id, definition);
      }
    }

    let list: Awaited<ReturnType<typeof this.add>>;
    try {
      // The list row, its membership rows, and the jobs the creation queues all commit together.
      // Written unwrapped, the list row committed first and a membership insert that failed (a
      // large tenant blowing Postgres's 65535-bind-parameter cap in one statement) left an empty
      // list behind whose name was now taken — so the retry could not even reuse the name.
      list = await this.getRepo()
        .transaction()
        .execute(async (trx) => {
          const created = await this.add(row as OperationDataType<'lists', 'insert'>, trx);

          // For dynamic lists, trigger an immediate initial refresh via background job
          if (row.is_dynamic) {
            await trx
              .insertInto('background_jobs')
              .values({
                tenant_id: auth.tenant_id,
                queue: 'default',
                status: 'pending',
                payload: JSON.stringify({
                  type: 'refresh_list',
                  list_id: created.id,
                  tenant_id: auth.tenant_id,
                  user_id: auth.user_id,
                }),
                run_at: new Date(),
              })
              .execute();
            return created;
          }

          if (memberIds.length === 0) return created;

          // Chunked inserts, not one multi-row INSERT: past ~13,100 members a single statement
          // exceeds Postgres's 65535-bind-parameter cap and the whole create fails.
          if (payload.object === 'people') {
            const rows = memberIds.map((person_id) => ({
              tenant_id: auth.tenant_id,
              list_id: created.id,
              person_id,
              createdby_id: auth.user_id,
              updatedby_id: auth.user_id,
            }));
            await this.mapListsPersonsRepo.addManyChunked(
              { rows: rows as OperationDataType<'map_lists_persons', 'insert'>[] },
              trx,
            );

            // The `list_joined` automation trigger fires once per new member. Queued, not awaited
            // in the request: a large list meant thousands of sequential trigger evaluations
            // inside the HTTP call. Enqueued in this transaction, so a rollback takes the jobs
            // with it and a commit can never lose them.
            const triggerJobs: OperationDataType<'background_jobs', 'insert'>[] = [];
            for (let i = 0; i < memberIds.length; i += LIST_JOINED_TRIGGER_CHUNK_SIZE) {
              triggerJobs.push({
                tenant_id: auth.tenant_id,
                queue: 'default',
                status: 'pending',
                payload: JSON.stringify({
                  type: 'trigger_list_joined',
                  tenant_id: auth.tenant_id,
                  list_id: created.id,
                  person_ids: memberIds.slice(i, i + LIST_JOINED_TRIGGER_CHUNK_SIZE),
                }),
                run_at: new Date(),
              });
            }
            await trx.insertInto('background_jobs').values(triggerJobs).execute();
          } else {
            const rows = memberIds.map((household_id) => ({
              tenant_id: auth.tenant_id,
              list_id: created.id,
              household_id,
              createdby_id: auth.user_id,
              updatedby_id: auth.user_id,
            }));
            await this.mapListsHouseholdsRepo.addManyChunked(
              { rows: rows as OperationDataType<'map_lists_households', 'insert'>[] },
              trx,
            );
          }

          return created;
        });
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new TRPCError({ code: 'CONFLICT', message: 'A list with this name already exists.' });
      }
      throw err;
    }

    return list;
  }

  public async refreshList(auth: IAuthKeyPayload, id: string): Promise<any> {
    const list = (await super.getOneById({ tenant_id: auth.tenant_id, id })) as any;
    if (!list) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'List not found' });
    }
    if (!list.is_dynamic) {
      return list;
    }

    // Set list status to refreshing
    await this.update({
      tenant_id: auth.tenant_id,
      id,
      row: {
        status: 'refreshing',
        updatedby_id: auth.user_id,
        updated_at: new Date(),
      },
    });

    // Queue background job
    await this.getRepo()
      .db.insertInto('background_jobs')
      .values({
        tenant_id: auth.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'refresh_list',
          list_id: id,
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
        }),
        run_at: new Date(),
      })
      .execute();

    return { ...list, status: 'refreshing' };
  }

  public async executeListRefresh(tenant_id: string, id: string, user_id: string): Promise<any> {
    // No synthetic auth payload is built here any more: membership now resolves through the
    // repository scans below, which take the tenant id directly.
    const list = (await this.getOneById({ tenant_id, id })) as any;
    if (!list) {
      throw new Error(`List ${id} not found`);
    }
    if (!list.is_dynamic) {
      return list;
    }

    const definition = scopedDefinition(list.definition as getAllOptionsType, list.campaign_id);
    if (!definition) {
      // Set back to idle if no definition
      await this.update({
        tenant_id,
        id,
        row: {
          status: 'idle',
          updated_at: new Date(),
          updatedby_id: user_id,
        },
      });
      return list;
    }

    try {
      if (list.object === 'people') {
        // Resolve the new membership BEFORE touching the old one, so a failed
        // rule query can't cost the list its current snapshot. The scan reads
        // every matching row in batches: a refresh wants all of them, and the
        // ordinary query path stops at 5000.
        const memberIds = await this.scanMatchingPersonIds(tenant_id, definition);
        const rows = memberIds.map((person_id) => ({
          tenant_id: tenant_id,
          list_id: list.id,
          person_id,
          createdby_id: user_id,
          updatedby_id: user_id,
        }));

        // Swap the membership atomically. Run unwrapped, the delete committed
        // first and a failing insert (e.g. a big tenant blowing Postgres's
        // 65535-bind-parameter cap in one statement) left the list EMPTY — a
        // newsletter using it as an exclude list then mailed unsubscribed
        // people. The chunked insert keeps each statement under the cap; the
        // transaction makes any failure leave the previous membership intact.
        await this.mapListsPersonsRepo.transaction().execute(async (trx) => {
          await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);
          await trx
            .deleteFrom('map_lists_persons')
            .where('tenant_id', '=', tenant_id)
            .where('list_id', '=', id)
            .execute();
          if (rows.length) {
            await this.mapListsPersonsRepo.addManyChunked(
              { rows: rows as OperationDataType<'map_lists_persons', 'insert'>[] },
              trx,
            );
          }
        });
      } else if (list.object === 'households') {
        // Same shape as the people branch: resolve first, then swap atomically.
        const memberIds = await this.scanMatchingHouseholdIds(tenant_id, definition);
        const rows = memberIds.map((household_id) => ({
          tenant_id: tenant_id,
          list_id: list.id,
          household_id,
          createdby_id: user_id,
          updatedby_id: user_id,
        }));

        await this.mapListsHouseholdsRepo.transaction().execute(async (trx) => {
          await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);
          await trx
            .deleteFrom('map_lists_households')
            .where('tenant_id', '=', tenant_id)
            .where('list_id', '=', id)
            .execute();
          if (rows.length) {
            await this.mapListsHouseholdsRepo.addManyChunked(
              { rows: rows as OperationDataType<'map_lists_households', 'insert'>[] },
              trx,
            );
          }
        });
      }

      // Update refreshed timestamp and status back to idle
      const updated = await this.update({
        tenant_id,
        id,
        row: {
          status: 'idle',
          last_refreshed_at: new Date(),
          updated_at: new Date(),
          updatedby_id: user_id,
        },
      });

      return updated;
    } catch (error) {
      // Set status to failed
      await this.update({
        tenant_id,
        id,
        row: {
          status: 'failed',
          updated_at: new Date(),
          updatedby_id: user_id,
        },
      });
      throw error;
    }
  }

  public async getListStats(auth: IAuthKeyPayload, id: string): Promise<any> {
    const list = (await this.getOneById({ tenant_id: auth.tenant_id, id })) as any;
    if (!list) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'List not found' });
    }

    // Sent newsletters that targeted this list — an indexed join on
    // map_newsletters_lists (FK-backed), instead of the old fetch-everything
    // JS filter over the legacy JSONB target_lists document.
    // Campaigns §15 — a caller limited to one campaign gets that campaign's newsletters, and
    // averages computed from those alone.
    const pin = pinnedCampaignId();
    const targetedNewsletters = await this.getRepo()
      .db.selectFrom('newsletters')
      .innerJoin('map_newsletters_lists', 'map_newsletters_lists.newsletter_id', 'newsletters.id')
      .selectAll('newsletters')
      .where('newsletters.tenant_id', '=', auth.tenant_id)
      .where('newsletters.status', '=', 'sent')
      .where('map_newsletters_lists.tenant_id', '=', auth.tenant_id)
      .where('map_newsletters_lists.list_id', '=', id)
      .where('map_newsletters_lists.mode', '=', 'include')
      .$if(pin !== null, (qb) => qb.where('newsletters.campaign_id', '=', pin))
      .execute();

    // Compute aggregated metrics
    const totalNewsletters = targetedNewsletters.length;
    let totalDelivered = 0;
    let totalOpens = 0;
    let totalClicks = 0;

    for (const n of targetedNewsletters) {
      totalDelivered += Number(n.delivered_count ?? 0);
      totalOpens += Number(n.unique_opens ?? 0);
      totalClicks += Number(n.unique_clicks ?? 0);
    }

    const avgOpenRate = totalDelivered > 0 ? (totalOpens / totalDelivered) * 100 : 0;
    const avgClickRate = totalDelivered > 0 ? (totalClicks / totalDelivered) * 100 : 0;

    return {
      totalNewsletters,
      totalDelivered,
      avgOpenRate,
      avgClickRate,
      newsletters: targetedNewsletters.map((n) => ({
        id: n.id,
        name: n.name,
        subject: n.subject,
        send_date: n.send_date,
        total_recipients: n.total_recipients,
        delivered_count: n.delivered_count,
        open_rate: n.open_rate,
        click_rate: n.click_rate,
      })),
    };
  }

  public getHouseholdsByListId(auth: IAuthKeyPayload, list_id: string) {
    return this.getRepo().getHouseholdsByListId({ tenant_id: auth.tenant_id, list_id });
  }

  public getPersonsByListId(auth: IAuthKeyPayload, list_id: string) {
    return this.getRepo().getPersonsByListId({ tenant_id: auth.tenant_id, list_id });
  }

  public async getMemberCount(auth: IAuthKeyPayload, id: string): Promise<number> {
    const list = (await this.getOneById({ tenant_id: auth.tenant_id, id })) as any;
    if (!list) return 0;
    if (list.is_dynamic && list.definition) {
      const opts = {
        ...scopedDefinition(list.definition as getAllOptionsType, list.campaign_id),
        startRow: 0,
        endRow: 0,
      };
      if (list.object === 'people') {
        const data = await this.personsController.getAllWithAddress(auth, opts);
        return data.count;
      } else {
        const data = await this.householdsController.getAllWithPeopleCount(auth, opts);
        return data.count;
      }
    } else {
      if (list.object === 'people') {
        const result = await this.mapListsPersonsRepo.db
          .selectFrom('map_lists_persons')
          .select(({ fn }) => fn.countAll().as('count'))
          .where('tenant_id', '=', auth.tenant_id)
          .where('list_id', '=', id)
          .executeTakeFirst();
        return Number(result?.count ?? 0);
      } else {
        const result = await this.mapListsHouseholdsRepo.db
          .selectFrom('map_lists_households')
          .select(({ fn }) => fn.countAll().as('count'))
          .where('tenant_id', '=', auth.tenant_id)
          .where('list_id', '=', id)
          .executeTakeFirst();
        return Number(result?.count ?? 0);
      }
    }
  }

  /**
   * The live membership of a list, resolved the way §8 defines each type:
   * smart lists re-run their stored definition; static lists read the saved
   * snapshot. Reusable by turf cutting (§13), automations (§16) and CSV import
   * (§17) — anything that needs "who is in this list today".
   */
  public async getCurrentMembers(auth: IAuthKeyPayload, id: string): Promise<ListCurrentMembers> {
    const raw = await this.getOneById({ tenant_id: auth.tenant_id, id });
    const list = toListShape(raw);
    if (!list) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'List not found' });
    }

    // Smart list: re-run the definition against live data.
    if (list.is_dynamic && list.definition) {
      const definition = scopedDefinition(list.definition, list.campaign_id);
      // Scanned, not paged. Turf cutting (§13), automations (§16) and CSV import (§17) all read
      // this as "the whole list"; a 5000-row slice would silently drop everyone past it. The
      // static branch below has always returned every saved row, so this matches it.
      if (list.object === 'people') {
        const ids = await this.scanMatchingPersonIds(auth.tenant_id, definition);
        return { object: 'people', ids, count: ids.length };
      }
      const ids = await this.scanMatchingHouseholdIds(auth.tenant_id, definition);
      return { object: 'households', ids, count: ids.length };
    }

    // Static list (or smart with no definition): read the saved snapshot.
    if (list.object === 'people') {
      const rows = await this.mapListsPersonsRepo.db
        .selectFrom('map_lists_persons')
        .select('person_id')
        .where('tenant_id', '=', auth.tenant_id)
        .where('list_id', '=', id)
        .execute();
      const ids = rows.map((r) => String(r.person_id));
      return { object: 'people', ids, count: ids.length };
    }
    const rows = await this.mapListsHouseholdsRepo.db
      .selectFrom('map_lists_households')
      .select('household_id')
      .where('tenant_id', '=', auth.tenant_id)
      .where('list_id', '=', id)
      .execute();
    const ids = rows.map((r) => String(r.household_id));
    return { object: 'households', ids, count: ids.length };
  }

  /**
   * Everything that references a list — newsletters, forms and teams/turfs.
   * Drives the "LAST USED IN" column and the delete-confirm body, which must
   * name a list's consumers before it can be removed (§8).
   */
  public async getConsumers(auth: IAuthKeyPayload, id: string): Promise<ListConsumers> {
    const tenant_id = auth.tenant_id;
    await this.getRepo().assertWithinPin({ tenant_id, ids: [id] });

    // Newsletters, forms and teams each link to lists through their own
    // FK-backed junction table (the source of truth after the schema
    // remediation). Every arm is tenant-scoped on the junction row.
    const newsletterRows = await this.getRepo()
      .db.selectFrom('newsletters')
      .innerJoin('map_newsletters_lists', 'map_newsletters_lists.newsletter_id', 'newsletters.id')
      .select(['newsletters.id as id', 'newsletters.name as name', 'newsletters.campaign_id as campaign_id'])
      .where('map_newsletters_lists.tenant_id', '=', tenant_id)
      .where('map_newsletters_lists.list_id', '=', id)
      .execute();

    const formRows = await this.getRepo()
      .db.selectFrom('web_forms')
      .innerJoin('map_web_forms_lists', 'map_web_forms_lists.web_form_id', 'web_forms.id')
      .select(['web_forms.id as id', 'web_forms.name as name', 'web_forms.campaign_id as campaign_id'])
      .where('map_web_forms_lists.tenant_id', '=', tenant_id)
      .where('map_web_forms_lists.list_id', '=', id)
      .execute();

    const teamRows = await this.getRepo()
      .db.selectFrom('teams')
      .innerJoin('map_teams_lists', 'map_teams_lists.team_id', 'teams.id')
      .select(['teams.id as id', 'teams.name as name'])
      .where('map_teams_lists.tenant_id', '=', tenant_id)
      .where('map_teams_lists.list_id', '=', id)
      .execute();

    // Teams belong to the whole workspace, so only newsletters and forms can be another campaign's.
    const pin = pinnedCampaignId();
    const isVisible = (r: { campaign_id: unknown }): boolean => pin === null || String(r.campaign_id) === pin;
    const total = newsletterRows.length + formRows.length + teamRows.length;

    const newsletters: ListConsumer[] = newsletterRows.filter(isVisible).map((r) => ({
      id: String(r.id),
      name: r.name,
      kind: 'newsletter' as const,
    }));
    const forms: ListConsumer[] = formRows
      .filter(isVisible)
      .map((r) => ({ id: String(r.id), name: r.name, kind: 'form' as const }));
    const teams: ListConsumer[] = teamRows.map((r) => ({ id: String(r.id), name: r.name, kind: 'team' as const }));

    return {
      newsletters,
      forms,
      teams,
      other_campaign_count: total - newsletters.length - forms.length - teams.length,
      total,
    };
  }

  public async updateList(id: string, row: UpdateListType, auth: IAuthKeyPayload) {
    await this.getRepo().assertWithinPin({ tenant_id: auth.tenant_id, ids: [id] });
    // Built-ins (§8) own their name and their rules — those are what make them
    // recognisable and re-creatable. The description stays editable.
    const existing = await this.getRepo()
      .db.selectFrom('lists')
      .select(['name', 'system_key'])
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', id)
      .executeTakeFirst();
    if (existing?.system_key) {
      const changesIdentity =
        (row.name !== undefined && row.name !== existing.name) ||
        row.object !== undefined ||
        row.is_dynamic !== undefined ||
        row.definition !== undefined;
      if (changesIdentity) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: `“${existing.name}” is a built-in list — its name and rules are fixed. You can still edit its description.`,
        });
      }
    }

    const rowWithUpdatedBy = {
      ...row,
      updatedby_id: auth.user_id,
    };
    const result = await this.update({
      tenant_id: auth.tenant_id,
      id,
      row: rowWithUpdatedBy as OperationDataType<'lists', 'update'>,
    });

    // If the list is dynamic and definition or dynamics was updated, queue a refresh job
    const list = (await this.getOneById({ tenant_id: auth.tenant_id, id })) as any;
    if (list && list.is_dynamic && (row.definition !== undefined || row.is_dynamic === true)) {
      // Update status to refreshing
      await this.update({
        tenant_id: auth.tenant_id,
        id,
        row: {
          status: 'refreshing',
          updatedby_id: auth.user_id,
          updated_at: new Date(),
        },
      });

      await this.getRepo()
        .db.insertInto('background_jobs')
        .values({
          tenant_id: auth.tenant_id,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({
            type: 'refresh_list',
            list_id: id,
            tenant_id: auth.tenant_id,
            user_id: auth.user_id,
          }),
          run_at: new Date(),
        })
        .execute();
    }

    return result;
  }

  /**
   * The built-in lists (§8) are product-owned: they can't be deleted, here or
   * in bulk. FORBIDDEN, not UNAUTHORIZED — this is a permission on the row, not
   * a session failure (throwing UNAUTHORIZED would sign the user out).
   */
  private async assertDeletable(tenant_id: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    // The deletes below are hand-written, so the campaign check is made here, before any of them.
    await this.getRepo().assertWithinPin({ tenant_id, ids });
    const systemRows = await this.getRepo()
      .db.selectFrom('lists')
      .select(['name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', 'in', ids)
      .where('system_key', 'is not', null)
      .execute();
    if (!systemRows.length) return;
    const names = systemRows.map((r) => `“${r.name}”`).join(', ');
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        systemRows.length === 1
          ? `${names} is a built-in list and can't be deleted. It keeps itself up to date.`
          : `${names} are built-in lists and can't be deleted. They keep themselves up to date.`,
    });
  }

  /**
   * Deleting a list is a three-table write: its person memberships, its household memberships,
   * and the list row itself. Run unwrapped, a failure between steps left membership rows pointing
   * at a list that no longer exists, or stripped a list's members while leaving the list. One
   * transaction makes it all-or-nothing.
   */
  private async deleteListsWithMemberships(tenant_id: string, ids: string[]): Promise<boolean> {
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await trx
          .deleteFrom('map_lists_persons')
          .where('tenant_id', '=', tenant_id)
          .where('list_id', 'in', ids)
          .execute();

        await trx
          .deleteFrom('map_lists_households')
          .where('tenant_id', '=', tenant_id)
          .where('list_id', 'in', ids)
          .execute();

        const result = await trx
          .deleteFrom('lists')
          .where('tenant_id', '=', tenant_id)
          .where('id', 'in', ids)
          .execute();

        return result.some((r) => Number(r.numDeletedRows ?? 0) > 0);
      });
  }

  public override async delete(tenant_id: string, idToDelete: string, userId?: string) {
    await this.assertDeletable(tenant_id, [idToDelete]);

    const deleted = await this.deleteListsWithMemberships(tenant_id, [idToDelete]);

    // Activity logging stays outside the transaction and best-effort, matching BaseController:
    // a failed audit write must not roll back a delete the user already saw succeed.
    if (userId != null) {
      try {
        await this.userActivity.log({
          tenant_id,
          user_id: String(userId),
          activity: 'delete',
          entity: 'lists',
          entity_id: String(idToDelete),
          quantity: 1,
          metadata: { id: idToDelete },
        });
      } catch (e) {
        logger.error({ err: e }, 'Failed to log list delete activity');
      }
    }

    return deleted;
  }

  public override async deleteMany(tenant_id: string, idsToDelete: string[]) {
    if (idsToDelete.length === 0) return false;
    await this.assertDeletable(tenant_id, idsToDelete);

    return this.deleteListsWithMemberships(tenant_id, idsToDelete);
  }

  public override async getOneById(input: { tenant_id: string; id: string }) {
    const list = (await super.getOneById(input)) as any;
    if (list && list.is_dynamic) {
      const oneDayAgo = new Date(Date.now() - 24 * 3600 * 1000);
      if (!list.last_refreshed_at || new Date(list.last_refreshed_at) < oneDayAgo) {
        if (list.status !== 'refreshing') {
          // Lazily trigger refresh in background
          const mockAuth: IAuthKeyPayload = {
            tenant_id: input.tenant_id,
            user_id: list.createdby_id,
            name: 'System Worker',
            session_id: 'lazy-refresh',
          };
          const promise = this.refreshList(mockAuth, input.id).catch((err) =>
            logger.error({ err }, `Failed to lazily queue refresh for list ${input.id}`),
          );
          (this as any)._lastLazyRefreshPromise = promise;
        }
      }
    }
    if (!list) return list;
    return this.resolveCreatorAndUpdater(input.tenant_id, list);
  }
}
