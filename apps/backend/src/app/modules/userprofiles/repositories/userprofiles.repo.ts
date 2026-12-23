import type { Selectable, Transaction, Updateable } from 'kysely';

import type { QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { parseProfilePreferences } from '../../../lib/profile-preferences';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

export class UserProfiles extends BaseRepository<'profiles'> {
  constructor() {
    super('profiles');
  }

  public async getOneByAuthId(
    auth_id: string,
    options?: QueryParams<'profiles'>,
    trx?: Transaction<Models>,
  ): Promise<Selectable<Models['profiles']> | undefined> {
    return this.getSelectWithColumns(options, trx).where('auth_id', '=', auth_id).executeTakeFirst() as Promise<
      Selectable<Models['profiles']> | undefined
    >;
  }

  /**
   * Changes part of a user's preferences: `change` gets what is stored and returns what to store. The
   * row stays locked in between, so a tour step, a campaign switch and a notification choice saved at
   * the same moment are all kept. Never write `preferences` from a profile that was read earlier.
   *
   * Returns the stored preferences, or undefined when the user has no profile.
   */
  public async changePreferences(
    input: { tenant_id: string; auth_id: string; updatedby_id: string },
    change: (current: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    return this.transaction().execute(async (trx) => {
      const profile = await trx
        .selectFrom('profiles')
        .select(['id', 'preferences'])
        .where('tenant_id', '=', input.tenant_id)
        .where('auth_id', '=', input.auth_id)
        .forUpdate()
        .executeTakeFirst();
      if (!profile) return undefined;

      const next = change(parseProfilePreferences(profile.preferences) ?? {});
      const row = {
        preferences: JSON.stringify(next),
        updatedby_id: input.updatedby_id,
        updated_at: new Date(),
      } as Updateable<Models['profiles']>;
      await trx
        .updateTable('profiles')
        .set(row)
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', profile.id)
        .execute();
      return next;
    });
  }
}
