import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { BadRequestError } from '../../../errors/app-errors';
import { HouseholdsServiceBase } from './households-service.base';

export class HouseholdDuplicatesService extends HouseholdsServiceBase {
  public async getPotentialDuplicates(auth: IAuthKeyPayload, options?: { page?: number; pageSize?: number }) {
    return this.getRepo().getPotentialDuplicates(auth.tenant_id, options);
  }

  public async mergeHouseholds(target_id: string, source_id: string, auth: IAuthKeyPayload) {
    // A merge deletes the source household, so merging the tenant's placeholder household away
    // would clear `tenants.placeholder_household_id` (that foreign key is ON DELETE SET NULL).
    // Nothing recreates it, and without it deleting any household that still has members fails
    // on the persons.household_id foreign key. Merging INTO it is refused for the same reason it
    // cannot be edited: it is not a real address, it is the holding pen for people who have none.
    const placeholders = await this.getRepo().getPlaceholderIds(auth.tenant_id, [target_id, source_id]);
    if (placeholders.size > 0) {
      throw new BadRequestError(
        'The placeholder household holds people who have no address yet and cannot be merged. Move those people into a real household first.',
      );
    }

    return this.getRepo().mergeHouseholds({
      tenant_id: auth.tenant_id,
      target_id,
      source_id,
      user_id: auth.user_id,
    });
  }

  public async getLastFingerprintRecomputation(tenantId: string): Promise<{ lastRunAt: string | null }> {
    const job = await this.relatedRepo.findLatestFingerprintJob(tenantId);

    return { lastRunAt: job?.created_at ? new Date(job.created_at).toISOString() : null };
  }

  public async recomputeAddressFingerprints(tenantId: string): Promise<void> {
    const oneMonthAgo = new Date();
    oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);

    const existingJob = await this.relatedRepo.findFingerprintJobSince(tenantId, oneMonthAgo);

    if (existingJob) {
      throw new BadRequestError(
        'Address fingerprints can only be recomputed once a month. A request was already submitted recently.',
      );
    }

    await this.relatedRepo.queueFingerprintRecomputeJob(tenantId);
  }
}
