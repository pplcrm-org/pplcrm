import { toTeamTask, type TeamTask } from './team-task';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { TaskPriorityBadge } from '../../tasks/ui/task-priority-badge';
import {
  ElementRef,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  OnInit,
  signal,
  untracked,
} from '@angular/core';
import { form, FormField, validateStandardSchema } from '@angular/forms/signals';
import { Router, RouterModule } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Card as PcCard } from '@uxcommon/components/card/card';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { EntityPicker, PcPickerOption } from '@uxcommon/components/entity-picker/entity-picker';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Icon } from '@uxcommon/components/icons/icon';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { countOf } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { Select as PcSelect } from '@uxcommon/components/select/select';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { AddTeamObj, AddTeamType, IAuthUser, UpdateTeamType } from '../../../../../../../libs/common/src';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { changedValues } from '../../../shared/changed-values';

import { UserService } from '../../../services/user.service';
import { ListsService } from '../../lists/services/lists-service';
import { PersonsService } from '../../persons/services/persons-service';
import { TasksService } from '../../tasks/services/tasks-service';
import { TeamDetail, TeamsService } from '../services/teams-service';
import { taskStatusType } from './task-status-type';

interface PersonOption {
  email: string | null;
  id: string;
  label: string;
}

/** The subset of a list row this form needs to render a pickable option. */
interface TeamListOption {
  id: string;
  is_dynamic: boolean;
  name: string;
  object: string | null;
}

import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { PcDayPipe } from '../../../shared/pipes/pc-day.pipe';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { deleteTitle } from '../../../shared/delete-title';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

/** How many volunteers one request returns: the first list, and each search. */
const VOLUNTEER_PAGE_SIZE = 500;
/** How long typing must stop before the server is searched. */
const SEARCH_PAUSE_MS = 250;
/** 'former' is left out: someone who quit shouldn't be re-added silently. */
const ADDABLE_VOLUNTEERS = {
  limit: VOLUNTEER_PAGE_SIZE,
  volunteerStatus: ['prospective', 'active', 'inactive'],
};

@Component({
  selector: 'pc-team-form',
  imports: [
    LoadFailed,
    LoadingBlock,
    Notice,
    PcNumberPipe,
    StatusBadge,
    SentenceLabelPipe,
    EmptyState,
    EntityPicker,
    FormField,
    RouterModule,
    Icon,
    PcDetailHeader,
    PcInput,
    PcTextarea,
    PcSelect,
    PcCard,
    TaskPriorityBadge,
    PcDayPipe,
  ],
  templateUrl: './team-form.html',
})
export class TeamFormComponent implements OnInit {
  readonly id = input<string>();

  private readonly alerts = inject(AlertService);
  private readonly persons = inject(PersonsService);
  private readonly router = inject(Router);
  private readonly teams = inject(TeamsService);
  private readonly lists = inject(ListsService);
  private readonly userService = inject(UserService);
  private readonly tasksSvc = inject(TasksService);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly isNew = computed(() => !this.id());

  protected readonly detail = signal<TeamDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  /** The team as loaded or last saved, as `values()` builds it. A save sends the differences. */
  private stored: UpdateTeamType | null = null;

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const teams: PcBreadcrumb = { label: 'Teams', route: '/teams' };
    const id = this.id();
    if (id) {
      return [teams, { label: this.detail()?.name || 'Team', route: ['/teams', id] }, { label: 'Edit' }];
    }
    return [teams, { label: 'New team' }];
  });

  protected readonly payload = signal({
    name: '',
    description: '',
    team_captain_id: '',
    team_lead_user_id: '',
    volunteer_ids: [] as string[],
    list_ids: [] as string[],
  });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddTeamObj);
  });

  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload);

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  /** One for each list to choose from: a list that could not be read is not an empty list. */
  protected readonly peopleLoading = createLoadingGate();
  protected readonly usersLoading = createLoadingGate();
  protected readonly listsLoading = createLoadingGate();
  protected signalPeople = signal<PersonOption[]>([]);
  protected readonly countOf = countOf;
  protected readonly taskStatusType = taskStatusType;
  protected readonly volunteerPageSize = VOLUNTEER_PAGE_SIZE;
  /** How many volunteers can be added to a team; null until the first list has arrived. */
  protected readonly volunteerTotal = signal<number | null>(null);
  protected readonly searchingVolunteers = signal(false);
  /** Who the server found for the search now in the picker. */
  protected readonly foundVolunteerIds = signal<string[]>([]);
  private readonly searchGuard = createRequestGuard();
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** Members of the team a clone started from — `detail` stays null on the new-team route, so
   *  they need their own signal to reach the options merge below (REVIEW6 T2-13). */
  private readonly cloneSourceMembers = signal<NonNullable<TeamDetail['volunteers']>>([]);
  /**
   * Picker options = the eligible-to-add volunteers, plus everyone already on the team being
   * edited or cloned. The add-list query is windowed (500 rows) and excludes 'former'
   * volunteers, so a current member can be missing from it — and since saving replaces the
   * whole roster, leaving them out of the options silently removed them from the team
   * (REVIEW5 T1-11; clone path REVIEW6 T2-13).
   */
  protected readonly people = computed<PersonOption[]>(() => {
    const options = this.signalPeople();
    const members = [...(this.detail()?.volunteers ?? []), ...this.cloneSourceMembers()];
    const known = new Set(options.map((person) => person.id));
    const missingMembers = members
      .filter((member) => !known.has(String(member.id)))
      .map((member) => ({
        id: String(member.id),
        label: `${member.first_name ?? ''} ${member.last_name ?? ''}`.trim() || member.email || 'Unknown',
        email: member.email ?? null,
      }));
    return missingMembers.length ? [...options, ...missingMembers] : options;
  });
  protected readonly users = signal<IAuthUser[]>([]);
  protected readonly availableLists = signal<TeamListOption[]>([]);
  protected readonly teamTasks = signal<TeamTask[]>([]);
  protected readonly saving = signal(false);

  // Both pickers read their selection straight out of the form payload, so what
  // the chips show is by construction what will be saved — the old right-hand
  // "Currently Assigned" pane read from the last server response and silently
  // ignored volunteers you had just ticked.
  protected readonly selectedVolunteerIds = computed(() => this.payload().volunteer_ids ?? []);
  protected readonly selectedListIds = computed(() => this.payload().list_ids ?? []);
  /** Linked lists of campaigns this person may not open. They are not in the picker, and saving keeps them. */
  protected readonly otherCampaignListCount = computed(() => this.detail()?.other_campaign_list_count ?? 0);

  protected readonly volunteerOptions = computed<PcPickerOption[]>(() => {
    const captainId = this.payload().team_captain_id;
    return this.people().map((person) => ({
      id: person.id,
      label: person.label,
      hint: person.email,
      badge: person.id === captainId ? 'Captain' : null,
    }));
  });

  protected readonly listOptions = computed<PcPickerOption[]>(() =>
    this.availableLists().map((list) => ({
      id: list.id,
      label: list.name,
      hint: `${list.is_dynamic ? 'Smart' : 'Static'} list of ${list.object ?? 'people'}`,
    })),
  );

  /**
   * Guide, don't error (design §3): naming a captain who isn't on the roster is a
   * near-certain oversight, so say so and offer the one-click fix instead of
   * letting it save quietly.
   */
  protected readonly captainMissingFromTeam = computed<PersonOption | null>(() => {
    const captainId = this.payload().team_captain_id;
    if (!captainId) return null;
    if (this.selectedVolunteerIds().includes(captainId)) return null;
    return this.people().find((person) => person.id === captainId) ?? null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
    effect(() => {
      const options = this.people();
      if (options.length === 0) return;

      const current = untracked(this.payload);
      let nextCaptain = current.team_captain_id;
      let changed = false;

      if (nextCaptain && !options.some((p) => p.id === nextCaptain)) {
        nextCaptain = '';
        changed = true;
      }

      const currentVolunteers = current.volunteer_ids ?? [];
      const validIds = currentVolunteers.filter((id) => options.some((p) => p.id === id));
      if (validIds.length !== currentVolunteers.length) {
        changed = true;
      }

      if (changed) {
        this.payload.update((p) => ({
          ...p,
          team_captain_id: nextCaptain,
          volunteer_ids: validIds,
        }));
      }
    });
  }

  public ngOnInit(): void {
    void this.initialize();
  }

  protected retryLoad(): void {
    this.error.set(null);
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    using _ = this._loading.begin();

    await Promise.all([this.loadPeople(), this.loadUsers(), this.loadLists(), this.loadTeam()]);

    if (this.isNew()) {
      const state = window.history.state;
      if (state && state.cloneData) {
        const sourceTeamId = state.cloneData.id;
        if (sourceTeamId) {
          try {
            const teamDetail = await this.teams.getById(sourceTeamId);
            // Before the payload: the roster-validity effect strips any volunteer_ids that are
            // not in the picker options, so the source's members must be pickable first.
            this.cloneSourceMembers.set(teamDetail.volunteers ?? []);
            this.payload.set({
              name: teamDetail.name ? `${teamDetail.name} (Copy)` : '',
              description: teamDetail.description ?? '',
              team_captain_id: teamDetail.team_captain_id ?? '',
              team_lead_user_id: teamDetail.team_lead_user_id ?? '',
              volunteer_ids: teamDetail.volunteers?.map((v) => v.id) ?? [],
              list_ids: teamDetail.list_ids ?? [],
            });
          } catch (err) {
            console.error('Failed to load source team details for cloning', err);
            const data = state.cloneData;
            this.payload.set({
              name: data.name ? `${data.name} (Copy)` : '',
              description: data.description ?? '',
              team_captain_id: data.team_captain_id ?? '',
              team_lead_user_id: data.team_lead_user_id ?? '',
              volunteer_ids: [],
              list_ids: [],
            });
          }
        }
      }
    }
  }

  protected onVolunteersChange(ids: string[]) {
    this.payload.update((p) => ({ ...p, volunteer_ids: ids }));
    this.form.volunteer_ids().markAsDirty();
  }

  /** With more volunteers than the first list holds, look the rest up on the server as the user types. */
  protected onVolunteerSearch(term: string): void {
    clearTimeout(this.searchTimer);
    const isCurrent = this.searchGuard.begin();
    this.foundVolunteerIds.set([]);
    const total = this.volunteerTotal();
    const text = term.trim().replace(/\s+/g, ' ');
    if (!text || (total !== null && total <= VOLUNTEER_PAGE_SIZE)) {
      this.searchingVolunteers.set(false);
      return;
    }
    this.searchingVolunteers.set(true);
    this.searchTimer = setTimeout(() => void this.searchVolunteers(text, isCurrent), SEARCH_PAUSE_MS);
  }

  private async searchVolunteers(text: string, isCurrent: () => boolean): Promise<void> {
    try {
      const res = await this.persons.getAll({
        ...ADDABLE_VOLUNTEERS,
        // Text with a space is most likely a full name, so it is compared with names only.
        ...(text.includes(' ') ? { filterModel: { name: { op: 'contains', value: text } } } : { searchStr: text }),
      });
      if (!isCurrent()) return;
      const people = (res?.rows ?? []).map(toPersonOption);
      this.addPeople(people);
      this.foundVolunteerIds.set(people.map((person) => person.id));
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Failed to search volunteers', err);
      this.alerts.showError('We couldn’t search your volunteers. Try again.');
    } finally {
      if (isCurrent()) this.searchingVolunteers.set(false);
    }
  }

  /** Add to the known options, never replace them: anyone missing from them is taken off the team. */
  private addPeople(people: PersonOption[]): void {
    this.signalPeople.update((current) => {
      const known = new Set(current.map((person) => person.id));
      return [...current, ...people.filter((person) => !known.has(person.id))];
    });
  }

  protected onListsChange(ids: string[]) {
    this.payload.update((p) => ({ ...p, list_ids: ids }));
    this.form.list_ids().markAsDirty();
  }

  protected addCaptainToTeam() {
    const captain = this.captainMissingFromTeam();
    if (!captain) return;
    this.onVolunteersChange([...this.selectedVolunteerIds(), captain.id]);
  }

  protected async deleteTeam() {
    // Taken before the question: the address can change while it is open.
    const id = this.id();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('team', this.detail()?.name),
      message: 'Its volunteers, lists and tasks are kept. You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    this.saving.set(true);
    try {
      await this.teams.delete(id);
      this.form().reset(); // there is no team left to save, so leaving must not ask
      this.teams.triggerRefresh();
      this.alerts.showSuccess('Team deleted');
      await this.router.navigate(['/teams']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the team. Try again.');
      this.error.set(message);
      this.alerts.showError(message);
    } finally {
      this.saving.set(false);
    }
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.detail()?.name || 'this team', () =>
      this.save(undefined, true),
    );
  }

  protected async save(done?: (() => void) | Event, stayPut = false): Promise<boolean> {
    if (done instanceof Event) {
      done.preventDefault();
    }
    if (this.saving()) return false;

    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    const raw = this.payload();

    this.saving.set(true);
    this.error.set(null);

    try {
      let result: TeamDetail;
      if (this.isNew()) {
        const payload: AddTeamType = {
          name: raw.name?.trim() ?? '',
          description: raw.description?.trim()?.length ? raw.description.trim() : null,
          team_captain_id: raw.team_captain_id || undefined,
          team_lead_user_id: raw.team_lead_user_id || undefined,
          volunteer_ids: raw.volunteer_ids ?? [],
          list_ids: raw.list_ids ?? [],
        };
        result = await this.teams.add(payload);
        this.form().reset(); // saved, so leaving must not ask
        this.teams.triggerRefresh();
        if (typeof done === 'function') {
          done();
        } else if (!stayPut) {
          await this.router.navigate(['/teams']);
        }
      } else if (this.id()) {
        const changes = changedValues(this.stored, this.values());
        // With nothing to store, Save only closes the page.
        if (Object.keys(changes).length === 0) {
          this.form().reset();
        } else {
          result = await this.teams.update(this.id()!, changes);
          this.teams.triggerRefresh();
          this.detail.set(result);
          this.setForm(result);
          this.form().reset();
          this.alerts.showSuccess('Team updated');
        }
        if (typeof done === 'function') {
          done();
        } else if (!stayPut) {
          await this.router.navigate(['/teams', this.id()]);
        }
        return true;
      } else {
        throw new Error('We couldn’t tell which team this is. Open it again from the Teams page.');
      }
      this.detail.set(result);
      this.setForm(result);
      this.form().reset();
      this.alerts.showSuccess(this.isNew() ? 'Team created' : 'Team updated');
      return true;
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t save the team. Try again.');
      this.error.set(message);
      this.alerts.showError(message);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  protected async loadPeople(): Promise<void> {
    using _ = this.peopleLoading.begin();
    try {
      const res = await this.persons.getAll(ADDABLE_VOLUNTEERS);
      const people = (res?.rows ?? []).map(toPersonOption);
      this.addPeople(people);
      this.volunteerTotal.set(Number(res?.count ?? people.length));
    } catch (err) {
      console.error('Failed to load volunteers list', err);
      this.peopleLoading.fail(loadFailureReason(err));
    }
  }

  protected async loadUsers(): Promise<void> {
    using _ = this.usersLoading.begin();
    try {
      const us = await this.userService.getUsers();
      this.users.set(us || []);
    } catch (err) {
      console.error('Failed to load teammates list', err);
      this.users.set([]);
      this.usersLoading.fail(loadFailureReason(err));
    }
  }

  protected async loadLists(): Promise<void> {
    using _ = this.listsLoading.begin();
    try {
      const res = await this.lists.getAll({ limit: 1000 });
      const rows: unknown[] = res?.rows ?? [];
      this.availableLists.set(rows.map(toListOption).filter((list) => list !== null));
    } catch (err) {
      console.error('Failed to load lists', err);
      this.availableLists.set([]);
      this.listsLoading.fail(loadFailureReason(err));
    }
  }

  private async loadTeam() {
    if (this.isNew()) {
      this.detail.set(null);
      this.setForm(null);
      return;
    }
    if (!this.id()) {
      this.error.set('We couldn’t tell which team this is. Open it again from the Teams page.');
      return;
    }

    try {
      const team = await this.teams.getById(this.id()!);
      this.detail.set(team);
      this.setForm(team);
      const res = await this.tasksSvc.getAll({ filterModel: { team_id: { value: this.id() } } });
      this.teamTasks.set((res?.rows ?? []).map(toTeamTask));
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t load the team.');
      this.error.set(message);
      this.alerts.showError(message);
    }
  }

  private setForm(team: TeamDetail | null) {
    this.payload.set({
      name: team?.name ?? '',
      description: team?.description ?? '',
      team_captain_id: team?.team_captain_id ?? '',
      team_lead_user_id: team?.team_lead_user_id ?? '',
      volunteer_ids: team?.volunteers?.map((v) => v.id) ?? [],
      list_ids: team?.list_ids ?? [],
    });
    this.stored = this.values();
  }

  /** The fields of the form as an update takes them. */
  private values(): UpdateTeamType {
    const raw = this.payload();
    return {
      name: raw.name?.trim() ?? null,
      description: raw.description?.trim()?.length ? raw.description.trim() : null,
      team_captain_id: raw.team_captain_id || null,
      team_lead_user_id: raw.team_lead_user_id || null,
      volunteer_ids: raw.volunteer_ids ?? [],
      list_ids: raw.list_ids ?? [],
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The name and email the picker shows of a person. */
interface PersonLike {
  id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}

function toPersonOption(person: PersonLike): PersonOption {
  return {
    id: String(person.id ?? ''),
    label: `${person.first_name ?? ''} ${person.last_name ?? ''}`.trim() || person.email || 'Unknown',
    email: person.email ?? null,
  };
}

/** The lists endpoint returns count-augmented rows behind an index signature, so narrow rather than cast. */
function toListOption(row: unknown): TeamListOption | null {
  if (!isRecord(row)) return null;

  const id = row['id'];
  if (typeof id !== 'string' && typeof id !== 'number') return null;

  const name = row['name'];
  const object = row['object'];

  return {
    id: String(id),
    name: typeof name === 'string' && name.trim().length ? name : 'Untitled list',
    is_dynamic: row['is_dynamic'] === true,
    object: typeof object === 'string' ? object : null,
  };
}
