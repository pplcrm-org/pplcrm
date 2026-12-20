import type { Selectable } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { BoundaryViewportType } from '../../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { BaseRepository } from '../../../lib/base.repo';

type HouseholdRow = Selectable<Models['households']>;

/** A row count as the database driver returns it. */
type RowCount = string | number | bigint;

/** How many households of a workspace have coordinates, and the rectangle that contains them all. */
export interface LocatedHouseholdExtent {
  cnt: RowCount;
  min_lat: unknown;
  max_lat: unknown;
  min_lng: unknown;
  max_lng: unknown;
}

/** One square of the density grid: how many households are in it and their average position. */
export interface HouseholdGridCell {
  cnt: RowCount;
  avg_lat: unknown;
  avg_lng: unknown;
}

/**
 * The household reads of the boundaries module: where the located households of a workspace are.
 * The `households` table belongs to the households module; these queries only read it.
 */
export class BoundaryHouseholdsRepo extends BaseRepository<'households'> {
  constructor() {
    super('households');
  }

  /** The count of located households in the workspace and the extent of their coordinates. */
  public locatedExtent(tenantId: string): Promise<LocatedHouseholdExtent | undefined> {
    return this.db
      .selectFrom('households')
      .select(({ fn }) => [
        fn.countAll().as('cnt'),
        fn.min('lat').as('min_lat'),
        fn.max('lat').as('max_lat'),
        fn.min('lng').as('min_lng'),
        fn.max('lng').as('max_lng'),
      ])
      .where('tenant_id', '=', tenantId)
      .where('lat', 'is not', null)
      .where('lng', 'is not', null)
      .executeTakeFirst();
  }

  /** The count of households whose coordinates fall inside one rectangle. */
  public countInView(tenantId: string, view: BoundaryViewportType): Promise<{ cnt: RowCount } | undefined> {
    return this.db
      .selectFrom('households')
      .select(({ fn }) => [fn.countAll().as('cnt')])
      .where('tenant_id', '=', tenantId)
      .where('lat', '>=', view.south)
      .where('lat', '<=', view.north)
      .where('lng', '>=', view.west)
      .where('lng', '<=', view.east)
      .executeTakeFirst();
  }

  /** Up to `limit` located households, in id order, inside the rectangle or in the whole workspace. */
  public listLocated(
    tenantId: string,
    view: BoundaryViewportType | null,
    limit: number,
  ): Promise<Pick<HouseholdRow, 'id' | 'lat' | 'lng' | 'street_num' | 'street1' | 'city'>[]> {
    const base = this.db
      .selectFrom('households')
      .select(['id', 'lat', 'lng', 'street_num', 'street1', 'city'])
      .where('tenant_id', '=', tenantId)
      .where('lat', 'is not', null)
      .where('lng', 'is not', null);
    const query = view
      ? base
          .where('lat', '>=', view.south)
          .where('lat', '<=', view.north)
          .where('lng', '>=', view.west)
          .where('lng', '<=', view.east)
      : base;

    return query.orderBy('id', 'asc').limit(limit).execute();
  }

  /** Households inside the rectangle, counted into grid squares of the given size in degrees. */
  public gridCells(
    tenantId: string,
    view: BoundaryViewportType,
    latCell: number,
    lngCell: number,
  ): Promise<HouseholdGridCell[]> {
    return (
      this.db
        .selectFrom('households')
        .where('tenant_id', '=', tenantId)
        .where('lat', '>=', view.south)
        .where('lat', '<=', view.north)
        .where('lng', '>=', view.west)
        .where('lng', '<=', view.east)
        .select(({ fn }) => [fn.countAll().as('cnt'), fn.avg('lat').as('avg_lat'), fn.avg('lng').as('avg_lng')])
        // Grouped by the square each household falls in, but the square itself is never selected: the
        // browser draws the bubble at the average position below, and the square number would only be
        // bytes on the wire nothing reads.
        .groupBy([sql`floor(${sql.ref('lat')} / ${latCell})`, sql`floor(${sql.ref('lng')} / ${lngCell})`])
        .execute()
    );
  }

  /** The count of located households in the workspace. */
  public countLocated(tenantId: string): Promise<{ cnt: RowCount } | undefined> {
    return this.db
      .selectFrom('households')
      .select(({ fn }) => [fn.countAll().as('cnt')])
      .where('tenant_id', '=', tenantId)
      .where('lat', 'is not', null)
      .where('lng', 'is not', null)
      .executeTakeFirst();
  }

  /** One page of located households in id order, starting after `cursor` when one is given. */
  public locatedPage(
    tenantId: string,
    cursor: string | null,
    pageSize: number,
  ): Promise<Pick<HouseholdRow, 'id' | 'lat' | 'lng'>[]> {
    let query = this.db
      .selectFrom('households')
      .select(['id', 'lat', 'lng'])
      .where('tenant_id', '=', tenantId)
      .where('lat', 'is not', null)
      .where('lng', 'is not', null)
      .orderBy('id', 'asc')
      .limit(pageSize);
    if (cursor !== null) query = query.where('id', '>', cursor);

    return query.execute();
  }
}
