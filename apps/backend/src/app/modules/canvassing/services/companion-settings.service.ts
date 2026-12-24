import type {
  LocationPrecision,
  IAuthKeyPayload,
  UpdateCompanionSettingsType,
} from '../../../../../../../libs/common/src';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import { type TurfLookupsService, precisionOf } from './turf-lookups.service';

/** The staff-facing settings of the volunteer phone app (script, issues, location precision). */
export class CompanionSettingsService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
  ) {
    super(deps);
  }

  // ------------------------------------------- Companion settings (staff) ----

  /** The survey vocabulary the Companion shows, from the write campaign. */
  public async getCompanionSettings(
    auth: IAuthKeyPayload,
    campaign_id?: string,
  ): Promise<{
    campaign_id: string;
    campaign_name: string;
    issues: string[];
    script: string;
    gotv_script: string;
    delivery_script: string;
    location_precision: LocationPrecision;
  }> {
    // This is a read, so a caller limited to one campaign gets its settings even when it is
    // archived; resolveForWrite would refuse that.
    const pin = pinnedCampaignId();
    const resolved =
      !campaign_id && pin !== null
        ? pin
        : await this.campaignsRepo.resolveForWrite({ tenant_id: auth.tenant_id, campaign_id });
    const [campaign, precisions] = await Promise.all([
      this.lookups.companionCampaign(auth.tenant_id, String(resolved)),
      this.lookups.locationPrecisionByCampaign(auth.tenant_id),
    ]);
    return {
      campaign_id: String(resolved),
      campaign_name: campaign.name,
      issues: campaign.issues,
      script: campaign.script,
      gotv_script: campaign.gotv_script,
      delivery_script: campaign.delivery_script,
      location_precision: precisionOf(precisions, String(resolved)),
    };
  }

  public async updateCompanionSettings(auth: IAuthKeyPayload, input: UpdateCompanionSettingsType): Promise<void> {
    const resolved = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
    });
    await this.knocks.db
      .updateTable('campaigns')
      .set({
        canvass_issues: input.issues,
        canvass_script: input.script ?? null,
        // Omitted = leave alone (older clients); null = clear, falling back to the canvass script.
        ...(input.gotv_script !== undefined ? { gotv_script: input.gotv_script } : {}),
        ...(input.delivery_script !== undefined ? { delivery_script: input.delivery_script } : {}),
        // Omitted = leave alone, so an older client saving the survey vocabulary can never
        // silently reset a campaign's location privacy choice.
        ...(input.location_precision != null ? { canvass_location_precision: input.location_precision } : {}),
        updatedby_id: auth.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', String(resolved))
      .execute();
    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      // The name under which the campaign page reads its history.
      entity: 'campaigns',
      entity_id: String(resolved),
      metadata: { action: 'companion_settings', issues: input.issues.length },
    });
  }
}
