import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { StorageService } from '../../../lib/storage.service';
import type { ImportsRepo } from '../../imports/repositories/imports.repo';
import type { TagsRepo } from '../../tags/repositories/tags.repo';
import type { CurrentCampaignService } from '../../settings/services/current-campaign.service';
import type { HouseholdRelatedRecordsRepo } from '../repositories/household-related-records.repo';
import type { HouseholdRepo } from '../repositories/households.repo';
import type { MapHouseholdsTagsRepo } from '../repositories/map-households-tags.repo';

/** The repositories every households service works with; the controller builds one set. */
export interface HouseholdsServiceBaseDeps {
  repo: HouseholdRepo;
  importsRepo: ImportsRepo;
  mapHouseholdsTagRepo: MapHouseholdsTagsRepo;
  relatedRepo: HouseholdRelatedRecordsRepo;
  currentCampaign: CurrentCampaignService;
  storageService: StorageService;
  tagsRepo: TagsRepo;
  userActivity: UserActivityRepo;
}

/** Base of the households services: holds the shared dependencies under the names the code uses. */
export abstract class HouseholdsServiceBase {
  protected readonly importsRepo: ImportsRepo;
  protected readonly mapHouseholdsTagRepo: MapHouseholdsTagsRepo;
  protected readonly relatedRepo: HouseholdRelatedRecordsRepo;
  protected readonly currentCampaign: CurrentCampaignService;
  protected readonly storageService: StorageService;
  protected readonly tagsRepo: TagsRepo;
  protected readonly userActivity: UserActivityRepo;
  private readonly repo: HouseholdRepo;

  constructor(deps: HouseholdsServiceBaseDeps) {
    this.repo = deps.repo;
    this.importsRepo = deps.importsRepo;
    this.mapHouseholdsTagRepo = deps.mapHouseholdsTagRepo;
    this.relatedRepo = deps.relatedRepo;
    this.currentCampaign = deps.currentCampaign;
    this.storageService = deps.storageService;
    this.tagsRepo = deps.tagsRepo;
    this.userActivity = deps.userActivity;
  }

  protected getRepo(): HouseholdRepo {
    return this.repo;
  }
}
