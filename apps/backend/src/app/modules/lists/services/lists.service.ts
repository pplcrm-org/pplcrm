import type { Transaction } from 'kysely';

import type {
  AddListType,
  ChangeListMembersType,
  IAuthKeyPayload,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';
import { getAllOptions, hasUnfinishedRule } from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

import { BadRequestError, ConflictError, NotFoundError } from '../../../errors/app-errors';
import { toTRPCError } from '../../../errors/to-trpc-errors';
import { BaseController } from '../../../lib/base.controller';
import type { QueryParams } from '../../../lib/base.repo';
import { shortName } from '../../../lib/newsletter-audience';
import { FULL_SCAN_BATCH_SIZE } from '../../../lib/paging';
import {
  LONG_STATEMENT_TIMEOUT_MS,
  extendStatementTimeout,
  withStatementTimeout,
} from '../../../lib/statement-timeout';
import {
  ISSUE_RULE_FIELDS,
  TAG_RULE_FIELDS,
  isJsonObject,
  normalizeLabelName,
  rewriteLabelRules,
} from '../../../lib/tag-rules';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { logger } from '../../../logger';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { PersonsRepo } from '../../persons/repositories/persons.repo';
import { ListRelatedRecordsRepo } from '../repositories/list-related-records.repo';
import { ListsRepo } from '../repositories/lists.repo';
import { MapListsHouseholdsRepo } from '../repositories/map-lists-households.repo';
import { MapListsPersonsRepo } from '../repositories/map-lists-persons.repo';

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

/** The subset of a list row this module reasons about (narrowed from the DB row). */
interface ListShape {
  id: string;
  name: string;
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
    name: String(row['name'] ?? ''),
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
export function scopedDefinition(
  definition: getAllOptionsType,
  campaign_id: string | null | undefined,
): getAllOptionsType {
  const rules = withoutDuplicateTags(definition);
  if (!campaign_id) return rules;
  return { ...(rules ?? {}), campaignId: rules?.campaignId ?? String(campaign_id) };
}

/**
 * Drops `tags` from a definition that has a rule tree. The New list page used to put the value of
 * every "is" rule there, whatever its field, so "Volunteer status is Active" also required a tag
 * named "active" and the list had no members. The tree already holds the real tag rules. A
 * definition with `tags` and no rules keeps them.
 */
function withoutDuplicateTags(definition: getAllOptionsType): getAllOptionsType {
  if (!definition?.tags) return definition;
  // The same tree the grid queries read.
  if (!hasRule(definition.advancedFilterModel || definition.filterModel?.['tags_expression'])) return definition;
  const { tags: _tags, ...rest } = definition;
  return rest;
}

/**
 * A list's rules with every tag and issue name spelled as `tags.name` stores it. Somebody can type a
 * name with capital letters or spaces around it. The rule ignores the capital letters, but a rule
 * with a space at the end matches nobody.
 */
export function withStoredLabelNames<T extends object>(definition: T): T {
  const copy = structuredClone(definition);
  const fields = [...TAG_RULE_FIELDS, ...ISSUE_RULE_FIELDS];
  if (isJsonObject(copy)) rewriteLabelRules(copy, fields, normalizeLabelName);
  return copy;
}

/** Whether a rule group holds at least one rule, at any depth. */
function hasRule(group: unknown): boolean {
  if (!isRecord(group) || !Array.isArray(group['rules'])) return false;
  return group['rules'].some((node: unknown) => isRecord(node) && (typeof node['field'] === 'string' || hasRule(node)));
}

/**
 * The generic record operations `ListsController` inherits from `BaseController`: a create and an
 * update that write the activity log, the plain read by id, and the creator/updater name lookup.
 * The service reaches them through this class and not by extending `BaseController` itself, so
 * that it does not also offer the generic `delete`, which skips the built-in-list check and the
 * membership cleanup that `ListsController.delete` does.
 */
class ListRecords extends BaseController<'lists', ListsRepo> {
  public withCreatorAndUpdater(
    tenantId: string,
    record: Parameters<ListRecords['resolveCreatorAndUpdater']>[1],
  ): ReturnType<ListRecords['resolveCreatorAndUpdater']> {
    return this.resolveCreatorAndUpdater(tenantId, record);
  }

  /** One activity entry on the list for a change to its members. */
  public async logMembersChange(
    input: {
      tenant_id: string;
      user_id: string;
      id: string;
      quantity: number;
      action: 'add_members' | 'remove_members';
      object: ListShape['object'];
    },
    trx: Transaction<Models>,
  ): Promise<void> {
    await this.userActivity.log(
      {
        tenant_id: input.tenant_id,
        user_id: input.user_id,
        activity: 'update',
        entity: 'lists',
        entity_id: input.id,
        quantity: input.quantity,
        metadata: { id: input.id, action: input.action, object: input.object, count: input.quantity },
      },
      trx,
    );
  }
}

/** A list row as `ListRecords.add` returns it. */
export type CreatedList = Awaited<ReturnType<ListRecords['add']>>;

/** A list row with the creator and updater names added, as `BaseController` types that result. */
export type ListWithNames = Awaited<ReturnType<ListRecords['withCreatorAndUpdater']>>;

/** How many of the records `addMembers` was given are new on the list, and how many were on it already. */
export interface AddedListMembers {
  added: number;
  already: number;
}

/** What `refreshList` returns: the list row, with `status` replaced when a refresh was queued. */
export type RefreshedList = Record<string, unknown>;

/**
 * What `ListsController` hands the service so both use the same repository instances, plus the
 * controller methods the service must call through the controller (specs replace them there).
 * Every entry is optional: `new ListsService()` builds its own repositories and calls its own
 * methods.
 */
export interface ListsServiceDeps {
  readonly repo?: ListsRepo;
  readonly campaignsRepo?: CampaignsRepo;
  readonly householdsRepo?: HouseholdRepo;
  readonly mapListsHouseholdsRepo?: MapListsHouseholdsRepo;
  readonly mapListsPersonsRepo?: MapListsPersonsRepo;
  readonly personsRepo?: PersonsRepo;
  readonly relatedRepo?: ListRelatedRecordsRepo;
  /** `ListsController.getOneById`, which specs replace on the controller. */
  readonly getOneById?: (input: { tenant_id: string; id: string }) => Promise<ListWithNames>;
  /** `ListsController.refreshList`, which specs replace on the controller. */
  readonly refreshList?: (auth: IAuthKeyPayload, id: string) => Promise<unknown>;
  /** Receives the promise of each refresh that `getOneById` starts without awaiting it. */
  readonly onLazyRefresh?: (promise: Promise<unknown>) => void;
}

/**
 * Creating a list and reading who is in one. Other modules (newsletters, canvassing, deliveries)
 * and the job handlers call this instead of constructing `ListsController`.
 */
export class ListsService {
  private readonly campaignsRepo: CampaignsRepo;
  private readonly householdsRepo: HouseholdRepo;
  private readonly mapListsHouseholdsRepo: MapListsHouseholdsRepo;
  private readonly mapListsPersonsRepo: MapListsPersonsRepo;
  private readonly personsRepo: PersonsRepo;
  private readonly records: ListRecords;
  private readonly relatedRepo: ListRelatedRecordsRepo;
  private readonly repo: ListsRepo;

  private readonly loadOneById: (input: { tenant_id: string; id: string }) => Promise<ListWithNames>;
  private readonly onLazyRefresh: ((promise: Promise<unknown>) => void) | undefined;
  private readonly queueRefresh: (auth: IAuthKeyPayload, id: string) => Promise<unknown>;

  constructor(deps: ListsServiceDeps = {}) {
    this.repo = deps.repo ?? new ListsRepo();
    this.records = new ListRecords(this.repo);
    this.campaignsRepo = deps.campaignsRepo ?? new CampaignsRepo();
    this.householdsRepo = deps.householdsRepo ?? new HouseholdRepo();
    this.mapListsHouseholdsRepo = deps.mapListsHouseholdsRepo ?? new MapListsHouseholdsRepo();
    this.mapListsPersonsRepo = deps.mapListsPersonsRepo ?? new MapListsPersonsRepo();
    this.personsRepo = deps.personsRepo ?? new PersonsRepo();
    this.relatedRepo = deps.relatedRepo ?? new ListRelatedRecordsRepo();
    this.loadOneById = deps.getOneById ?? ((input): Promise<ListWithNames> => this.getOneById(input));
    this.queueRefresh = deps.refreshList ?? ((auth, id): Promise<unknown> => this.refreshList(auth, id));
    this.onLazyRefresh = deps.onLazyRefresh;
  }

  private getRepo(): ListsRepo {
    return this.repo;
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
  public async scanMatchingPersonIds(tenant_id: string, definition: getAllOptionsType): Promise<string[]> {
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
  public async scanMatchingHouseholdIds(tenant_id: string, definition: getAllOptionsType): Promise<string[]> {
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
   * `nameScope` is the campaign whose lists the new name must differ from, for a caller that looks up
   * and creates lists of one campaign. Without it the name is compared as described below.
   */
  public async addList(
    payload: AddListType,
    auth: IAuthKeyPayload,
    nameScope: string | null = null,
  ): Promise<CreatedList> {
    // Enforce unique list names per tenant. This check is the friendly path; two concurrent
    // creates can both pass it, so uq_lists_tenant_campaign_name is the real guarantee and the
    // 23505 below turns the loser of that race into the same CONFLICT rather than a 500.
    // Someone limited to one campaign is checked against that campaign's lists only (§15): they
    // cannot see another campaign's list of the same name, and the index allows it.
    const nameCampaignId = pinnedCampaignId() ?? nameScope;
    const existing = await this.getRepo().findIdByName(auth.tenant_id, payload.name, nameCampaignId);
    // Thrown as a TRPCError, as before the move: the newsletters and canvassing modules catch this
    // with `err instanceof TRPCError && err.code === 'CONFLICT'`.
    if (existing) throw toTRPCError(new ConflictError('A list with this name already exists.'));

    const row = {
      name: payload.name,
      description: payload.description,
      object: payload.object,
      is_dynamic: payload.is_dynamic ?? false,
      definition: payload.definition ? withStoredLabelNames(payload.definition) : null,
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
    // duration. Same ordering as executeListRefresh in the controller.
    const explicitMemberIds = (payload.member_ids ?? []).map(String);
    let memberIds: string[] = [];
    if (!row.is_dynamic) {
      if (explicitMemberIds.length) {
        memberIds = explicitMemberIds;
      } else if (payload.definition) {
        const definition = scopedDefinition(payload.definition as getAllOptionsType, row.campaign_id);
        // The snapshot a static list is created with must be everyone the rules match, not the
        // first page of them — same reason the refresh scans.
        memberIds =
          payload.object === 'people'
            ? await this.scanMatchingPersonIds(auth.tenant_id, definition)
            : await this.scanMatchingHouseholdIds(auth.tenant_id, definition);
      }
    }

    let list: CreatedList;
    try {
      // The list row, its membership rows, and the jobs the creation queues all commit together.
      // Written unwrapped, the list row committed first and a membership insert that failed (a
      // large tenant blowing Postgres's 65535-bind-parameter cap in one statement) left an empty
      // list behind whose name was now taken — so the retry could not even reuse the name.
      list = await this.getRepo()
        .transaction()
        .execute(async (trx) => {
          const created = await this.records.add(row as OperationDataType<'lists', 'insert'>, trx);

          // For dynamic lists, trigger an immediate initial refresh via background job
          if (row.is_dynamic) {
            await this.relatedRepo.queueListRefreshJob(
              { tenant_id: auth.tenant_id, list_id: created.id, user_id: auth.user_id },
              trx,
            );
            return created;
          }

          if (memberIds.length === 0) return created;

          // Chunked inserts, not one multi-row INSERT: past ~13,100 members a single statement
          // exceeds Postgres's 65535-bind-parameter cap and the whole create fails.
          if (payload.object === 'people') {
            // Somebody may have been deleted since the scan.
            const existingIds = await this.mapListsPersonsRepo.lockExistingPersonIds(trx, auth.tenant_id, memberIds);
            const rows = existingIds.map((person_id) => ({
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
            await this.queueListJoined(trx, auth.tenant_id, String(created.id), existingIds);
          } else {
            const existingIds = await this.mapListsHouseholdsRepo.lockExistingHouseholdIds(
              trx,
              auth.tenant_id,
              memberIds,
            );
            const rows = existingIds.map((household_id) => ({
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
        throw toTRPCError(new ConflictError('A list with this name already exists.'));
      }
      throw err;
    }

    return list;
  }

  /** Queue the `list_joined` automation trigger for people just put on a list, in the same transaction. */
  private async queueListJoined(
    trx: Transaction<Models>,
    tenant_id: string,
    list_id: string,
    person_ids: string[],
  ): Promise<void> {
    const jobs: OperationDataType<'background_jobs', 'insert'>[] = [];
    for (let i = 0; i < person_ids.length; i += LIST_JOINED_TRIGGER_CHUNK_SIZE) {
      jobs.push({
        tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'trigger_list_joined',
          tenant_id,
          list_id,
          person_ids: person_ids.slice(i, i + LIST_JOINED_TRIGGER_CHUNK_SIZE),
        }),
        run_at: new Date(),
      });
    }
    if (jobs.length) await this.relatedRepo.insertBackgroundJobs(trx, jobs);
  }

  /**
   * Put people or households on a static list. Somebody who is on it already stays on it and starts
   * no automation again; somebody deleted meanwhile is left out.
   */
  public async addMembers(auth: IAuthKeyPayload, input: ChangeListMembersType): Promise<AddedListMembers> {
    return this.changeMembers(auth, input, 'add_members', async (trx, object) => {
      const { tenant_id, user_id } = auth;
      const { list_id } = input;
      if (object === 'people') {
        const existing = await this.mapListsPersonsRepo.lockExistingPersonIds(trx, tenant_id, input.member_ids);
        const added = await this.mapListsPersonsRepo.addMembers(trx, {
          tenant_id,
          list_id,
          person_ids: existing,
          user_id,
        });
        await this.queueListJoined(trx, tenant_id, list_id, added);
        return { changed: added.length, result: { added: added.length, already: existing.length - added.length } };
      }
      const existing = await this.mapListsHouseholdsRepo.lockExistingHouseholdIds(trx, tenant_id, input.member_ids);
      const added = await this.mapListsHouseholdsRepo.addMembers(trx, {
        tenant_id,
        list_id,
        household_ids: existing,
        user_id,
      });
      return { changed: added.length, result: { added: added.length, already: existing.length - added.length } };
    });
  }

  /** Take people or households off a static list. The records themselves stay. */
  public async removeMembers(auth: IAuthKeyPayload, input: ChangeListMembersType): Promise<{ removed: number }> {
    return this.changeMembers(auth, input, 'remove_members', async (trx, object) => {
      const target = { tenant_id: auth.tenant_id, list_id: input.list_id };
      const removed =
        object === 'people'
          ? await this.mapListsPersonsRepo.removeMembers(trx, { ...target, person_ids: input.member_ids })
          : await this.mapListsHouseholdsRepo.removeMembers(trx, { ...target, household_ids: input.member_ids });
      return { changed: removed, result: { removed } };
    });
  }

  /**
   * What adding and removing members have in common. The list is locked first, so it cannot be deleted
   * or become a smart list before its members are saved. A smart list is refused: its next refresh
   * would undo the change.
   */
  private async changeMembers<T>(
    auth: IAuthKeyPayload,
    input: ChangeListMembersType,
    action: 'add_members' | 'remove_members',
    change: (trx: Transaction<Models>, object: ListShape['object']) => Promise<{ changed: number; result: T }>,
  ): Promise<T> {
    const { tenant_id, user_id } = auth;
    const id = input.list_id;
    await this.getRepo().assertWithinPin({ tenant_id, ids: [id] });
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);
        const list = await this.getRepo().lockRefreshBasis(trx, { tenant_id, id });
        if (!list) throw new NotFoundError('That list no longer exists.');
        if (list.is_dynamic) {
          throw new BadRequestError('A smart list picks its own members from its rules. Choose a static list.');
        }
        const { changed, result } = await change(trx, list.object);
        if (changed > 0) {
          await this.getRepo().markChanged(trx, { tenant_id, id, user_id });
          await this.records.logMembersChange(
            { tenant_id, user_id, id, quantity: changed, action, object: list.object },
            trx,
          );
        }
        return result;
      });
  }

  public async refreshList(auth: IAuthKeyPayload, id: string): Promise<RefreshedList> {
    const list: unknown = await this.records.getOneById({ tenant_id: auth.tenant_id, id });
    if (!isRecord(list)) {
      throw toTRPCError(new NotFoundError('List not found'));
    }
    if (!list['is_dynamic']) {
      return list;
    }

    // Set list status to refreshing
    await this.records.update({
      tenant_id: auth.tenant_id,
      id,
      row: {
        status: 'refreshing',
        updatedby_id: auth.user_id,
        updated_at: new Date(),
      },
    });

    // Queue background job
    await this.relatedRepo.queueListRefreshJob({ tenant_id: auth.tenant_id, list_id: id, user_id: auth.user_id });

    return { ...list, status: 'refreshing' };
  }

  /**
   * One list with its creator and updater names. Reading a smart list that was last refreshed
   * more than a day ago also queues a refresh, without waiting for it.
   */
  public async getOneById(input: { tenant_id: string; id: string }): Promise<ListWithNames> {
    const list: unknown = await this.records.getOneById(input);
    if (isRecord(list) && list['is_dynamic']) {
      const oneDayAgo = new Date(Date.now() - 24 * 3600 * 1000);
      const lastRefreshedAt = list['last_refreshed_at'];
      // The column arrives as a Date; a string is parsed the way `new Date(value)` parsed it before.
      const lastRefreshed = lastRefreshedAt instanceof Date ? lastRefreshedAt : new Date(String(lastRefreshedAt));
      if (!lastRefreshedAt || lastRefreshed < oneDayAgo) {
        if (list['status'] !== 'refreshing') {
          // Lazily trigger refresh in background
          const mockAuth: IAuthKeyPayload = {
            tenant_id: input.tenant_id,
            user_id: String(list['createdby_id']),
            name: 'System Worker',
            session_id: 'lazy-refresh',
          };
          const promise = this.queueRefresh(mockAuth, input.id).catch((err: unknown) =>
            logger.error({ err }, `Failed to lazily queue refresh for list ${input.id}`),
          );
          this.onLazyRefresh?.(promise);
        }
      }
    }
    if (!list) return list;
    return this.records.withCreatorAndUpdater(input.tenant_id, list);
  }

  /**
   * The live membership of a list, resolved the way §8 defines each type:
   * smart lists re-run their stored definition; static lists read the saved
   * snapshot. Reusable by turf cutting (§13), automations (§16) and CSV import
   * (§17) — anything that needs "who is in this list today".
   */
  public async getCurrentMembers(auth: IAuthKeyPayload, id: string): Promise<ListCurrentMembers> {
    const raw = await this.loadOneById({ tenant_id: auth.tenant_id, id });
    const list = toListShape(raw);
    if (!list) {
      throw toTRPCError(new NotFoundError('List not found'));
    }

    // Smart list: re-run the definition against live data.
    if (list.is_dynamic && list.definition) {
      if (hasUnfinishedRule(list.definition)) {
        // Stored before such rules were refused. The query would skip the rule and return too many.
        throw toTRPCError(
          new BadRequestError(
            `${shortName(list.name)} has a rule without a value. Make a new list with complete rules, and use that ` +
              `one. This list can hold more ${list.object} than you meant.`,
          ),
        );
      }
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
      const rows = await this.mapListsPersonsRepo.findPersonIdsByListId(auth.tenant_id, id);
      const ids = rows.map((r) => String(r.person_id));
      return { object: 'people', ids, count: ids.length };
    }
    const rows = await this.mapListsHouseholdsRepo.findHouseholdIdsByListId(auth.tenant_id, id);
    const ids = rows.map((r) => String(r.household_id));
    return { object: 'households', ids, count: ids.length };
  }
}
