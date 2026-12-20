import type { Selectable } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** The household a workspace keeps its address-less people in. */
export type TenantPlaceholderHousehold = Pick<Selectable<Models['tenants']>, 'placeholder_household_id'>;

export class DemoRepo extends BaseRepository<'tenants'> {
  constructor() {
    super('tenants');
  }

  /** The workspace's placeholder household id. */
  public findPlaceholderHousehold(tenant_id: string): Promise<TenantPlaceholderHousehold | undefined> {
    return this.db
      .selectFrom('tenants')
      .select(['placeholder_household_id'])
      .where('id', '=', tenant_id)
      .executeTakeFirst();
  }
}
