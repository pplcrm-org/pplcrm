import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';

import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { toTRPCError } from '../../../errors/to-trpc-errors';
import { SettingsRepo } from '../repositories/settings.repo';

/**
 * Reads which campaign a workspace currently has selected (the `current_campaign` setting). Other
 * modules (households, persons) call this instead of constructing `SettingsController`.
 */
export class CurrentCampaignService {
  constructor(private readonly repo: SettingsRepo = new SettingsRepo()) {}

  public async getCurrentCampaignId(auth: IAuthKeyPayload): Promise<string> {
    const row = await this.repo.getByKey({
      tenant_id: auth.tenant_id,
      key: 'current_campaign',
    });

    if (!row) {
      throw toTRPCError(new NotFoundError('Current campaign setting not found.'));
    }

    const value = row.value;

    if (typeof value === 'number' || typeof value === 'string') {
      return String(value);
    }

    if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
      const id = (value as Record<string, unknown>)['id'];
      if (typeof id === 'number' || typeof id === 'string') {
        return String(id);
      }
    }

    throw toTRPCError(new BadRequestError('Current campaign setting is malformed.'));
  }
}
