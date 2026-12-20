import type { IAuthKeyPayload, getAllOptionsType } from '../../../../../../../libs/common/src';

import type { QueryParams } from '../../../lib/base.repo';
import { PersonsRepo } from '../repositories/persons.repo';

/**
 * The people grid query. Other modules (lists) call this instead of constructing
 * `PersonsController`. It is separate from `PersonsService` because that class builds a dozen
 * repositories and a storage client that a read of the grid does not use.
 */
export class PersonsReadService {
  constructor(private readonly repo: PersonsRepo = new PersonsRepo()) {}

  public getAllWithAddress(
    auth: IAuthKeyPayload,
    options?: getAllOptionsType,
  ): Promise<{ rows: { [x: string]: unknown }[]; count: number }> {
    const { tags, ...queryParams } = options || {};
    return this.repo.getAllWithAddress({
      tenant_id: auth.tenant_id,
      options: queryParams as QueryParams<'persons' | 'households' | 'tags' | 'map_peoples_tags'>,
      tags,
    });
  }
}
