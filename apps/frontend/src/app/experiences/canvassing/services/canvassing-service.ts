import { Service, inject } from '@angular/core';

import type {
  AddTurfType,
  AssignTurfType,
  AssignableVolunteersType,
  CoverageRequestType,
  CutTurfsType,
  EnsureUniverseListType,
  FieldReportRangeType,
  RemoveCanvasserType,
  UpdateCompanionSettingsType,
  UpdateTurfType,
} from '../../../../../../../libs/common/src';

import { TRPCService } from '../../../services/api/trpc-service';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

export type TurfListItem = RouterOutputs['canvassing']['getTurfs'][number];
export type TurfDetail = RouterOutputs['canvassing']['getTurfDetail'];
export type TurfDoor = TurfDetail['doors'][number];
export type TurfRosterEntry = TurfDetail['canvassers'][number];
export type AssignableVolunteers = RouterOutputs['canvassing']['getAssignableVolunteers'];
export type AssignableVolunteer = AssignableVolunteers['rows'][number];
export type TurfCanvasser = RouterOutputs['canvassing']['getCanvassers'][number];
export type FieldSummary = RouterOutputs['canvassing']['getFieldSummary'];
export type InFieldToday = RouterOutputs['canvassing']['getInFieldToday'];
export type FieldReport = RouterOutputs['canvassing']['getFieldReport'];
export type Coverage = RouterOutputs['canvassing']['getCoverage'];
export type CutPreview = RouterOutputs['canvassing']['previewCut'];
export type CutResult = RouterOutputs['canvassing']['cutTurfs'];
export type TurfRefreshResult = RouterOutputs['canvassing']['refreshFromList'];
export type CanvassLive = RouterOutputs['canvassing']['getLive'];
export type LiveCanvasser = CanvassLive['canvassers'][number];
export type LiveWrappedShift = CanvassLive['wrapped'][number];
export type LiveTurf = CanvassLive['turfs'][number];
export type PersonCanvassLive = RouterOutputs['canvassing']['getPersonLive'];
export type TurfLive = RouterOutputs['canvassing']['getTurfLive'];

/** For a read whose caller shows the failure itself: without it the shared client shows a message too. */
const CALLER_SHOWS_FAILURE = { context: { skipErrorHandler: true } };

@Service()
export class CanvassingService extends TRPCService {
  private readonly campaignContext = inject(CampaignContextService);

  /** Turfs are cut for the selected campaign (§15); the backend falls back to the office context. */
  private async inSelectedCampaign<T extends { campaign_id?: string }>(input: T): Promise<T> {
    const campaignId = input.campaign_id ?? (await selectedCampaignId(this.campaignContext));
    return campaignId ? { ...input, campaign_id: campaignId } : input;
  }

  /** Both pages that list turfs show a failed load themselves, and one of them reads this on a timer. */
  public getTurfs(): Promise<TurfListItem[]> {
    return this.api.canvassing.getTurfs.query(undefined, CALLER_SHOWS_FAILURE);
  }

  /** Every caller shows a failure itself, or tries again on its own. */
  public getTurfDetail(turfId: string): Promise<TurfDetail> {
    return this.api.canvassing.getTurfDetail.query(turfId, CALLER_SHOWS_FAILURE);
  }

  public getFieldSummary(): Promise<FieldSummary> {
    return this.api.canvassing.getFieldSummary.query(undefined, CALLER_SHOWS_FAILURE);
  }

  public getInFieldToday(): Promise<InFieldToday> {
    return this.api.canvassing.getInFieldToday.query(undefined, CALLER_SHOWS_FAILURE);
  }

  /** The whole Live tab in one read. Admin/owner only — the server refuses editors. The tab reads it on a timer and shows a failure itself. */
  public getLive(): Promise<CanvassLive> {
    return this.api.canvassing.getLive.query(undefined, CALLER_SHOWS_FAILURE);
  }

  public getPersonLive(personId: string): Promise<PersonCanvassLive> {
    return this.api.canvassing.getPersonLive.query({ person_id: personId });
  }

  public getTurfLive(turfId: string): Promise<TurfLive> {
    return this.api.canvassing.getTurfLive.query({ turf_id: turfId });
  }

  /** The Canvassing page shows a failed report itself. */
  public getFieldReport(input: FieldReportRangeType): Promise<FieldReport> {
    return this.api.canvassing.getFieldReport.query(input, CALLER_SHOWS_FAILURE);
  }

  public exportFieldReport(input: FieldReportRangeType): Promise<{ filename: string; content: string }> {
    return this.api.canvassing.exportFieldReport.query(input);
  }

  /**
   * How far each turf has been walked, and where its doors are.
   *
   * `input.viewport` is the rectangle the map is showing. Pass none on the first load, before the
   * map has framed itself. Inside that rectangle, few enough doors come back individually and too
   * many come back not at all — the per-turf outlines and their exact counts are always returned
   * and are what the map shades instead. A campaign that has cut a whole riding into turfs has as
   * many doors as it has households, which is far more than a browser can draw.
   */
  public getCoverage(input: CoverageRequestType): Promise<Coverage> {
    return this.api.canvassing.getCoverage.query(input, CALLER_SHOWS_FAILURE);
  }

  /**
   * The smart list behind a named universe preset — created on first use,
   * found by its exact name after that. `reused` says which happened.
   */
  public async ensureUniverseList(
    input: EnsureUniverseListType,
  ): Promise<{ list_id: string; name: string; reused: boolean }> {
    return this.api.canvassing.ensureUniverseList.mutate(await this.inSelectedCampaign(input));
  }

  public async previewCut(input: CutTurfsType): Promise<CutPreview> {
    return this.api.canvassing.previewCut.query(await this.inSelectedCampaign(input));
  }

  public async cutTurfs(input: CutTurfsType): Promise<CutResult> {
    return this.api.canvassing.cutTurfs.mutate(await this.inSelectedCampaign(input));
  }

  /**
   * Whether this workspace holds any boundary map at all.
   *
   * Read from the boundaries router because canvassing has no endpoint that answers it. A `true`
   * proves nothing about a particular cut — whether a set applies depends on the campaign's
   * jurisdiction, region and chamber, which only the server resolves — so callers must never read
   * it as "this cut will be bounded". The per-cut answer is `previewCut(...).bounded`; this flag
   * only tells apart the two unbounded stories (no maps at all, versus maps that do not apply to
   * this campaign's office).
   */
  public async workspaceHasBoundaryMap(): Promise<boolean> {
    const sets = await this.api.boundaries.list.query();
    return sets.length > 0;
  }

  public assign(
    input: AssignTurfType,
  ): Promise<{ token: string; sent: { email: boolean; sms: boolean; sms_limit_reached: boolean } }> {
    // The roster dialog reports failures itself: it may add several people and says which were missed.
    return this.api.canvassing.assign.mutate(input, { context: { skipErrorHandler: true } });
  }

  /** Who can be put on a turf. The "Assign turfs" page, the only caller, shows a failure itself. */
  public getAssignableVolunteers(input: Partial<AssignableVolunteersType>): Promise<AssignableVolunteers> {
    return this.api.canvassing.getAssignableVolunteers.query(input, { context: { skipErrorHandler: true } });
  }

  /** Who is on a turf. The roster dialog, the only caller, shows a failure itself. */
  public getCanvassers(turfId: string): Promise<TurfCanvasser[]> {
    return this.api.canvassing.getCanvassers.query(turfId, CALLER_SHOWS_FAILURE);
  }

  public removeCanvasser(input: RemoveCanvasserType): Promise<void> {
    return this.api.canvassing.removeCanvasser.mutate(input).then(() => undefined);
  }

  /** The survey settings of the selected campaign. The settings dialog, the only caller, shows a failure itself. */
  public async getCompanionSettings(): Promise<RouterOutputs['canvassing']['getCompanionSettings']> {
    const campaign_id = await selectedCampaignId(this.campaignContext, { silent: true });
    return this.api.canvassing.getCompanionSettings.query(campaign_id ? { campaign_id } : undefined, {
      context: { skipErrorHandler: true },
    });
  }

  public updateCompanionSettings(input: UpdateCompanionSettingsType): Promise<void> {
    return this.api.canvassing.updateCompanionSettings
      .mutate(input, { context: { skipErrorHandler: true } })
      .then(() => undefined);
  }

  public retire(turfId: string): Promise<void> {
    return this.api.canvassing.retire.mutate(turfId).then(() => undefined);
  }

  /**
   * `boundary_map_missing` is true when the turf names an area but the map it came from is gone
   * (deleted, or the turf predates boundary maps): doors that left the list were still removed,
   * but none could be added, because the area name can no longer be resolved against any map.
   * `left_out` counts matching doors in no turf that would have made this one too large or too spread out.
   */
  public refreshFromList(turfId: string): Promise<TurfRefreshResult> {
    return this.api.canvassing.refreshFromList.mutate(turfId);
  }

  public async addTurf(input: AddTurfType): Promise<{ id: string }> {
    return this.api.canvassing.addTurf.mutate(await this.inSelectedCampaign(input));
  }

  public updateTurf(id: string, data: UpdateTurfType): Promise<void> {
    return this.api.canvassing.updateTurf.mutate({ id, data }).then(() => undefined);
  }
}
