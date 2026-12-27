import type {
  AddListType,
  ChangeListMembersType,
  IAuthKeyPayload,
  UpdateListType,
  getAllOptionsType,
} from '../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';

import { ConflictError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { assertListsNotExcluded, listDeletionRefusal } from '../../lib/newsletter-audience';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { LONG_STATEMENT_TIMEOUT_MS, extendStatementTimeout } from '../../lib/statement-timeout';
import { HouseholdsService } from '../households/services/households.service';
import { PersonsReadService } from '../persons/services/persons-read.service';
import { ListRelatedRecordsRepo } from './repositories/list-related-records.repo';
import { ListsRepo } from './repositories/lists.repo';
import type { ListRefreshBasis } from './repositories/lists.repo';
import { MapListsHouseholdsRepo } from './repositories/map-lists-households.repo';
import { MapListsPersonsRepo } from './repositories/map-lists-persons.repo';
import { ListsService, scopedDefinition, withStoredLabelNames } from './services/lists.service';
import type { AddedListMembers, ListCurrentMembers } from './services/lists.service';
import { ensureSystemLists, queueSystemListRefreshes } from './system-lists';
import type { OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';

export type { ListCurrentMembers } from './services/lists.service';

/** One thing that references a list (drives "LAST USED IN" and delete confirms). */
export interface ListConsumer {
  id: string;
  name: string;
  kind: 'newsletter' | 'form' | 'team';
}

/**
 * Everything that references a list, grouped by kind. A caller limited to one campaign gets no name
 * for what other campaigns use it in, only `other_campaign_count`. `total` counts everything, so
 * `total === 0` always means the list really is unused. `delete_refusal` is the reason why deleting the
 * list would be refused now, or null.
 */
export interface ListConsumers {
  newsletters: ListConsumer[];
  forms: ListConsumer[];
  teams: ListConsumer[];
  other_campaign_count: number;
  total: number;
  delete_refusal: string | null;
}

/**
 * How many times one refresh scans before it gives up. It scans again only when the rules changed or
 * another refresh ended during the scan. The job is then tried again later.
 */
const MAX_REFRESH_SCANS = 5;

/** Whether the list still has the rules it was scanned with, and no refresh has ended since. */
function sameRefreshBasis(current: ListRefreshBasis, scanned: ListRefreshBasis): boolean {
  const key = (b: ListRefreshBasis): string =>
    JSON.stringify([b.campaign_id, b.definition, b.last_refreshed_at, b.object]);
  return key(current) === key(scanned);
}

export class ListsController extends BaseController<'lists', ListsRepo> {
  private households = new HouseholdsService();
  private mapListsHouseholdsRepo = new MapListsHouseholdsRepo();
  private mapListsPersonsRepo = new MapListsPersonsRepo();
  private personsRead = new PersonsReadService();
  private relatedRepo = new ListRelatedRecordsRepo();

  /**
   * The promise of the last refresh that `getOneById` started without awaiting it. Nothing in the
   * application reads it: `controller.spec.ts` awaits it so the refresh finishes before the test
   * asserts and cleans up.
   */
  protected _lastLazyRefreshPromise: Promise<unknown> | undefined;

  /**
   * Holds `addList`, `getCurrentMembers`, `refreshList`, `getOneById` and the two membership scans.
   * It shares this controller's repository instances, and calls `getOneById` and `refreshList`
   * back through this controller so that a spec which replaces either one here still takes effect.
   */
  private readonly service: ListsService;

  constructor() {
    super(new ListsRepo());
    this.service = new ListsService({
      repo: this.getRepo(),
      mapListsHouseholdsRepo: this.mapListsHouseholdsRepo,
      mapListsPersonsRepo: this.mapListsPersonsRepo,
      relatedRepo: this.relatedRepo,
      getOneById: (input) => this.getOneById(input),
      refreshList: (auth, id) => this.refreshList(auth, id),
      onLazyRefresh: (promise) => {
        this._lastLazyRefreshPromise = promise;
      },
    });
  }

  /** Spec seam: `persons/grid-filter-fields.spec.ts` calls this on the controller. The scan is in `ListsService`. */
  private scanMatchingPersonIds(tenant_id: string, definition: getAllOptionsType): Promise<string[]> {
    return this.service.scanMatchingPersonIds(tenant_id, definition);
  }

  /** Spec seam, as `scanMatchingPersonIds` above. */
  private scanMatchingHouseholdIds(tenant_id: string, definition: getAllOptionsType): Promise<string[]> {
    return this.service.scanMatchingHouseholdIds(tenant_id, definition);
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
    const row = await this.relatedRepo.findCampaignOrOffice(tenant_id, campaign_id);
    if (!row || row.status === 'archived') return null;
    return String(row.id);
  }

  public async addList(payload: AddListType, auth: IAuthKeyPayload) {
    return this.service.addList(payload, auth);
  }

  public addMembers(auth: IAuthKeyPayload, input: ChangeListMembersType): Promise<AddedListMembers> {
    return this.service.addMembers(auth, input);
  }

  public removeMembers(auth: IAuthKeyPayload, input: ChangeListMembersType): Promise<{ removed: number }> {
    return this.service.removeMembers(auth, input);
  }

  public async refreshList(auth: IAuthKeyPayload, id: string) {
    return this.service.refreshList(auth, id);
  }

  public async executeListRefresh(tenant_id: string, id: string, user_id: string) {
    // No synthetic auth payload is built here any more: membership now resolves through the
    // repository scans below, which take the tenant id directly.
    const list = await this.getOneById({ tenant_id, id });
    if (!list) {
      throw new Error(`List ${id} not found`);
    }
    if (!list.is_dynamic) {
      return list;
    }

    try {
      for (let scan = 1; scan <= MAX_REFRESH_SCANS; scan += 1) {
        const basis = await this.getRepo().findRefreshBasis({ tenant_id, id });
        if (!basis?.is_dynamic) return list;
        const definition = scopedDefinition(basis.definition as getAllOptionsType, basis.campaign_id);
        if (!definition) {
          // Set back to idle if no definition
          await this.update(
            { tenant_id, id, row: { status: 'idle', updated_at: new Date(), updatedby_id: user_id } },
            { skipActivity: true, allowMissing: true },
          );
          return list;
        }

        // Resolve the new membership BEFORE touching the old one, so a failed rule query can't cost
        // the list its current snapshot. The scan reads every matching row in batches: a refresh wants
        // all of them, and the ordinary query path stops at 5000.
        const memberIds =
          basis.object === 'people'
            ? await this.scanMatchingPersonIds(tenant_id, definition)
            : await this.scanMatchingHouseholdIds(tenant_id, definition);

        const saved = await this.saveScannedMembers({ tenant_id, id, user_id, basis, memberIds });
        if (saved !== 'changed') return saved ?? list;
      }
      throw new Error(`List ${id} changed during each of ${MAX_REFRESH_SCANS} scans`);
    } catch (error) {
      // Set status to failed
      await this.update(
        {
          tenant_id,
          id,
          row: {
            status: 'failed',
            updated_at: new Date(),
            updatedby_id: user_id,
          },
        },
        // Deleted during the refresh: the error below is the one to report.
        { skipActivity: true, allowMissing: true },
      );
      throw error;
    }
  }

  /**
   * Replace the saved members of a list by the ones a scan found. Returns 'changed', and saves nothing,
   * when the rules changed or another refresh ended after the scan began: the caller must scan again,
   * because these members may be older than the saved ones.
   */
  private async saveScannedMembers(input: {
    tenant_id: string;
    id: string;
    user_id: string;
    basis: ListRefreshBasis;
    memberIds: string[];
  }) {
    const { tenant_id, id, user_id, basis, memberIds } = input;
    // One transaction, so any failure leaves the previous membership intact. Run unwrapped, the delete
    // committed first and a failing insert left the list EMPTY — a newsletter using it as an exclude
    // list then mailed unsubscribed people.
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);
        const current = await this.getRepo().lockRefreshBasis(trx, { tenant_id, id });
        // Deleted, or made static: its members are no longer the ones that match.
        if (!current?.is_dynamic) return undefined;
        if (!sameRefreshBasis(current, basis)) return 'changed' as const;

        const audit = { tenant_id, list_id: id, createdby_id: user_id, updatedby_id: user_id };
        if (basis.object === 'people') {
          await this.mapListsPersonsRepo.deleteByListId(trx, tenant_id, id);
          const existing = await this.mapListsPersonsRepo.lockExistingPersonIds(trx, tenant_id, memberIds);
          const rows = existing.map((person_id) => ({ ...audit, person_id }));
          if (rows.length) await this.mapListsPersonsRepo.addManyChunked({ rows }, trx);
        } else {
          await this.mapListsHouseholdsRepo.deleteByListId(trx, tenant_id, id);
          const existing = await this.mapListsHouseholdsRepo.lockExistingHouseholdIds(trx, tenant_id, memberIds);
          const rows = existing.map((household_id) => ({ ...audit, household_id }));
          if (rows.length) await this.mapListsHouseholdsRepo.addManyChunked({ rows }, trx);
        }

        return this.update(
          {
            tenant_id,
            id,
            row: { status: 'idle', last_refreshed_at: new Date(), updated_at: new Date(), updatedby_id: user_id },
          },
          { skipActivity: true },
          trx,
        );
      });
  }

  /**
   * Recompute the saved members of every smart list of people among these ids, and wait for it.
   * A newsletter reads the saved members, so it calls this before it mails anyone. Throws when a
   * refresh fails: the caller must not go on with the old members. Returns how many were refreshed.
   */
  public async refreshSmartPeopleLists(tenant_id: string, ids: string[], user_id: string): Promise<number> {
    const smartIds = await this.getRepo().findSmartPeopleListIds(tenant_id, ids);
    for (const id of smartIds) {
      // Marked first, because reading a list that was last refreshed over a day ago queues a second
      // refresh unless one is already running.
      await this.getRepo().update({ tenant_id, id, row: { status: 'refreshing', updatedby_id: user_id } });
      await this.executeListRefresh(tenant_id, id, user_id);
    }
    return smartIds.length;
  }

  public async getListStats(auth: IAuthKeyPayload, id: string) {
    const list = await this.getOneById({ tenant_id: auth.tenant_id, id });
    if (!list) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that list. It may have been deleted.' });
    }

    // Sent newsletters that targeted this list — an indexed join on
    // map_newsletters_lists (FK-backed), instead of the old fetch-everything
    // JS filter over the legacy JSONB target_lists document.
    // Campaigns §15 — a caller limited to one campaign gets that campaign's newsletters, and
    // averages computed from those alone.
    const pin = pinnedCampaignId();
    const targetedNewsletters = await this.relatedRepo.findSentNewslettersIncludingList(auth.tenant_id, id, pin);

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
        open_rate: Number(n.open_rate),
        click_rate: Number(n.click_rate),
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
    const list = await this.getOneById({ tenant_id: auth.tenant_id, id });
    if (!list) return 0;
    if (list.is_dynamic && list.definition) {
      const opts = {
        ...scopedDefinition(list.definition as getAllOptionsType, list.campaign_id),
        startRow: 0,
        endRow: 0,
      };
      if (list.object === 'people') {
        const data = await this.personsRead.getAllWithAddress(auth, opts);
        return data.count;
      } else {
        const data = await this.households.getAllWithPeopleCount(auth, opts);
        return data.count;
      }
    } else {
      if (list.object === 'people') {
        return this.mapListsPersonsRepo.countByListId(auth.tenant_id, id);
      } else {
        return this.mapListsHouseholdsRepo.countByListId(auth.tenant_id, id);
      }
    }
  }

  /**
   * The live membership of a list, resolved the way §8 defines each type:
   * smart lists re-run their stored definition; static lists read the saved
   * snapshot. Reusable by turf cutting (§13), automations (§16) and CSV import
   * (§17) — anything that needs "who is in this list today".
   */
  public getCurrentMembers(auth: IAuthKeyPayload, id: string): Promise<ListCurrentMembers> {
    return this.service.getCurrentMembers(auth, id);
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
    const newsletterRows = await this.relatedRepo.findNewslettersUsingList(tenant_id, id);

    const formRows = await this.relatedRepo.findFormsUsingList(tenant_id, id);

    const teamRows = await this.relatedRepo.findTeamsUsingList(tenant_id, id);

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
      delete_refusal: await listDeletionRefusal(this.getRepo().db, { tenant_id, ids: [id] }),
    };
  }

  public async updateList(id: string, row: UpdateListType, auth: IAuthKeyPayload) {
    await this.getRepo().assertWithinPin({ tenant_id: auth.tenant_id, ids: [id] });
    await this.getRepo().assertRuleListWithinPin(auth.tenant_id, row.definition);
    // Built-ins (§8) own their name and their rules — those are what make them
    // recognisable and re-creatable. The description stays editable.
    const existing = await this.getRepo().findNameAndSystemKey(auth.tenant_id, id);
    if (existing?.system_key) {
      const changesIdentity =
        (row.name !== undefined && row.name !== existing.name) ||
        row.object !== undefined ||
        row.is_dynamic !== undefined ||
        row.definition !== undefined;
      if (changesIdentity) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: `“${existing.name}” is a built-in list, so its name and rules can’t be changed. You can still edit its description.`,
        });
      }
    }

    const rowWithUpdatedBy = {
      ...row,
      ...(row.definition ? { definition: withStoredLabelNames(row.definition) } : {}),
      updatedby_id: auth.user_id,
    };
    const result = await this.update({
      tenant_id: auth.tenant_id,
      id,
      row: rowWithUpdatedBy as OperationDataType<'lists', 'update'>,
    }).catch((err: unknown) => {
      // The unique index on the name within the campaign. The same words addList uses.
      if ((err as { code?: string } | null)?.code === '23505') {
        throw new ConflictError('A list with this name already exists.');
      }
      throw err;
    });

    // If the list is dynamic and definition or dynamics was updated, queue a refresh job
    const list = await this.getOneById({ tenant_id: auth.tenant_id, id });
    if (list && list.is_dynamic && (row.definition !== undefined || row.is_dynamic === true)) {
      // Update status to refreshing
      await this.update(
        {
          tenant_id: auth.tenant_id,
          id,
          row: {
            status: 'refreshing',
            updatedby_id: auth.user_id,
            updated_at: new Date(),
          },
        },
        { skipActivity: true },
      );

      await this.relatedRepo.queueListRefreshJob({ tenant_id: auth.tenant_id, list_id: id, user_id: auth.user_id });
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
    const systemRows = await this.getRepo().findSystemListNames(tenant_id, ids);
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
   * transaction makes it all-or-nothing. Refused while an unfinished newsletter excludes the list.
   */
  private async deleteListsWithMemberships(tenant_id: string, ids: string[]): Promise<boolean> {
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await assertListsNotExcluded(trx, { tenant_id, ids });

        await this.mapListsPersonsRepo.deleteByListIds(trx, tenant_id, ids);

        await this.mapListsHouseholdsRepo.deleteByListIds(trx, tenant_id, ids);

        const result = await this.getRepo().deleteByIds(trx, tenant_id, ids);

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
    return this.service.getOneById(input);
  }
}
