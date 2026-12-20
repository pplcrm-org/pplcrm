import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { CampaignPersonFactsRepo } from '../../campaigns/repositories/campaign-person-facts.repo';
import type { CampaignSubscriptionsRepo } from '../../campaigns/repositories/campaign-subscriptions.repo';
import type { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import type { CompanionSessionService } from '../../companion-access/services/companion-session.service';
import type { DeliveryRequestsService } from '../../deliveries/services/delivery-requests.service';
import type { ListsService } from '../../lists/services/lists.service';
import type { CanvassShiftsRepo } from '../repositories/canvass-shifts.repo';
import type { TurfAssignmentsRepo } from '../repositories/turf-assignments.repo';
import type { TurfHouseholdsRepo } from '../repositories/turf-households.repo';
import type { TurfKnocksRepo } from '../repositories/turf-knocks.repo';
import type { TurfSegmentClaimsRepo } from '../repositories/turf-segment-claims.repo';
import type { TurfsRepo } from '../repositories/turfs.repo';

/**
 * The repositories and neighbouring controllers every canvassing service works with. The
 * controller builds one set and hands the same instances to each service.
 */
export interface CanvassingDeps {
  turfs: TurfsRepo;
  turfHouseholds: TurfHouseholdsRepo;
  assignments: TurfAssignmentsRepo;
  knocks: TurfKnocksRepo;
  segmentClaims: TurfSegmentClaimsRepo;
  lists: ListsService;
  campaignsRepo: CampaignsRepo;
  factsRepo: CampaignPersonFactsRepo;
  subscriptionsRepo: CampaignSubscriptionsRepo;
  companionAccess: CompanionSessionService;
  deliveries: DeliveryRequestsService;
  shifts: CanvassShiftsRepo;
  userActivity: UserActivityRepo;
}

/** Base of the canvassing services: holds the shared dependencies under the names the code uses. */
export abstract class CanvassingService {
  protected readonly turfHouseholds: TurfHouseholdsRepo;
  protected readonly assignments: TurfAssignmentsRepo;
  protected readonly knocks: TurfKnocksRepo;
  protected readonly segmentClaims: TurfSegmentClaimsRepo;
  protected readonly lists: ListsService;
  protected readonly campaignsRepo: CampaignsRepo;
  protected readonly factsRepo: CampaignPersonFactsRepo;
  protected readonly subscriptionsRepo: CampaignSubscriptionsRepo;
  protected readonly companionAccess: CompanionSessionService;
  protected readonly deliveries: DeliveryRequestsService;
  protected readonly shifts: CanvassShiftsRepo;
  protected readonly userActivity: UserActivityRepo;
  private readonly turfs: TurfsRepo;

  constructor(deps: CanvassingDeps) {
    this.turfs = deps.turfs;
    this.turfHouseholds = deps.turfHouseholds;
    this.assignments = deps.assignments;
    this.knocks = deps.knocks;
    this.segmentClaims = deps.segmentClaims;
    this.lists = deps.lists;
    this.campaignsRepo = deps.campaignsRepo;
    this.factsRepo = deps.factsRepo;
    this.subscriptionsRepo = deps.subscriptionsRepo;
    this.companionAccess = deps.companionAccess;
    this.deliveries = deps.deliveries;
    this.shifts = deps.shifts;
    this.userActivity = deps.userActivity;
  }

  protected getRepo(): TurfsRepo {
    return this.turfs;
  }

  protected turfsRepo(): TurfsRepo {
    return this.getRepo();
  }
}
