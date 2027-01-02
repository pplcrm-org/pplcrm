import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { APPROXIMATE_ADDRESS, type SetDeliveryRequestStatusType } from '../../../../../../../libs/common/src';

import type { JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { fullNameSql } from '../../../lib/full-name';
import { BaseRepository } from '../../../lib/base.repo';
import { chunk } from '../../../lib/chunk';
import { isWaitingForGeocodeLimit } from '../../../lib/gis/geocode-queue';
import { resolvePageWindow } from '../../../lib/paging';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { isAtTheDoor } from '../../../lib/gis/door-position';

type DeliveryRequestRow = Selectable<Models['delivery_requests']>;

// Composed street address fallback when a household has no formatted_address yet.
const COMPOSED_ADDRESS_SQL = sql<string>`COALESCE(
  NULLIF(h.formatted_address, ''),
  NULLIF(TRIM(BOTH ', ' FROM CONCAT_WS(', ',
    NULLIF(CONCAT_WS(' ', h.street_num, h.street1, h.street2), ''),
    NULLIF(h.city, ''),
    NULLIF(h.state, ''),
    NULLIF(h.zip, '')
  )), ''),
  ''
)`;

/**
 * For an UPDATE that makes a request approved again: keep its turf only while that turf is in use and
 * still has the house. A delivered request keeps pointing at its turf after the turf retires, and an
 * approved one pointing at a retired turf would be in no pool and on no outing.
 */
const TURF_STILL_DELIVERING = sql<string | null>`CASE WHEN EXISTS (
  SELECT 1 FROM turfs
  JOIN turf_households ON turf_households.turf_id = turfs.id AND turf_households.tenant_id = turfs.tenant_id
  WHERE turfs.id = delivery_requests.turf_id
    AND turfs.tenant_id = delivery_requests.tenant_id
    AND turfs.status <> 'retired'
    AND turf_households.household_id = delivery_requests.household_id
) THEN delivery_requests.turf_id END`;

/** A request that leaves 'delivered' was not handed over, so it keeps neither a time nor a name. */
const NOT_DELIVERED = { delivered_at: null, delivered_by_person_id: null } as const;

/**
 * Orders the requests of one household: the open one first, then the one closed last. A record merge
 * writes to closed requests, so the time of the last change alone can put one before the open request.
 */
const OPEN_FIRST = sql<boolean>`${sql.ref('dr.status')} IN ('new', 'approved')`;
const LAST_CLOSED = sql<Date>`COALESCE(${sql.ref('dr.delivered_at')}, ${sql.ref('dr.updated_at')})`;

/** When something was handed over, and by which volunteer (null when staff recorded it). */
export interface Handover {
  delivered_at: Date;
  delivered_by_person_id: string | null;
}

/** A delivered request, with what decides who may take the delivery back. */
export interface DeliveredRequest extends Pick<DeliveryRequestRow, 'id' | 'purpose' | 'delivered_by_person_id'> {
  delivered_at: Date;
}

export type DeliveryRequestGridRow = {
  id: string;
  status: string;
  source: string;
  /** What the household is owed — 'yard_sign' or 'flyer' (the grid's Kind column). */
  purpose: string;
  notes: string | null;
  created_at: Date | string | null;
  person_id: string | null;
  person_name: string | null;
  household_id: string;
  /** The household asked not to be contacted, so its request goes out with no outing. */
  household_do_not_contact: boolean;
  address: string;
  geocoding_status: string | null;
  /** The address waits because today's lookups are used up (the same meaning as on the household page). */
  geocoding_over_limit: boolean;
  /** The position is near the address, not at the door. */
  geocoding_approximate: boolean;
  /** The delivery turf carrying this request (stored pointer). On a delivered row it is
   *  provenance — which outing delivered it — rather than live state. */
  turf_id: string | null;
  turf_name: string | null;
};

export class DeliveryRequestsRepo extends BaseRepository<'delivery_requests'> {
  constructor() {
    super('delivery_requests');
  }

  public override async getAllWithCounts(
    input: { tenant_id: string; options?: QueryParams<'delivery_requests'> },
    trx?: Transaction<Models>,
  ): Promise<{ rows: DeliveryRequestGridRow[]; count: number }> {
    const options: JoinedQueryParams = (input.options as JoinedQueryParams) ?? {};
    const tenantId = input.tenant_id;
    const campaignId = this.campaignScope(input.options);
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as Record<string, { value?: string }>;
    const statusFilter = filterModel['status']?.value;

    const page = resolvePageWindow(options, 100);

    const db = trx ?? this.db;
    const base = () =>
      db
        .selectFrom('delivery_requests as dr')
        .innerJoin('households as h', 'h.id', 'dr.household_id')
        .leftJoin('persons as p', 'p.id', 'dr.person_id')
        // The delivery-turf pointer. Retired turfs are excluded the same way getSignStatus
        // excludes them: a name from a dead outing would read as live work.
        .leftJoin('turfs as tf', (join) =>
          join.onRef('tf.id', '=', 'dr.turf_id').on('tf.tenant_id', '=', tenantId).on('tf.status', '!=', 'retired'),
        )
        .where('dr.tenant_id', '=', tenantId)
        .$if(campaignId !== null, (qb) => qb.where('dr.campaign_id', '=', campaignId))
        .$if(!!statusFilter && statusFilter !== 'open', (qb) =>
          qb.where('dr.status', '=', statusFilter as 'new' | 'approved' | 'declined' | 'delivered'),
        )
        .$if(statusFilter === 'open', (qb) => qb.where('dr.status', 'in', ['new', 'approved']))
        .$if(!!searchStr, (qb) =>
          qb.where(
            sql<boolean>`(
              LOWER(${COMPOSED_ADDRESS_SQL}) LIKE ${searchStr} OR
              LOWER(${fullNameSql('p')}) LIKE ${searchStr}
            )`,
          ),
        );

    const countRow = await base()
      .select(({ fn }) => fn.count<string>('dr.id').as('total'))
      .executeTakeFirst();
    const count = Number(countRow?.total ?? 0);

    const rows = await base()
      .select([
        'dr.id as id',
        'dr.status as status',
        'dr.source as source',
        'dr.purpose as purpose',
        'dr.notes as notes',
        'dr.created_at as created_at',
        'dr.person_id as person_id',
        'dr.household_id as household_id',
        'h.do_not_contact as household_do_not_contact',
        'h.geocoding_status as geocoding_status',
        'h.type as position_type',
        'tf.id as turf_id',
        'tf.name as turf_name',
        COMPOSED_ADDRESS_SQL.as('address'),
        sql<string>`NULLIF(TRIM(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), '')`.as('person_name'),
      ])
      .orderBy('dr.created_at', 'desc')
      .orderBy('dr.id', 'desc')
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    const overLimit =
      rows.some((r) => r.geocoding_status === 'pending') && (await isWaitingForGeocodeLimit(db, tenantId));

    return {
      rows: rows.map((r) => ({
        id: String(r.id),
        status: String(r.status),
        source: String(r.source),
        purpose: String(r.purpose ?? 'yard_sign'),
        notes: r.notes ?? null,
        created_at: r.created_at ?? null,
        person_id: r.person_id != null ? String(r.person_id) : null,
        person_name: r.person_name ?? null,
        household_id: String(r.household_id),
        household_do_not_contact: r.household_do_not_contact,
        address: r.address ?? '',
        geocoding_status: r.geocoding_status ?? null,
        geocoding_over_limit: overLimit && r.geocoding_status === 'pending',
        geocoding_approximate: r.position_type === APPROXIMATE_ADDRESS,
        turf_id: r.turf_id != null ? String(r.turf_id) : null,
        turf_name: r.turf_name != null ? String(r.turf_name) : null,
      })),
      count,
    };
  }

  /**
   * The yard-sign standing for one household in one campaign context: the most recently touched
   * request, with the requester's name and the delivery outing carrying it (the stored
   * turf pointer). Backs the "Yard sign" control on the household and person pages.
   */
  public async getSignStatus(
    tenantId: string,
    householdId: string,
    campaignId: string,
    trx?: Transaction<Models>,
  ): Promise<{
    id: string;
    status: string;
    source: string;
    notes: string | null;
    skip_reason: string | null;
    updated_at: Date | string | null;
    person_id: string | null;
    person_name: string | null;
    turf_id: string | null;
    turf_name: string | null;
  } | null> {
    const db = trx ?? this.db;
    const row = await db
      .selectFrom('delivery_requests as dr')
      .leftJoin('persons as p', 'p.id', 'dr.person_id')
      // The delivery outing carrying this request (pointer-column design).
      // Only an unretired turf reads as "out".
      .leftJoin('turfs as tf', (join) =>
        join.onRef('tf.id', '=', 'dr.turf_id').on('tf.tenant_id', '=', tenantId).on('tf.status', '!=', 'retired'),
      )
      .where('dr.tenant_id', '=', tenantId)
      .where('dr.household_id', '=', householdId)
      .where('dr.campaign_id', '=', campaignId)
      // This read backs the "Yard sign" control — a flyer request must never surface as the
      // household's yard-sign standing.
      .where('dr.purpose', '=', 'yard_sign')
      .select([
        'dr.id as id',
        'dr.status as status',
        'dr.source as source',
        'dr.notes as notes',
        'dr.skip_reason as skip_reason',
        'dr.updated_at as updated_at',
        'dr.person_id as person_id',
        sql<string>`NULLIF(TRIM(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), '')`.as('person_name'),
        'tf.id as turf_id',
        'tf.name as turf_name',
      ])
      .orderBy(OPEN_FIRST, 'desc')
      .orderBy(LAST_CLOSED, 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return null;
    return {
      id: String(row.id),
      status: String(row.status),
      source: String(row.source),
      notes: row.notes ?? null,
      skip_reason: row.skip_reason ?? null,
      updated_at: row.updated_at ?? null,
      person_id: row.person_id != null ? String(row.person_id) : null,
      person_name: row.person_name ?? null,
      turf_id: row.turf_id != null ? String(row.turf_id) : null,
      turf_name: row.turf_name ?? null,
    };
  }

  /**
   * The household's open (new/approved) request OF ONE PURPOSE with its campaign name, regardless
   * of campaign — the per-purpose open-per-household unique index guarantees at most one
   * tenant-wide per kind. Backs the conflict message when another campaign holds the open
   * request, and the cross-campaign note in the yard-sign standing control.
   *
   * Someone limited to one campaign is told that another campaign holds the request, because they
   * cannot create one until it closes, but not which campaign (§15).
   */
  public async getOpenForHousehold(
    tenantId: string,
    householdId: string,
    purpose: 'yard_sign' | 'flyer',
    trx?: Transaction<Models>,
  ): Promise<{ id: string; status: string; campaign_id: string | null; campaign_name: string } | null> {
    const db = trx ?? this.db;
    const row = await db
      .selectFrom('delivery_requests as dr')
      .innerJoin('campaigns as c', 'c.id', 'dr.campaign_id')
      .where('dr.tenant_id', '=', tenantId)
      .where('dr.household_id', '=', householdId)
      .where('dr.purpose', '=', purpose)
      .where('dr.status', 'in', ['new', 'approved'])
      .select(['dr.id as id', 'dr.status as status', 'dr.campaign_id as campaign_id', 'c.name as campaign_name'])
      .limit(1)
      .executeTakeFirst();
    if (!row) return null;
    const pin = this.campaignPin();
    if (pin !== null && String(row.campaign_id) !== pin) {
      return { id: String(row.id), status: String(row.status), campaign_id: null, campaign_name: 'another campaign' };
    }
    return {
      id: String(row.id),
      status: String(row.status),
      campaign_id: String(row.campaign_id),
      campaign_name: String(row.campaign_name),
    };
  }

  /**
   * The delivery-turf pool: distinct households with an approved, matching-purpose
   * request that nothing is carrying — not pointed at a turf, not on a pending route
   * stop. Ungeocoded households are included on purpose: the cut preview owes the
   * organizer "N requests have no map position yet" rather than silently shrinking. A household
   * marked do-not-contact is left out until staff remove the mark.
   */
  public async getPoolHouseholdIds(
    input: { tenant_id: string; campaign_id: string; purpose: 'yard_sign' | 'flyer' | 'both' },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    const db = trx ?? this.db;
    const rows = await db
      .selectFrom('delivery_requests as dr')
      .innerJoin('households as h', 'h.id', 'dr.household_id')
      .where('dr.tenant_id', '=', input.tenant_id)
      .where('h.tenant_id', '=', input.tenant_id)
      .where('h.do_not_contact', '=', false)
      .where('dr.campaign_id', '=', input.campaign_id)
      .where('dr.status', '=', 'approved')
      .$if(input.purpose !== 'both', (qb) => qb.where('dr.purpose', '=', input.purpose as 'yard_sign' | 'flyer'))
      .where('dr.turf_id', 'is', null)
      .select('dr.household_id')
      .distinct()
      .execute();
    return rows.map((r) => String(r.household_id));
  }

  /**
   * Claim the pool requests behind a cut's doors for one delivery turf. The
   * `turf_id IS NULL` guard is the whole race story: two concurrent cuts both pass the
   * pool read, but only one UPDATE takes each request — the loser's doors come back
   * absent from the returned set and the caller drops them from its turf. A household marked
   * do-not-contact gives nothing, also when an outing goes there already.
   */
  public async claimForTurf(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      campaign_id: string;
      turf_id: string;
      household_ids: string[];
      purpose: 'yard_sign' | 'flyer' | 'both';
      user_id: string;
    },
  ): Promise<Set<string>> {
    const claimed = new Set<string>();
    for (const ids of chunk(input.household_ids)) {
      const rows = await trx
        .updateTable('delivery_requests')
        // A reason left by an earlier outing would show the door as already tried on this one.
        .set({ turf_id: input.turf_id, skip_reason: null, updatedby_id: input.user_id, updated_at: new Date() })
        .where('tenant_id', '=', input.tenant_id)
        .where('campaign_id', '=', input.campaign_id)
        .where('household_id', 'in', ids)
        .where(({ eb, selectFrom }) =>
          eb(
            'household_id',
            'in',
            selectFrom('households')
              .select('households.id')
              .where('households.tenant_id', '=', input.tenant_id)
              .where('households.id', 'in', ids)
              .where('households.do_not_contact', '=', false),
          ),
        )
        .where('status', '=', 'approved')
        .$if(input.purpose !== 'both', (qb) => qb.where('purpose', '=', input.purpose as 'yard_sign' | 'flyer'))
        .where('turf_id', 'is', null)
        .returning('household_id')
        .execute();
      for (const r of rows) claimed.add(String(r.household_id));
    }
    return claimed;
  }

  /**
   * Retiring a delivery turf drops its undelivered requests back into the pool. One of
   * the two pointer-clear sites (the other is decline); delivered requests keep the
   * pointer as provenance.
   */
  public async releaseTurfPointers(
    input: { tenant_id: string; turf_id: string; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    const db = trx ?? this.db;
    await db
      .updateTable('delivery_requests')
      .set({ turf_id: null, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('status', 'in', ['new', 'approved'])
      .execute();
  }

  /** Tab counts for the requests grid (spec §4.1): Open = new + approved. */
  public async getStatusCounts(
    tenantId: string,
    options?: { campaignId?: string },
    trx?: Transaction<Models>,
  ): Promise<Record<string, number>> {
    const db = trx ?? this.db;
    const campaignId = this.campaignScope(options);
    const rows = await db
      .selectFrom('delivery_requests')
      .select(['status', ({ fn }) => fn.count<string>('id').as('n')])
      .where('tenant_id', '=', tenantId)
      .$if(campaignId !== null, (qb) => qb.where('campaign_id', '=', campaignId))
      .groupBy('status')
      .execute();
    const counts: Record<string, number> = { new: 0, approved: 0, declined: 0, delivered: 0, open: 0 };
    for (const r of rows) {
      const status = String(r.status);
      counts[status] = Number(r.n);
    }
    counts['open'] = (counts['new'] ?? 0) + (counts['approved'] ?? 0);
    return counts;
  }

  /**
   * Count of requests eligible to plan right now: approved, geocoded, not already on an active stop,
   * and not for a household marked do-not-contact. Drives the sidebar badge and the always-enabled "Plan routes · N ready" button.
   */
  public async getReadyCount(
    tenantId: string,
    options?: { campaignId?: string },
    trx?: Transaction<Models>,
  ): Promise<number> {
    const db = trx ?? this.db;
    const campaignId = this.campaignScope(options);
    const row = await db
      .selectFrom('delivery_requests as dr')
      .innerJoin('households as h', 'h.id', 'dr.household_id')
      .where('dr.tenant_id', '=', tenantId)
      .$if(campaignId !== null, (qb) => qb.where('dr.campaign_id', '=', campaignId))
      .where('dr.status', '=', 'approved')
      // Out with a delivery turf — spoken for, exactly like a pending stop.
      .where('dr.turf_id', 'is', null)
      .where('h.do_not_contact', '=', false)
      .where('h.geocoding_status', '=', 'success')
      .where('h.lat', 'is not', null)
      .where('h.lng', 'is not', null)
      .where(isAtTheDoor('h'))
      .select(({ fn }) => fn.count<string>('dr.id').as('n'))
      .executeTakeFirst();
    return Number(row?.n ?? 0);
  }

  /** Buckets of requests that are NOT eligible, so the plan page can narrate why (guide, don't error). */
  public async getIneligibleBuckets(
    tenantId: string,
    trx?: Transaction<Models>,
  ): Promise<{ awaiting_geocode: number; geocode_failed: number; not_approved: number }> {
    const db = trx ?? this.db;
    const campaignId = this.campaignPin();
    const openRows = await db
      .selectFrom('delivery_requests as dr')
      .innerJoin('households as h', 'h.id', 'dr.household_id')
      .where('dr.tenant_id', '=', tenantId)
      .$if(campaignId !== null, (qb) => qb.where('dr.campaign_id', '=', campaignId))
      .where('dr.status', 'in', ['new', 'approved'])
      .select(['dr.status as status', 'h.geocoding_status as geo', 'h.type as position_type'])
      .execute();
    let awaiting = 0;
    let failed = 0;
    let notApproved = 0;
    for (const r of openRows) {
      if (r.status === 'new') notApproved++;
      else if (r.geo === 'failed' || r.position_type === APPROXIMATE_ADDRESS) failed++;
      else if (r.geo !== 'success') awaiting++;
    }
    return { awaiting_geocode: awaiting, geocode_failed: failed, not_approved: notApproved };
  }

  // ---- Queries moved out of DeliveriesController (pure moves, same SQL) ----

  /** Every request one turf carries, with what decides its per-door delivery state. */
  public async findStatesCarriedByTurf(
    tenantId: string,
    turfId: string,
  ): Promise<Pick<DeliveryRequestRow, 'household_id' | 'status' | 'skip_reason'>[]> {
    return this.db
      .selectFrom('delivery_requests')
      .select(['household_id', 'status', 'skip_reason'])
      .where('tenant_id', '=', tenantId)
      .where('turf_id', '=', turfId)
      .execute();
  }

  /**
   * The requests one turf carries at one household, whatever their status. Locked until the transaction
   * ends, so a delivery that staff or a colleague save at the same moment is seen and stays theirs.
   */
  public async findCarriedAtHousehold(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string; household_id: string },
  ): Promise<Pick<DeliveryRequestRow, 'id' | 'purpose' | 'status'>[]> {
    return trx
      .selectFrom('delivery_requests')
      .select(['id', 'purpose', 'status'])
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('household_id', '=', input.household_id)
      .forUpdate()
      .execute();
  }

  /** The delivered requests one turf carries at one household, the last one first. Locked until the transaction ends. */
  public async findDeliveredCarriedAtHousehold(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string; household_id: string },
  ): Promise<DeliveredRequest[]> {
    return trx
      .selectFrom('delivery_requests as dr')
      .select(['dr.id', 'dr.purpose', 'dr.delivered_by_person_id', LAST_CLOSED.as('delivered_at')])
      .where('dr.tenant_id', '=', input.tenant_id)
      .where('dr.turf_id', '=', input.turf_id)
      .where('dr.household_id', '=', input.household_id)
      .where('dr.status', '=', 'delivered')
      .orderBy(LAST_CLOSED, 'desc')
      .orderBy('dr.id', 'desc')
      .forUpdate()
      .execute();
  }

  /** The households at which one volunteer delivered a request that one turf carries. */
  public async findHouseholdsDeliveredBy(input: {
    tenant_id: string;
    turf_id: string;
    person_id: string;
  }): Promise<Set<string>> {
    const rows = await this.db
      .selectFrom('delivery_requests')
      .select('household_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('delivered_by_person_id', '=', input.person_id)
      .where('status', '=', 'delivered')
      .execute();
    return new Set(rows.map((r) => String(r.household_id)));
  }

  /** What one household has an open request for, in any campaign: it can have one of each kind. */
  public async findOpenPurposes(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string },
  ): Promise<Set<string>> {
    const rows = await trx
      .selectFrom('delivery_requests')
      .select('purpose')
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', '=', input.household_id)
      .where('status', 'in', ['new', 'approved'])
      .execute();
    return new Set(rows.map((r) => String(r.purpose)));
  }

  /** Set several requests to delivered and clear their "couldn't deliver" reason. */
  public async markManyDelivered(
    trx: Transaction<Models>,
    input: { tenant_id: string; ids: string[]; user_id: string; handover: Handover },
  ): Promise<void> {
    await trx
      .updateTable('delivery_requests')
      .set({
        status: 'delivered',
        skip_reason: null,
        ...input.handover,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /** Set several requests back to approved and clear their "couldn't deliver" reason. */
  public async markManyApproved(
    trx: Transaction<Models>,
    input: { tenant_id: string; ids: string[]; user_id: string },
  ): Promise<void> {
    await trx
      .updateTable('delivery_requests')
      .set({
        status: 'approved',
        skip_reason: null,
        ...NOT_DELIVERED,
        turf_id: TURF_STILL_DELIVERING,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /** Set one request to delivered and clear its "couldn't deliver" reason. */
  public async markOneDelivered(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string; user_id: string; handover: Handover },
  ): Promise<void> {
    await trx
      .updateTable('delivery_requests')
      .set({
        status: 'delivered',
        skip_reason: null,
        ...input.handover,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** Write a "couldn't deliver" reason on the open requests one turf carries at one household; returns how many rows changed. */
  public async setSkipReasonOnOpenCarried(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string; household_id: string; reason: string; user_id: string },
  ): Promise<number> {
    const result = await trx
      .updateTable('delivery_requests')
      .set({ skip_reason: input.reason, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('household_id', '=', input.household_id)
      .where('status', 'in', ['new', 'approved'])
      .executeTakeFirst();
    return Number(result?.numUpdatedRows ?? 0);
  }

  /** Which of these households already hold an open (new/approved) request of this purpose. */
  public async findHouseholdsWithOpenRequest(
    tenantId: string,
    householdIds: string[],
    purpose: 'yard_sign' | 'flyer',
  ): Promise<Pick<DeliveryRequestRow, 'household_id'>[]> {
    return this.db
      .selectFrom('delivery_requests')
      .select('household_id')
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', householdIds)
      .where('purpose', '=', purpose)
      .where('status', 'in', ['new', 'approved'])
      .execute();
  }

  /** Insert requests, skipping any row a unique index rejects; returns the rows actually inserted. */
  public async insertSkippingConflicts(
    values: OperationDataType<'delivery_requests', 'insert'>[],
  ): Promise<Pick<DeliveryRequestRow, 'id'>[]> {
    return this.db
      .insertInto('delivery_requests')
      .values(values)
      .onConflict((oc) => oc.doNothing())
      .returning('id')
      .execute();
  }

  /** The household and purpose of one request. */
  public async findHouseholdAndPurpose(
    tenantId: string,
    requestId: string,
  ): Promise<Pick<DeliveryRequestRow, 'household_id' | 'purpose'> | undefined> {
    return this.db
      .selectFrom('delivery_requests')
      .select(['household_id', 'purpose'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', requestId)
      .executeTakeFirst();
  }

  /** The campaigns these requests belong to, each once. */
  public async findCampaignIds(tenantId: string, ids: string[], trx?: Transaction<Models>): Promise<string[]> {
    const rows = await (trx ?? this.db)
      .selectFrom('delivery_requests')
      .select('campaign_id')
      .distinct()
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .where('campaign_id', 'is not', null)
      .execute();
    return rows.map((r) => String(r.campaign_id));
  }

  /** Which of these requests are not delivered yet. */
  public async findNotYetDelivered(
    trx: Transaction<Models>,
    tenantId: string,
    ids: string[],
  ): Promise<Pick<DeliveryRequestRow, 'id'>[]> {
    return trx
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .where('status', '!=', 'delivered')
      .execute();
  }

  /** The turf and household of each of these requests that a turf is carrying. */
  public async findCarriedDoors(
    trx: Transaction<Models>,
    tenantId: string,
    ids: string[],
  ): Promise<Pick<DeliveryRequestRow, 'turf_id' | 'household_id'>[]> {
    return trx
      .selectFrom('delivery_requests')
      .select(['turf_id', 'household_id'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .where('turf_id', 'is not', null)
      .execute();
  }

  /** The households one turf still carries an undelivered (new/approved) request for. */
  public async findHouseholdsWithOpenCarried(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string },
  ): Promise<Set<string>> {
    const rows = await trx
      .selectFrom('delivery_requests')
      .select('household_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('status', 'in', ['new', 'approved'])
      .execute();
    return new Set(rows.map((r) => String(r.household_id)));
  }

  /** Which of these households one turf still carries a request for, whatever its status. */
  public async findHouseholdsCarriedByTurf(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string; household_ids: string[] },
  ): Promise<Set<string>> {
    const carried = new Set<string>();
    for (const ids of chunk(input.household_ids)) {
      const rows = await trx
        .selectFrom('delivery_requests')
        .select('household_id')
        .where('tenant_id', '=', input.tenant_id)
        .where('turf_id', '=', input.turf_id)
        .where('household_id', 'in', ids)
        .execute();
      for (const r of rows) carried.add(String(r.household_id));
    }
    return carried;
  }

  /**
   * The staff status change: 'delivered' also clears the "couldn't deliver" reason, and
   * 'declined' / 'new' also clear the turf pointer. 'approved' clears a pointer to a turf that no
   * longer delivers to the house. A request that was delivered already keeps its time and volunteer.
   */
  public async setStatusForIds(
    trx: Transaction<Models>,
    input: { tenant_id: string; ids: string[]; status: SetDeliveryRequestStatusType['status']; user_id: string },
  ): Promise<void> {
    await trx
      .updateTable('delivery_requests')
      .set({
        status: input.status,
        ...(input.status === 'delivered'
          ? {
              skip_reason: null,
              delivered_at: sql<Date>`CASE WHEN status = 'delivered' THEN COALESCE(delivered_at, updated_at) ELSE now() END`,
              delivered_by_person_id: sql<
                string | null
              >`CASE WHEN status = 'delivered' THEN delivered_by_person_id END`,
            }
          : NOT_DELIVERED),
        ...(input.status === 'declined' || input.status === 'new' ? { turf_id: null } : {}),
        ...(input.status === 'approved' ? { turf_id: TURF_STILL_DELIVERING } : {}),
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /**
   * Whether a yard sign was handed over to this household in this campaign after `since`. A request
   * delivered before the time was stored counts from its last change.
   */
  public async hasSignDeliveredAfter(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string; campaign_id: string; since: Date },
  ): Promise<boolean> {
    const row = await trx
      .selectFrom('delivery_requests')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', '=', input.household_id)
      .where('campaign_id', '=', input.campaign_id)
      .where('purpose', '=', 'yard_sign')
      .where('status', '=', 'delivered')
      .where(({ fn }) => fn.coalesce('delivered_at', 'updated_at'), '>', input.since)
      .limit(1)
      .executeTakeFirst();
    return row != null;
  }

  /** The delivered yard-sign request handed over last, of one household in one campaign. Locked until the transaction ends. */
  public async findLatestDeliveredSignRequest(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string; campaign_id: string },
  ): Promise<DeliveredRequest | undefined> {
    return (
      trx
        .selectFrom('delivery_requests as dr')
        .select(['dr.id', 'dr.purpose', 'dr.delivered_by_person_id', LAST_CLOSED.as('delivered_at')])
        .where('dr.tenant_id', '=', input.tenant_id)
        .where('dr.household_id', '=', input.household_id)
        .where('dr.campaign_id', '=', input.campaign_id)
        // Yard signs only: the canvass door's undo must never find and revert a flyer
        // delivery on the same household — that record belongs to a different task.
        .where('dr.purpose', '=', 'yard_sign')
        .where('dr.status', '=', 'delivered')
        .orderBy(LAST_CLOSED, 'desc')
        .orderBy('dr.id', 'desc')
        .forUpdate()
        .executeTakeFirst()
    );
  }

  /**
   * One household's open yard-sign request in one campaign, or else the one delivered last. Locked like
   * `findCarriedAtHousehold`, for the same reason.
   */
  public async findLatestSignRequestForDelivery(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string; campaign_id: string },
  ): Promise<Pick<DeliveryRequestRow, 'id' | 'status'> | undefined> {
    return (
      trx
        .selectFrom('delivery_requests as dr')
        .select(['dr.id', 'dr.status'])
        .where('dr.tenant_id', '=', input.tenant_id)
        .where('dr.household_id', '=', input.household_id)
        .where('dr.campaign_id', '=', input.campaign_id)
        // The doorstep handover is a yard sign; a flyer request must be neither reused nor blocked.
        .where('dr.purpose', '=', 'yard_sign')
        .where('dr.status', 'in', ['new', 'approved', 'delivered'])
        .orderBy(OPEN_FIRST, 'desc')
        .orderBy(LAST_CLOSED, 'desc')
        .forUpdate()
        .executeTakeFirst()
    );
  }

  /** Insert a new yard-sign request recorded at the door; returns nothing when a unique index rejects it. */
  public async insertCanvassSignRequest(
    trx: Transaction<Models>,
    input: { tenant_id: string; campaign_id: string; household_id: string; person_id: string | null; user_id: string },
  ): Promise<Pick<DeliveryRequestRow, 'id'> | undefined> {
    return (
      trx
        .insertInto('delivery_requests')
        .values({
          tenant_id: input.tenant_id,
          campaign_id: input.campaign_id,
          household_id: input.household_id,
          person_id: input.person_id,
          web_form_id: null,
          source: 'canvass',
          status: 'new',
          purpose: 'yard_sign',
          notes: null,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })
        // Another campaign holds this household's open request. Writing into that campaign
        // from a turf this volunteer is not walking would be worse than recording nothing.
        .onConflict((oc) => oc.doNothing())
        .returning('id')
        .executeTakeFirst()
    );
  }

  /** The open (new/approved) requests of one campaign. */
  public async findOpenForCampaign(
    trx: Transaction<Models>,
    tenantId: string,
    campaignId: string,
  ): Promise<Pick<DeliveryRequestRow, 'id'>[]> {
    return trx
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('status', 'in', ['new', 'approved'])
      .execute();
  }

  /** Decline these requests and clear their turf pointer. */
  public async declineAndClearTurf(
    trx: Transaction<Models>,
    input: { tenant_id: string; ids: string[]; user_id: string },
  ): Promise<void> {
    await trx
      .updateTable('delivery_requests')
      // turf_id cleared as a belt over the per-turf release above — a declined request
      // must never read as "out for delivery" whatever carried it.
      .set({ status: 'declined', turf_id: null, ...NOT_DELIVERED, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /** The requester (person) of each of these requests that is for a yard sign. */
  public async findSignRequesters(
    trx: Transaction<Models>,
    tenantId: string,
    ids: string[],
  ): Promise<Pick<DeliveryRequestRow, 'id' | 'person_id'>[]> {
    return trx
      .selectFrom('delivery_requests')
      .select(['id', 'person_id'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .where('purpose', '=', 'yard_sign')
      .execute();
  }

  /** The household, requester and kind of each of these requests: where a standing change is logged, and as what. */
  public async findActivityTargets(
    tenantId: string,
    ids: string[],
    trx?: Transaction<Models>,
  ): Promise<Pick<DeliveryRequestRow, 'id' | 'household_id' | 'person_id' | 'purpose'>[]> {
    const db = trx ?? this.db;
    return db
      .selectFrom('delivery_requests')
      .select(['id', 'household_id', 'person_id', 'purpose'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .execute();
  }
}
