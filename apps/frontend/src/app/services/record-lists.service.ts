import { Injector, Service, inject, type ProviderToken } from '@angular/core';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { TasksService } from '@experiences/tasks/services/tasks-service';

/** A kind of record that has a list page of its own. */
export type RecordKind = 'persons' | 'households' | 'companies' | 'tasks';

const SERVICES: Record<RecordKind, ProviderToken<{ triggerRefresh(): void }>> = {
  persons: PersonsService,
  households: HouseholdsService,
  companies: CompaniesService,
  tasks: TasksService,
};

/**
 * The lists that show something about a record of another kind: People shows the address and the
 * company of a person; Households and Companies show how many people they have. A household can be
 * deleted together with its people, so that also changes Companies.
 */
const OTHER_LISTS: Record<RecordKind, readonly RecordKind[]> = {
  persons: ['households', 'companies'],
  households: ['persons', 'companies'],
  companies: ['persons'],
  tasks: [],
};

/**
 * Tells the list pages that records changed. A list page stays in memory after you leave it, so
 * without this it goes on showing merged, deleted or moved records. A list that is on screen loads
 * again at once; one in memory loads again when it is shown.
 */
@Service()
export class RecordListsService {
  private readonly injector = inject(Injector);

  /** Records of this kind changed: every list that shows them, their own included. */
  public reload(kind: RecordKind): void {
    this.injector.get(SERVICES[kind]).triggerRefresh();
    this.reloadOthers(kind);
  }

  /** As `reload`, for a caller that already refreshed the records' own list. */
  public reloadOthers(kind: RecordKind): void {
    for (const other of OTHER_LISTS[kind]) this.injector.get(SERVICES[other]).triggerRefresh();
  }
}
