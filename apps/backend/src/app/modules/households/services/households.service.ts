import type { Selectable } from 'kysely';

import type { IAuthKeyPayload, UpdateHouseholdsType, getAllOptionsType } from '../../../../../../../libs/common/src';
import { slugifyRecordName } from '../../../../../../../libs/common/src';

import type { QueryParams } from '../../../lib/base.repo';
import {
  fingerprintFull,
  fingerprintGeocodeRequest,
  fingerprintStreet,
  hasAddress,
  HOUSEHOLD_ADDRESS_FIELDS,
  isBlankAddress,
  isIncompleteAddress,
} from '../../../lib/address-normalize';
import { enqueueGeocodeJobs, isWaitingForGeocodeLimit } from '../../../lib/gis/geocode-queue';
import { hasPlanFeature } from '../../../lib/plan-gate';
import { uniqueSlug } from '../../../lib/slug';
import { HouseholdRelatedRecordsRepo } from '../repositories/household-related-records.repo';
import { HouseholdRepo } from '../repositories/households.repo';
import { applyHouseholdMatches, matchHouseholdBoundaries } from '../../../lib/gis/boundary-match';
import { BaseController } from '../../../lib/base.controller';
import { BadRequestError, ForbiddenError } from '../../../errors/app-errors';
import { CurrentCampaignService } from '../../settings/services/current-campaign.service';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../../logger';

/** A household row as the repository reads it. */
type HouseholdRow = NonNullable<Awaited<ReturnType<HouseholdRepo['getOneById']>>>;

/** One household as the record page reads it: the row plus the three values worked out for it. */
export type HouseholdDetail = HouseholdRow & {
  is_placeholder: boolean;
  electoral_areas: Awaited<ReturnType<HouseholdRepo['getElectoralAreas']>>;
  geocoding_over_limit: boolean;
};

/**
 * The columns that describe where an address was found on the map, and when that position was tested
 * against the boundary maps. They are only true of that address.
 */
const CLEARED_LOCATION = {
  lat: null,
  lng: null,
  formatted_address: null,
  type: null,
  boundary_checked_at: null,
} as const;

function assertHasAddress(row: object): void {
  if (!hasAddress(row)) throw new BadRequestError('Enter an address for this household.');
}

/** What an address edit does to the household's place on the map. */
type LocationChange =
  /** The edit brought coordinates the household did not have. */
  | { kind: 'located'; lat: number; lng: number }
  /** The address is a different one, and the stored coordinates belong to the old one. */
  | { kind: 'moved' }
  /** The same building: whatever is stored still holds. */
  | { kind: 'unchanged' };

function locationChange(
  stored: Partial<Selectable<Models['households']>> | undefined,
  row: OperationDataType<'households', 'update'>,
): LocationChange {
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  const hasCoordinates = Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;
  // The edit form sends the stored coordinates back with every save, so equal ones are not new.
  if (hasCoordinates && !(Number(stored?.lat) === lat && Number(stored?.lng) === lng)) {
    return { kind: 'located', lat, lng };
  }
  const sameBuilding =
    stored !== undefined && fingerprintGeocodeRequest(stored) === fingerprintGeocodeRequest({ ...stored, ...row });
  return { kind: sameBuilding ? 'unchanged' : 'moved' };
}

/** The fields of a new household, other than its address, that a person can type. */
const TYPED_HOUSEHOLD_FIELDS = ['home_phone', 'notes'] as const;

/** The household that was at the address already. `not_saved` names the typed fields it holds another value for. */
export interface ExistingHousehold {
  id: string;
  already_existed: true;
  not_saved: Array<(typeof TYPED_HOUSEHOLD_FIELDS)[number]>;
}

/** What `addHousehold` answers: the household already at that address, or the new row. */
export type AddHouseholdResult =
  | ExistingHousehold
  | (Awaited<ReturnType<HouseholdRepo['add']>> & { already_existed?: undefined; not_saved?: undefined });

export interface HouseholdsServiceDeps {
  /** `HouseholdsController` passes the repositories it already holds, so both share one of each. */
  readonly repo?: HouseholdRepo;
  readonly relatedRepo?: HouseholdRelatedRecordsRepo;
  /**
   * Reads the workspace's current campaign id, which `addHousehold` stamps on a new household.
   * `HouseholdsController` passes its settings lookup. Without it `addHousehold` throws: this file
   * must not construct the settings controller, so there is no lookup to fall back on.
   */
  readonly getCurrentCampaignId?: (auth: IAuthKeyPayload) => Promise<string>;
  /**
   * How `update` re-reads the household it has just changed. `HouseholdsController` passes its own
   * `getOneById`, so replacing that method on the controller (specs do) also replaces what
   * `update` calls. Without it the service's own `getOneById` is used.
   */
  readonly getOneById?: (input: { tenant_id: string; id: string }) => Promise<HouseholdDetail | undefined>;
}

/**
 * The household operations other modules need: adding a household (the donor portal), updating one
 * (the donor portal) and the grid read with its count (lists). `HouseholdsController` delegates
 * its methods of the same names here.
 */
export class HouseholdsService {
  private readonly repo: HouseholdRepo;
  private readonly relatedRepo: HouseholdRelatedRecordsRepo;
  /** The generic insert and update, each with its activity-log entry, exactly as the controller inherits them. */
  private readonly crud: BaseController<'households', HouseholdRepo>;
  private readonly currentCampaignId: (auth: IAuthKeyPayload) => Promise<string>;
  private readonly readHousehold: (input: { tenant_id: string; id: string }) => Promise<HouseholdDetail | undefined>;

  constructor(deps: HouseholdsServiceDeps = {}) {
    this.repo = deps.repo ?? new HouseholdRepo();
    this.relatedRepo = deps.relatedRepo ?? new HouseholdRelatedRecordsRepo();
    this.crud = new BaseController<'households', HouseholdRepo>(this.repo);
    this.currentCampaignId =
      deps.getCurrentCampaignId ??
      ((auth: IAuthKeyPayload): Promise<string> => new CurrentCampaignService().getCurrentCampaignId(auth));
    this.readHousehold = deps.getOneById ?? ((input): Promise<HouseholdDetail | undefined> => this.getOneById(input));
  }

  private getRepo(): HouseholdRepo {
    return this.repo;
  }

  public async addHousehold(payload: UpdateHouseholdsType, auth: IAuthKeyPayload): Promise<AddHouseholdResult> {
    assertHasAddress(payload);
    const campaign_id = await this.currentCampaignId(auth);

    const fp_street = fingerprintStreet({
      street_num: payload.street_num,
      street1: payload.street1,
      street2: payload.street2,
    });
    const fp_full = fingerprintFull({
      apt: payload.apt,
      street_num: payload.street_num,
      street1: payload.street1,
      street2: payload.street2,
      city: payload.city,
      state: payload.state,
      zip: payload.zip,
      country: payload.country,
    });

    // Try to dedupe: find an existing household at exactly this address
    if (fp_full) {
      const existing = await this.getRepo().findByFingerprint({ tenant_id: auth.tenant_id, fp_full });
      if (existing?.id) return this.addToExistingHousehold(String(existing.id), payload, auth);
    }

    // Record slug for /households/:slug URLs (spec §1) — shared strategy in lib/slug.ts.
    const slug = await uniqueSlug(
      slugifyRecordName(`${payload.street_num ?? ''} ${payload.street1 ?? ''}`, 'household'),
      (candidate) => this.getRepo().slugExists(auth.tenant_id, candidate),
    );

    const row = {
      ...payload,
      slug,
      address_fp_street: fp_street,
      address_fp_full: fp_full,
      campaign_id,
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    };
    return this.crud.add(row as OperationDataType<'households', 'insert'>);
  }

  /**
   * Adding a household at an address that has one already: the typed phone and notes go into the
   * fields that household has blank. A value it holds is kept, and the answer names what was not saved.
   */
  private async addToExistingHousehold(
    id: string,
    payload: UpdateHouseholdsType,
    auth: IAuthKeyPayload,
  ): Promise<ExistingHousehold> {
    const stored: Partial<Selectable<Models['households']>> | undefined = await this.getRepo().getOneById({
      id,
      tenant_id: auth.tenant_id,
    });
    const filled: Partial<Record<(typeof TYPED_HOUSEHOLD_FIELDS)[number], string>> = {};
    const not_saved: ExistingHousehold['not_saved'] = [];
    for (const field of TYPED_HOUSEHOLD_FIELDS) {
      const typed = payload[field];
      if (!typed || typed === stored?.[field]) continue;
      if (stored?.[field]) not_saved.push(field);
      else filled[field] = typed;
    }
    if (Object.keys(filled).length > 0) {
      await this.crud.update({
        tenant_id: auth.tenant_id,
        id,
        row: { ...filled, updatedby_id: auth.user_id } as OperationDataType<'households', 'update'>,
      });
    }
    return { id, already_existed: true, not_saved };
  }

  /** One household for its record page: the row, whether it is the placeholder, its electoral areas and whether its lookup waits on a daily limit. */
  public async getOneById(input: { tenant_id: string; id: string }): Promise<HouseholdDetail | undefined> {
    const household = await this.getRepo().getOneById({ id: input.id, tenant_id: input.tenant_id });
    if (!household) return undefined;

    const tenantRow = await this.relatedRepo.findPlaceholderHousehold(input.tenant_id);

    const is_placeholder = tenantRow?.placeholder_household_id
      ? String(tenantRow.placeholder_household_id) === String(household.id)
      : false;

    // Every boundary this address falls inside — a federal riding AND a municipal ward AND a
    // precinct can all be true at the same time, which is why this is a list and not three fields.
    // The detail page renders one row per entry and needs the map's name next to the area's, since
    // "Ward 4" on its own does not say which map drew it.
    const electoral_areas = await this.getRepo().getElectoralAreas(input.tenant_id, input.id);

    // True while this address waits because a daily limit on paid lookups is used up.
    const geocoding_over_limit =
      household.geocoding_status === 'pending' && (await isWaitingForGeocodeLimit(this.getRepo().db, input.tenant_id));

    return {
      ...household,
      is_placeholder,
      electoral_areas,
      geocoding_over_limit,
    };
  }

  public async update(input: {
    tenant_id: string;
    id: string;
    row: OperationDataType<'households', 'update'>;
  }): Promise<Awaited<ReturnType<HouseholdRepo['update']>>> {
    const placeholders = await this.getRepo().getPlaceholderIds(input.tenant_id, [input.id]);
    if (placeholders.has(input.id)) {
      throw new ForbiddenError('The placeholder household cannot be edited.');
    }

    const keys = Object.keys(input.row || {});
    const affectsAddress = HOUSEHOLD_ADDRESS_FIELDS.some((field) => keys.includes(field));

    // Compared with the row as it is now, so this has to happen before the update.
    const stored = affectsAddress
      ? await this.getRepo().getOneById({ id: input.id, tenant_id: input.tenant_id })
      : undefined;
    // A household that is gone is reported as such by the update itself.
    if (stored) assertHasAddress({ ...stored, ...input.row });
    const location = affectsAddress ? locationChange(stored, input.row) : null;
    let row = input.row;
    if (location?.kind === 'moved') {
      row = { ...row, ...CLEARED_LOCATION };
    } else if (location?.kind === 'located') {
      row = { ...row, boundary_checked_at: null };
    } else if (location?.kind === 'unchanged') {
      row = { ...row };
      for (const key of ['lat', 'lng', 'formatted_address', 'type'] as const) delete row[key];
    }

    // Perform the main update without fingerprint columns first
    const result = await this.crud.update({ ...input, row });

    // Attempt fingerprint recompute in a separate, non-fatal step
    if (location) {
      try {
        const current = await this.readHousehold({ tenant_id: input.tenant_id, id: input.id });
        const merged = { ...current, ...row };

        // Left out when the building is the same, which keeps the stored status.
        let geocoding_status: string | undefined;
        if (location.kind === 'moved') {
          geocoding_status = isBlankAddress(merged) || isIncompleteAddress(merged) ? 'failed' : 'pending';
          // The areas came from the old address. A plan without lookups would keep them for good.
          try {
            await applyHouseholdMatches(this.getRepo().db, input.tenant_id, input.id, []);
          } catch (err) {
            logger.error({ err }, 'Failed to clear the electoral areas of a household that changed address');
          }
        }

        // Autocomplete supplied coordinates with the edit, so the address is already located and
        // there is nothing to look up. Match it against the workspace's boundary sets right here:
        // point-in-polygon is pure processor work with no external call and nothing billed, so it
        // is safe on the request path the moment coordinates exist. The paid half — turning an
        // address into coordinates — is only ever queued, below.
        // Without boundary maps in the plan nothing is matched, and the areas of the old position go.
        if (location.kind === 'located') {
          const { lat, lng } = location;
          const { db } = this.getRepo();
          geocoding_status = 'success';
          try {
            if (await hasPlanFeature(db, input.tenant_id, 'boundaryMaps')) {
              await matchHouseholdBoundaries(db, input.tenant_id, input.id, lat, lng);
            } else {
              await applyHouseholdMatches(db, input.tenant_id, input.id, []);
            }
          } catch (err) {
            logger.error({ err }, 'Failed to match household coordinates to boundary sets during update');
          }
        }

        // Address change is a household "rename" — regenerate the record slug (spec §1).
        const slug = await uniqueSlug(
          slugifyRecordName(`${merged.street_num ?? ''} ${merged.street1 ?? ''}`, 'household'),
          (candidate) => this.getRepo().slugExists(input.tenant_id, candidate, input.id),
        );

        const fpRow: Record<string, unknown> = {
          slug,
          address_fp_street: fingerprintStreet({
            street_num: merged.street_num,
            street1: merged.street1,
            street2: merged.street2,
          }),
          address_fp_full: fingerprintFull({
            apt: merged.apt,
            street_num: merged.street_num,
            street1: merged.street1,
            street2: merged.street2,
            city: merged.city,
            state: merged.state,
            zip: merged.zip,
            country: merged.country,
          }),
          ...(geocoding_status ? { geocoding_status } : {}),
        };
        await this.crud.update({ ...input, row: fpRow as unknown as OperationDataType<'households', 'update'> });

        // Queue geocoding (plan-gated + limited per day — see lib/gis/geocode-queue.ts) when the
        // address changed into a geocodable state.
        if (geocoding_status === 'pending') {
          await enqueueGeocodeJobs(this.getRepo().db, input.tenant_id, [input.id]);
        }
        // Duplicate maintenance is only calculated nightly
      } catch (err) {
        logger.error({ err }, 'Failed to update address fingerprint and queue duplicates maintenance');
      }
    }

    return result;
  }

  public getAllWithPeopleCount(
    auth: IAuthKeyPayload,
    options?: getAllOptionsType,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const { tags, ...queryParams } = options || {};
    return this.getRepo().getAllWithPeopleCount({
      tenant_id: auth.tenant_id,
      options: queryParams as QueryParams<'households' | 'tags' | 'map_households_tags' | 'persons'>,
      tags,
    });
  }
}
