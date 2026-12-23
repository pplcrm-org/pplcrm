import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { StorageService } from '../../../lib/storage.service';
import type { CompaniesRepo } from '../../companies/repositories/companies.repo';
import type { HouseholdRepo } from '../../households/repositories/households.repo';
import type { ImportsRepo } from '../../imports/repositories/imports.repo';
import type { ListsRepo } from '../../lists/repositories/lists.repo';
import type { CurrentCampaignService } from '../../settings/services/current-campaign.service';
import type { TagsRepo } from '../../tags/repositories/tags.repo';
import type { MapTeamsPersonsRepo } from '../../teams/repositories/map-teams-persons.repo';
import type { TeamsRepo } from '../../teams/repositories/teams.repo';
import { personActivityLabel } from '../../../lib/person-activity-label';
import type { MapPersonsTagRepo } from '../repositories/map-persons-tags.repo';
import type { PersonsRepo } from '../repositories/persons.repo';

/** The repositories every people service works with; `PersonsService` builds one set. */
export interface PersonsServiceBaseDeps {
  mapPersonsTagRepo: MapPersonsTagRepo;
  currentCampaign: CurrentCampaignService;
  tagsRepo: TagsRepo;
  mapTeamsPersonsRepo: MapTeamsPersonsRepo;
  teamsRepo: TeamsRepo;
  importsRepo: ImportsRepo;
  personsRepo: PersonsRepo;
  userActivity: UserActivityRepo;
  storageService: StorageService;
  householdRepo: HouseholdRepo;
  companiesRepo: CompaniesRepo;
  listsRepo: ListsRepo;
}

/** Base of the people services: holds the shared dependencies under the names the code uses. */
export abstract class PersonsServiceBase {
  protected readonly mapPersonsTagRepo: MapPersonsTagRepo;
  protected readonly currentCampaign: CurrentCampaignService;
  protected readonly tagsRepo: TagsRepo;
  protected readonly mapTeamsPersonsRepo: MapTeamsPersonsRepo;
  protected readonly teamsRepo: TeamsRepo;
  protected readonly importsRepo: ImportsRepo;
  protected readonly personsRepo: PersonsRepo;
  protected readonly userActivity: UserActivityRepo;
  protected readonly storageService: StorageService;
  protected readonly householdRepo: HouseholdRepo;
  protected readonly companiesRepo: CompaniesRepo;
  protected readonly listsRepo: ListsRepo;

  constructor(deps: PersonsServiceBaseDeps) {
    this.mapPersonsTagRepo = deps.mapPersonsTagRepo;
    this.currentCampaign = deps.currentCampaign;
    this.tagsRepo = deps.tagsRepo;
    this.mapTeamsPersonsRepo = deps.mapTeamsPersonsRepo;
    this.teamsRepo = deps.teamsRepo;
    this.importsRepo = deps.importsRepo;
    this.personsRepo = deps.personsRepo;
    this.userActivity = deps.userActivity;
    this.storageService = deps.storageService;
    this.householdRepo = deps.householdRepo;
    this.companiesRepo = deps.companiesRepo;
    this.listsRepo = deps.listsRepo;
  }

  /** The person's name as activity-log metadata, so the feed can show it. */
  protected async labelFor(tenant_id: string, person_id: string): Promise<{ entity_label?: string }> {
    const [person] = await this.personsRepo.getByIds({ tenant_id, ids: [person_id] });
    return personActivityLabel(person);
  }
}
