import type { Selectable, Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { exactChamberFirst } from '../../../lib/gis/boundary-set-order';
import type { SeatAreaSuggestionsType } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

type CampaignAreaRow = Selectable<Models['campaign_areas']>;
type BoundarySetRow = Selectable<Models['boundary_sets']>;

/**
 * The areas a campaign represents (`campaign_areas`), plus the reads of `boundary_sets` the
 * campaign form needs to offer and to check those areas.
 */
export class CampaignAreasRepo extends BaseRepository<'campaign_areas'> {
  constructor() {
    super('campaign_areas');
  }

  /** One campaign's areas, ordered by name. */
  public findAreasForCampaign(input: {
    tenant_id: string;
    campaign_id: string;
  }): Promise<Pick<CampaignAreaRow, 'id' | 'name' | 'code' | 'set_id'>[]> {
    return this.db
      .selectFrom('campaign_areas')
      .select(['id', 'name', 'code', 'set_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .orderBy('name')
      .execute();
  }

  /** Every campaign's area names for the tenant, ordered by name. */
  public findAreaNamesForTenant(tenant_id: string): Promise<Pick<CampaignAreaRow, 'campaign_id' | 'name'>[]> {
    return this.db
      .selectFrom('campaign_areas')
      .select(['campaign_id', 'name'])
      .where('tenant_id', '=', tenant_id)
      .orderBy('name')
      .execute();
  }

  /** Remove all of one campaign's areas. */
  public async deleteAreasForCampaign(
    input: { tenant_id: string; campaign_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .deleteFrom('campaign_areas')
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .execute();
  }

  /** Insert the given areas for one campaign. */
  public async insertAreasForCampaign(
    input: {
      tenant_id: string;
      campaign_id: string;
      user_id: string;
      areas: readonly { name: string; set_id: string | null; code: string | null }[];
    },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .insertInto('campaign_areas')
      .values(
        input.areas.map((row) => ({
          tenant_id: input.tenant_id,
          campaign_id: input.campaign_id,
          name: row.name,
          set_id: row.set_id,
          code: row.code,
          createdby_id: input.user_id,
        })),
      )
      .execute();
  }

  /**
   * The tenant's seat-area boundary sets for a jurisdiction. A region or chamber, when given,
   * keeps the sets that name the same one and the sets that name none. The map that decides whether an
   * address is in the campaign's territory (`resolveSeatSetId`) comes first.
   */
  public findSeatAreaSets(input: {
    tenant_id: string;
    jurisdiction: SeatAreaSuggestionsType['jurisdiction'];
    region: string | undefined;
    chamber: SeatAreaSuggestionsType['chamber'];
  }): Promise<Pick<BoundarySetRow, 'id' | 'label' | 'region'>[]> {
    let query = this.db
      .selectFrom('boundary_sets')
      .select(['id', 'label', 'region'])
      .where('tenant_id', '=', input.tenant_id)
      .where('role', '=', 'seat_area')
      .where('jurisdiction', '=', input.jurisdiction);

    const region = input.region;
    if (region) {
      query = query.where((eb) => eb.or([eb('region', 'is', null), eb('region', '=', region)]));
    }
    if (input.chamber) {
      query = query.where((eb) => eb.or([eb('chamber', 'is', null), eb('chamber', '=', input.chamber ?? null)]));
    }

    return query
      .orderBy(exactChamberFirst(input.chamber ?? null), 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
  }

  /** The ids, out of those given, of boundary sets that belong to the tenant. */
  public findOwnedBoundarySetIds(
    input: { tenant_id: string; ids: string[] },
    trx: Transaction<Models>,
  ): Promise<Pick<BoundarySetRow, 'id'>[]> {
    return trx
      .selectFrom('boundary_sets')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }
}
