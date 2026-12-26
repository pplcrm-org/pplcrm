import type {
  AddTurfType,
  AssignTurfType,
  AssignableVolunteersType,
  CompanionClaimSegmentType,
  CompanionLocationPingType,
  LocationPrecision,
  CompanionOpAck,
  CompanionOpType,
  CompanionTurfChoices,
  CompanionTurfPayload,
  CoverageRequestType,
  CutTurfsType,
  EnsureUniverseListType,
  FieldReportRangeType,
  IAuthKeyPayload,
  UpdateCompanionSettingsType,
  UpdateTurfType,
} from '../../../../../../libs/common/src';
import { BaseController } from '../../lib/base.controller';
import type { VolunteerLinkSendResult } from '../../lib/mail/volunteer-link-notify';
import { CampaignPersonFactsRepo } from '../campaigns/repositories/campaign-person-facts.repo';
import { CampaignSubscriptionsRepo } from '../campaigns/repositories/campaign-subscriptions.repo';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { CompanionSessionService } from '../companion-access/services/companion-session.service';
import { DeliveryRequestsService } from '../deliveries/services/delivery-requests.service';
import { ListsService } from '../lists/services/lists.service';
import { CanvassShiftsRepo } from './repositories/canvass-shifts.repo';
import { TurfHouseholdsRepo } from './repositories/turf-households.repo';
import {
  type AssignableVolunteers,
  type TurfCanvasser,
  TurfAssignmentsRepo,
} from './repositories/turf-assignments.repo';
import { TurfKnocksRepo, type FieldReport } from './repositories/turf-knocks.repo';
import { TurfSegmentClaimsRepo } from './repositories/turf-segment-claims.repo';
import { TurfsRepo } from './repositories/turfs.repo';
import type {
  TurfListItem,
  FieldSummary,
  CanvassLive,
  PersonCanvassLive,
  TurfLive,
  InFieldToday,
  Coverage,
  TurfDetail,
  CutPreviewResult,
  TurfRefreshResult,
} from './types';
import type { CanvassingDeps } from './services/canvassing-service.base';
import { TurfLookupsService } from './services/turf-lookups.service';
import { CompanionSideEffectsService } from './services/companion-side-effects.service';
import { TurfReadsService } from './services/turf-reads.service';
import { FieldReportService } from './services/field-report.service';
import { LiveService } from './services/live.service';
import { CoverageService } from './services/coverage.service';
import { TurfCuttingService } from './services/turf-cutting.service';
import { TurfAssignmentService } from './services/turf-assignment.service';
import { CompanionTurfService } from './services/companion-turf.service';
import { CompanionSettingsService } from './services/companion-settings.service';
import { CompanionResultsService } from './services/companion-results.service';

export type {
  TurfDisplayStatus,
  TurfListItem,
  FieldSummary,
  LiveTurfStatus,
  LiveCanvasser,
  LiveWrappedShift,
  LiveTurf,
  CanvassLive,
  PersonCanvassLive,
  TurfLive,
  InFieldToday,
  CoverageStatus,
  CoverageDoor,
  CoverageTurf,
  CoverageArea,
  CoverageFull,
  CoverageDoorsOnly,
  Coverage,
  TurfDoor,
  TurfRosterEntry,
  TurfDetail,
  CutPreviewResult,
  TurfRefreshResult,
} from './types';
export { IN_FIELD_WINDOW_MS } from './services/turf-lookups.service';

/**
 * The canvassing module's entry point for the tRPC router and the public routes.
 *
 * Each method hands the call to the service in `./services` that holds the work; this class
 * only builds those services over one shared set of repositories.
 */
export class CanvassingController extends BaseController<'turfs', TurfsRepo> {
  private readonly turfReads: TurfReadsService;
  private readonly fieldReport: FieldReportService;
  private readonly live: LiveService;
  private readonly coverage: CoverageService;
  private readonly cutting: TurfCuttingService;
  private readonly assignment: TurfAssignmentService;
  private readonly companionTurf: CompanionTurfService;
  private readonly companionSettings: CompanionSettingsService;
  private readonly companionResults: CompanionResultsService;

  constructor() {
    super(new TurfsRepo());
    const deps: CanvassingDeps = {
      turfs: this.getRepo(),
      turfHouseholds: new TurfHouseholdsRepo(),
      assignments: new TurfAssignmentsRepo(),
      knocks: new TurfKnocksRepo(),
      segmentClaims: new TurfSegmentClaimsRepo(),
      lists: new ListsService(),
      campaignsRepo: new CampaignsRepo(),
      factsRepo: new CampaignPersonFactsRepo(),
      subscriptionsRepo: new CampaignSubscriptionsRepo(),
      companionAccess: new CompanionSessionService(),
      deliveries: new DeliveryRequestsService(),
      shifts: new CanvassShiftsRepo(),
      userActivity: this.userActivity,
    };
    const lookups = new TurfLookupsService(deps);
    this.turfReads = new TurfReadsService(deps, lookups);
    this.fieldReport = new FieldReportService(deps, (auth, input) => this.getFieldReport(auth, input));
    this.live = new LiveService(deps, lookups);
    this.coverage = new CoverageService(deps);
    this.cutting = new TurfCuttingService(deps);
    this.assignment = new TurfAssignmentService(deps, lookups);
    this.companionTurf = new CompanionTurfService(deps, lookups);
    this.companionSettings = new CompanionSettingsService(deps, lookups);
    this.companionResults = new CompanionResultsService(deps, lookups, new CompanionSideEffectsService(deps, lookups));
  }

  public getTurfs(auth: IAuthKeyPayload): Promise<TurfListItem[]> {
    return this.turfReads.getTurfs(auth);
  }

  public getTurfDetail(auth: IAuthKeyPayload, turfId: string): Promise<TurfDetail> {
    return this.turfReads.getTurfDetail(auth, turfId);
  }

  public getFieldSummary(auth: IAuthKeyPayload): Promise<FieldSummary> {
    return this.turfReads.getFieldSummary(auth);
  }

  public getInFieldToday(auth: IAuthKeyPayload): Promise<InFieldToday> {
    return this.fieldReport.getInFieldToday(auth);
  }

  public getLive(auth: IAuthKeyPayload): Promise<CanvassLive> {
    return this.live.getLive(auth);
  }

  public getPersonLive(auth: IAuthKeyPayload, personId: string): Promise<PersonCanvassLive> {
    return this.live.getPersonLive(auth, personId);
  }

  public getTurfLive(auth: IAuthKeyPayload, turfId: string): Promise<TurfLive> {
    return this.live.getTurfLive(auth, turfId);
  }

  public getFieldReport(auth: IAuthKeyPayload, input: FieldReportRangeType): Promise<FieldReport> {
    return this.fieldReport.getFieldReport(auth, input);
  }

  public getCoverage(auth: IAuthKeyPayload, input: CoverageRequestType): Promise<Coverage> {
    return this.coverage.getCoverage(auth, input);
  }

  public exportFieldReportCsv(
    auth: IAuthKeyPayload,
    input: FieldReportRangeType,
  ): Promise<{ filename: string; content: string }> {
    return this.fieldReport.exportFieldReportCsv(auth, input);
  }

  public ensureUniverseList(
    auth: IAuthKeyPayload,
    input: EnsureUniverseListType,
  ): Promise<{ list_id: string; name: string; reused: boolean }> {
    return this.cutting.ensureUniverseList(auth, input);
  }

  public previewCut(auth: IAuthKeyPayload, input: CutTurfsType): Promise<CutPreviewResult> {
    return this.cutting.previewCut(auth, input);
  }

  public cutTurfs(
    auth: IAuthKeyPayload,
    input: CutTurfsType,
  ): Promise<{ created: number; unplaced: number; already_in_turf: number }> {
    return this.cutting.cutTurfs(auth, input);
  }

  public refreshFromList(auth: IAuthKeyPayload, turfId: string): Promise<TurfRefreshResult> {
    return this.cutting.refreshFromList(auth, turfId);
  }

  public assignTurf(
    auth: IAuthKeyPayload,
    input: AssignTurfType,
  ): Promise<{ token: string; sent: VolunteerLinkSendResult }> {
    return this.assignment.assignTurf(auth, input);
  }

  public findAssignable(auth: IAuthKeyPayload, input: AssignableVolunteersType): Promise<AssignableVolunteers> {
    return this.assignment.findAssignable(auth, input);
  }

  public getTurfCanvassers(auth: IAuthKeyPayload, turfId: string): Promise<TurfCanvasser[]> {
    return this.assignment.getTurfCanvassers(auth, turfId);
  }

  public removeVolunteerFromTurf(
    auth: IAuthKeyPayload,
    input: { turf_id: string; volunteer_person_id: string },
  ): Promise<void> {
    return this.assignment.removeVolunteerFromTurf(auth, input);
  }

  public retireTurf(auth: IAuthKeyPayload, turfId: string): Promise<void> {
    return this.assignment.retireTurf(auth, turfId);
  }

  public addTurf(auth: IAuthKeyPayload, input: AddTurfType): Promise<{ id: string }> {
    return this.assignment.addTurf(auth, input);
  }

  public updateTurf(auth: IAuthKeyPayload, id: string, input: UpdateTurfType): Promise<void> {
    return this.assignment.updateTurf(auth, id, input);
  }

  public getCompanionTurf(token: string, sessionToken: string | null): Promise<CompanionTurfPayload> {
    return this.companionTurf.getCompanionTurf(token, sessionToken);
  }

  public getCompanionTurfBySession(sessionToken: string | null, turfId: string): Promise<CompanionTurfPayload> {
    return this.companionTurf.getCompanionTurfBySession(sessionToken, turfId);
  }

  public claimSegment(
    sessionToken: string | null,
    turfId: string,
    input: CompanionClaimSegmentType,
  ): Promise<{ ok: true }> {
    return this.companionTurf.claimSegment(sessionToken, turfId, input);
  }

  public getMyTurfs(sessionToken: string | null): Promise<CompanionTurfChoices> {
    return this.companionTurf.getMyTurfs(sessionToken);
  }

  public claimTurf(sessionToken: string | null, turfId: string): Promise<{ turf_id: string }> {
    return this.companionTurf.claimTurf(sessionToken, turfId);
  }

  public postCompanionResults(
    token: string,
    sessionToken: string | null,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    return this.companionResults.postCompanionResults(token, sessionToken, ops);
  }

  public postCompanionResultsBySession(
    sessionToken: string | null,
    turfId: string,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    return this.companionResults.postCompanionResultsBySession(sessionToken, turfId, ops);
  }

  public postLocationPing(
    sessionToken: string | null,
    turfId: string,
    input: CompanionLocationPingType,
  ): Promise<{ ok: true }> {
    return this.companionResults.postLocationPing(sessionToken, turfId, input);
  }

  public finishCompanionShift(sessionToken: string | null): Promise<{ ok: true }> {
    return this.companionResults.finishCompanionShift(sessionToken);
  }

  public getCompanionSettings(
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
    return this.companionSettings.getCompanionSettings(auth, campaign_id);
  }

  public updateCompanionSettings(auth: IAuthKeyPayload, input: UpdateCompanionSettingsType): Promise<void> {
    return this.companionSettings.updateCompanionSettings(auth, input);
  }
}
