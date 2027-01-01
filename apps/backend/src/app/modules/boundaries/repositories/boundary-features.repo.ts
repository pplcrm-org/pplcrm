import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

/** What tells one area of a layer from another. Names can repeat, and codes are optional. */
export interface AreaIdentity {
  name: string;
  code: string | null;
}

export class BoundaryFeaturesRepo extends BaseRepository<'boundary_features'> {
  constructor() {
    super('boundary_features');
  }

  public async findById(tenantId: string, id: string, trx?: Transaction<Models>) {
    return this.getSelect(trx).selectAll().where('tenant_id', '=', tenantId).where('id', '=', id).executeTakeFirst();
  }

  /** The same row, locked until the transaction ends, so that two edits of one area follow each other. */
  public async lockById(tenantId: string, id: string, trx: Transaction<Models>) {
    return this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
  }

  public async countForSet(tenantId: string, setId: string, trx?: Transaction<Models>): Promise<number> {
    const row = await this.getSelect(trx)
      .select(({ fn }) => [fn.countAll().as('cnt')])
      .where('tenant_id', '=', tenantId)
      .where('set_id', '=', setId)
      .executeTakeFirst();
    return Number(row?.cnt ?? 0);
  }

  /** How much outline data the areas of the whole workspace hold. Published maps have no rows here. */
  public async totalBytes(tenantId: string, trx: Transaction<Models>): Promise<number> {
    const row = await this.getSelect(trx)
      .select(({ fn }) => [fn.sum('geometry_bytes').as('bytes')])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    return Number(row?.bytes ?? 0);
  }

  /** Insert a parsed upload's areas. Chunked, because one file may carry thousands of them. */
  public async insertForSet(
    rows: OperationDataType<'boundary_features', 'insert'>[],
    trx?: Transaction<Models>,
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.addManyChunked({ rows }, trx);
  }

  public async deleteById(tenantId: string, id: string, trx?: Transaction<Models>): Promise<boolean> {
    const result = await this.getDelete(trx).where('tenant_id', '=', tenantId).where('id', '=', id).executeTakeFirst();
    return Number(result?.numDeletedRows ?? 0) > 0;
  }

  /**
   * Take a deleted area away from the households that were in it. Call this after the area itself was
   * deleted: when another area of the layer has the same name and code, the answers stay.
   */
  public async removeAreaFromHouseholds(
    input: { tenant_id: string; set_id: string; area: AreaIdentity },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, set_id, area } = input;
    const same = await this.getSelect(trx)
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('set_id', '=', set_id)
      .where('name', '=', area.name)
      .where('code', 'is not distinct from', area.code)
      .limit(1)
      .executeTakeFirst();
    if (same) return;
    await trx
      .deleteFrom('household_districts')
      .where('tenant_id', '=', tenant_id)
      .where('set_id', '=', set_id)
      .where('name', '=', area.name)
      .where('code', 'is not distinct from', area.code)
      .execute();
  }

  /**
   * Move the turfs that were cut from an area to the area's new name. A turf records its area by
   * name (`turfs.boundary_name`), so the turfs of the layer `set_id` named `from.name` are set to `to`.
   *
   * When another area of the layer has the old name too, only the turfs with a door in the renamed
   * area move, which its code tells. Call this after the area itself was renamed.
   */
  public async renameAreaOnTurfs(
    input: { tenant_id: string; set_id: string; from: AreaIdentity; to: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, set_id, from } = input;
    await trx
      .updateTable('turfs')
      .set({ boundary_name: input.to })
      .where('tenant_id', '=', tenant_id)
      .where('boundary_set_id', '=', set_id)
      .where('boundary_name', '=', from.name)
      .where((eb) =>
        eb.or([
          eb.not(
            eb.exists(
              eb
                .selectFrom('boundary_features as other')
                .select('other.id')
                .where('other.tenant_id', '=', tenant_id)
                .where('other.set_id', '=', set_id)
                .where('other.name', '=', from.name),
            ),
          ),
          eb.exists(
            eb
              .selectFrom('turf_households as th')
              .innerJoin('household_districts as hd', (join) =>
                join.onRef('hd.household_id', '=', 'th.household_id').onRef('hd.tenant_id', '=', 'th.tenant_id'),
              )
              .select('th.household_id')
              .where('th.tenant_id', '=', tenant_id)
              .whereRef('th.turf_id', '=', 'turfs.id')
              .where('hd.set_id', '=', set_id)
              .where('hd.name', '=', from.name)
              .where('hd.code', 'is not distinct from', from.code),
          ),
        ]),
      )
      .execute();
  }

  /**
   * Give the campaigns that represent an area its new name and code. A campaign keeps a copy of both
   * (`campaign_areas`), and with the old ones its own households would read as outside its territory.
   * Only areas chosen from this layer: a typed name (no `set_id`) refers to no map.
   *
   * A campaign may already represent another area of the new name, and holds each name once. Its area of
   * the old name is then removed, and the one it keeps covers every area of that name on this layer.
   */
  public async updateAreaOnCampaigns(
    input: { tenant_id: string; set_id: string; from: AreaIdentity; to: AreaIdentity },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, set_id, from, to } = input;
    const sameName = (column: string, name: string) =>
      sql<boolean>`lower(btrim(${sql.ref(column)})) = lower(btrim(${name}::text))`;

    const areas = await trx
      .selectFrom('campaign_areas')
      .select(['id', 'campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('set_id', '=', set_id)
      .where(sameName('name', from.name))
      .where((eb) => eb.or([eb('code', 'is', null), eb('code', 'is not distinct from', from.code)]))
      .forUpdate()
      .execute();

    for (const area of areas) {
      const holder = await trx
        .selectFrom('campaign_areas')
        .select(['id', 'set_id'])
        .where('tenant_id', '=', tenant_id)
        .where('campaign_id', '=', area.campaign_id)
        .where('id', '<>', area.id)
        .where(sameName('name', to.name))
        .executeTakeFirst();
      if (!holder) {
        await trx
          .updateTable('campaign_areas')
          .set({ name: to.name, code: to.code })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', area.id)
          .execute();
        continue;
      }
      await trx.deleteFrom('campaign_areas').where('tenant_id', '=', tenant_id).where('id', '=', area.id).execute();
      if (holder.set_id != null && String(holder.set_id) === set_id) {
        await trx
          .updateTable('campaign_areas')
          .set({ code: null })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', holder.id)
          .execute();
      }
    }
  }
}
