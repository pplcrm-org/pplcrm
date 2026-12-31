import { toNamedOption, type NamedOption } from '../../../shared/named-option';
import type { GridRow } from '../../../shared/components/datagrid/types';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  resource,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Disclosure } from '@uxcommon/components/disclosure/disclosure';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { type FieldTree, form, validateStandardSchema, validateTree } from '@angular/forms/signals';
import { type CustomField, customFieldKey, parseCustomFieldValue, readCustomFieldValues } from '@common';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { Router, RouterModule } from '@angular/router';
import { type IAuthUser, UpdatePersonsType, UpdatePersonsObj } from '../../../../../../../libs/common/src';
import type { SupportLevel, VotingStatus, VolunteerStatus, StaffStatus } from '../../../../../../../libs/common/src';
import { attachToNewRecord } from '../../tags/services/attach-to-new-record';
import { injectRecordTagSaver } from '../../tags/services/record-tag-saver';
import { RecordListsService } from '../../../services/record-lists.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { Tags } from '@experiences/tags/ui/tags';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { Select as PcSelect } from '@uxcommon/components/select/select';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Card as PcCard } from '@uxcommon/components/card/card';

import { UserService } from '../../../services/user.service';
import { changedValues } from '../../../shared/changed-values';
import { HouseholdsService } from '../../households/services/households-service';
import { NewHouseholdAddress, type NewAddress } from '../../households/ui/new-household-address';
import { electoralAreaSuffix } from '../../households/services/household-areas';
import { PersonsService } from '../services/persons-service';
import { CompaniesService } from '../../companies/services/companies-service';
import { AddressType, Persons, Households } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable } from 'kysely';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { SideDrawer } from '@uxcommon/components/side-drawer/side-drawer';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { errorHttpStatus, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { PersonCampaignFacts } from './person-campaign-facts';
import { PersonStandingDraft } from './person-standing-draft';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { CampaignsService } from '../../campaigns/services/campaigns-service';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { countOf } from '@uxcommon/number-text';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

/** The household is null here after "Remove address", until the record is loaded again. */
type LoadedPerson = Omit<Selectable<Persons>, 'household_id'> & { household_id: string | null };

const EMPTY_FORM = {
  first_name: '',
  middle_names: '',
  last_name: '',
  email: '',
  email2: '',
  home_phone: '',
  mobile: '',
  notes: '',
  company_id: '',
  preferred_contact: '',
  linkedin: '',
  twitter: '',
  facebook: '',
  instagram: '',
  assigned_to: '',
  /** Text of each custom field by its id. Every field of the organization has a key here. */
  custom_fields: {} as Readonly<Record<string, string>>,
};

@Component({
  selector: 'pc-person-form',
  imports: [
    Disclosure,
    EmptyState,
    LoadFailed,
    LoadingBlock,
    PcInput,
    PcSelect,
    PcTextarea,
    Tags,
    RouterModule,
    Icon,
    PcDetailHeader,
    SideDrawer,
    PcCard,
    PersonCampaignFacts,
    PersonStandingDraft,
    NewHouseholdAddress,
    PcDatePipe,
  ],
  templateUrl: './person-form.html',
})
export class PersonForm implements OnInit {
  private readonly alertSvc = inject(AlertService);
  private readonly userService = inject(UserService);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly householdsSvc = inject(HouseholdsService);
  private readonly personsSvc = inject(PersonsService);
  private readonly recordLists = inject(RecordListsService);
  private readonly companiesSvc = inject(CompaniesService);
  private readonly router = inject(Router);
  private readonly volunteerSvc = inject(VolunteerService);
  private readonly tagOptionsSvc = inject(TagOptionsService);
  private readonly campaignsSvc = inject(CampaignsService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

  private _loading = createLoadingGate();
  private readonly requestGuard = createRequestGuard(inject(DestroyRef));
  private usersById = new Map<string, IAuthUser>();

  protected readonly householdResource = resource({
    params: () => this.householdId(),
    loader: async ({ params: householdId }) => {
      if (!householdId) return null;
      try {
        return await this.householdsSvc.getById(householdId);
      } catch {
        return null;
      }
    },
  });

  protected readonly addressString = computed(() => {
    const hh = this.householdResource.value() as Households | null | undefined;
    if (!hh || hh.is_placeholder) return null;
    return this.getFormattedAddress(hh);
  });

  /** Overview rail (§6): everyone else sharing this person's household. */
  protected readonly householdMembersResource = resource({
    params: () => this.householdId(),
    loader: async ({ params: householdId }) => {
      if (!householdId) return null;
      try {
        return await this.householdsSvc.getPeopleCount(householdId);
      } catch {
        return null;
      }
    },
  });

  protected readonly companyName = computed(() => {
    const id = this.person()?.company_id;
    if (!id) return null;
    return this.companies().find((c) => c.id === id)?.name ?? null;
  });

  protected readonly preferredContactLabel = computed(() => {
    switch (this.person()?.preferred_contact) {
      case 'email':
        return 'Email';
      case 'mobile':
        return 'Mobile phone';
      case 'home_phone':
        return 'Home phone';
      default:
        return 'No preference';
    }
  });

  protected readonly isPlaceholderHousehold = computed(() => {
    return (this.householdResource.value() as Households | null | undefined)?.is_placeholder ?? false;
  });

  /**
   * Address line with the household's area on the active campaign's own boundary map appended when
   * known, e.g. "312 Alder St … · Ward 3" for a municipal race and "… · Ottawa Centre" for a
   * federal one. The area is dropped when the address has not been placed on a map.
   */
  protected readonly addressWithArea = computed(() => {
    const base = this.addressString();
    if (!base) return null;
    const area = electoralAreaSuffix(this.householdResource.value(), this.campaignContext.seatLabel());
    return area ? `${base} · ${area}` : base;
  });

  // Drawer state for assigning household
  protected readonly assignDrawerOpen = signal(false);
  protected readonly householdResults = signal<GridRow[]>([]);
  protected readonly householdSearch = signal('');
  protected readonly householdsLoading = signal(false);
  /** Debounce + stale-response guard for the household search (command-palette pattern):
   *  un-debounced, every keystroke fired a server query, and a slower older response could
   *  land after a newer one and overwrite its results. */
  private householdFetchTimer: ReturnType<typeof setTimeout> | null = null;
  private householdFetchToken = 0;

  protected readonly pendingHouseholdId = signal<string | null>(null);
  /** A new person's address that has no household yet. The household is made when the person is saved. */
  protected readonly pendingAddress = signal<NewAddress | null>(null);
  protected readonly addressEntryOpen = signal(false);
  private readonly addressEntry = viewChild(NewHouseholdAddress);
  /** True while a person is being moved to a household. */
  protected readonly moving = signal(false);
  protected readonly isLoading = this._loading.visible;

  /** Disables Save immediately on click — the loading gate stays false for its first
   *  300ms by design, which would leave a double-click window. */
  protected readonly saving = signal(false);

  protected readonly emailError = linkedSignal({
    source: () => this.form.email().value(),
    computation: () => null as string | null,
  });
  protected readonly person = signal<LoadedPerson | null>(null);
  /**
   * The stored person this form shows, and the only one it may change. The router keeps the form when
   * the address changes to another person, so the address can already name someone who has not loaded.
   */
  private readonly recordId = computed(() => {
    const id = this.person()?.id;
    return id == null ? null : String(id);
  });
  /** What the server is known to hold of the fields below, as `values()` builds it. A save sends the differences. */
  private stored: Partial<UpdatePersonsType> | null = null;
  protected readonly loadFailed = signal(false);
  /** The server's reason, when it refused. */
  protected readonly loadFailedReason = signal<string | null>(null);
  protected readonly users = signal<IAuthUser[]>([]);
  protected readonly companies = signal<NamedOption[]>([]);
  protected readonly volunteerStats = signal<{ shifts_count: number; total_hours: number } | null>(null);
  protected readonly volunteerHistory = signal<RouterOutputs['volunteer']['getHistoryForPerson']>([]);

  private readonly customFieldsSvc = inject(CustomFieldsService);
  /** The fields the organization added, in display order. */
  protected readonly customFields = this.customFieldsSvc.fields;
  protected readonly customFieldsFailed = signal(false);
  protected readonly customFieldsReading = signal(false);

  protected readonly payload = signal({ ...EMPTY_FORM });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, UpdatePersonsObj);
    validateTree(p.custom_fields, ({ value, fieldTree }) =>
      this.customFields().flatMap((field) => {
        const parsed = parseCustomFieldValue(field, value()[field.id]);
        return parsed.ok ? [] : [{ kind: 'custom_field', message: parsed.reason, fieldTree: fieldTree[field.id] }];
      }),
    );
  });

  private readonly unsavedAddress = computed(() => {
    const typing = this.addressEntry()?.isEmpty() === false;
    return typing || this.pendingAddress() ? ['address'] : [];
  });
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload, this.unsavedAddress);

  /** A person with none of these cannot be recognised in a list or contacted. */
  private readonly hasIdentity = computed(() => {
    const p = this.payload();
    return [p.first_name, p.last_name, p.email, p.email2, p.mobile, p.home_phone].some((value) => !!value?.trim());
  });
  private readonly identityRequested = signal(false);
  /** True once someone tried to create a person with no name, email or phone, until they add one. */
  protected readonly identityMissing = computed(() => this.identityRequested() && !this.hasIdentity());

  protected id = input<string>();
  protected tags = signal<string[]>([]);
  protected issues = signal<string[]>([]);
  protected readonly tagSaver = injectRecordTagSaver({
    service: this.personsSvc,
    recordId: this.recordId,
    tags: this.tags,
    issues: this.issues,
  });

  // Campaign standing captured on the NEW-person form (§15). Support/voting/subscribe
  // are campaign-scoped and can only be written once the person has an id, so they are
  // applied after the add succeeds; do_not_contact is a plain person field folded into
  // the add payload. Bound two-way to <pc-person-standing-draft>.
  protected readonly draftSupport = signal<SupportLevel | ''>('');
  protected readonly draftVoting = signal<VotingStatus | ''>('');
  protected readonly draftSubscribe = signal(false);
  protected readonly draftDnc = signal(false);
  // Volunteer/staff are global person status (§15) — folded straight into the add payload.
  protected readonly draftVolunteer = signal<VolunteerStatus | ''>('');
  protected readonly draftStaff = signal<StaffStatus | ''>('');

  // All known tag/issue names for the dashed "Suggestions:" chips under each editor (§4).
  protected readonly allTagNames = signal<string[]>([]);
  protected readonly allIssueNames = signal<string[]>([]);
  private readonly SUGGESTION_LIMIT = 6;
  protected readonly tagSuggestions = computed(() => this.suggestFrom(this.allTagNames(), this.tags()));
  protected readonly issueSuggestions = computed(() => this.suggestFrom(this.allIssueNames(), this.issues()));

  private suggestFrom(all: string[], applied: string[]): string[] {
    const used = new Set(applied.map((t) => t.toLowerCase().trim()));
    return all.filter((name) => !used.has(name.toLowerCase().trim())).slice(0, this.SUGGESTION_LIMIT);
  }

  /** Add a tag from a suggestion chip — mirrors the typed-add path (updates the list + persists). */
  protected addTagSuggestion(name: string): void {
    if (this.tags().some((t) => t.toLowerCase().trim() === name.toLowerCase().trim())) return;
    this.tags.update((list) => [...list, name]);
    void this.tagSaver.add('tag', name);
  }

  protected addIssueSuggestion(name: string): void {
    if (this.issues().some((t) => t.toLowerCase().trim() === name.toLowerCase().trim())) return;
    this.issues.update((list) => [...list, name]);
    void this.tagSaver.add('issue', name);
  }

  public readonly householdId = computed(() => (this.person()?.household_id ?? null) || this.pendingHouseholdId());

  public mode = input<'new' | 'edit'>('edit');
  protected readonly isNewMode = computed(() => this.mode() === 'new' || !this.id());
  /** The address names a person who is not in the form yet. */
  protected readonly waitingForRecord = computed(() => !!this.id() && !this.person());

  protected readonly formName = computed(() => {
    const v = this.payload();
    return `${v.first_name || ''} ${v.middle_names || ''} ${v.last_name || ''}`.trim();
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const people: PcBreadcrumb = { label: 'People', route: '/people' };
    const id = this.person()?.id;
    if (id) {
      return [people, { label: this.formName() || 'Person', route: ['/people', String(id)] }, { label: 'Edit' }];
    }
    return [people, { label: this.isNewMode() ? 'New person' : 'Edit person' }];
  });

  /** "1 person", "3 people": how many live in a household that was found. */
  protected peopleCount(count: unknown): string {
    return countOf(Number(count ?? 0), 'person', 'people');
  }

  protected readonly formInitials = computed(() => {
    const name = this.formName() || '?';
    return name
      .split(' ')
      .slice(0, 2)
      .map((w) => w[0] ?? '')
      .join('')
      .toUpperCase();
  });

  protected readonly buttonsToShow = computed<'two' | 'three'>(() => (this.isNewMode() ? 'three' : 'two'));

  constructor() {
    // Load users once for display names
    this.userService
      .getUsers()
      .then((u) => {
        this.users.set(u);
        this.usersById = new Map(u.map((x) => [x.id, x]));
      })
      .catch(() => void 0);

    effect(() => {
      this.id();
      void untracked(() => this.loadOnInit());
    });
  }

  public ngOnInit(): void {
    void this.loadCustomFields();
    void this.loadCompanies();
    void this.loadSuggestionNames();
  }

  /** Runs for the first person and again for every other person the address changes to. */
  protected async loadOnInit(): Promise<void> {
    const isCurrent = this.requestGuard.begin();
    this.person.set(null);
    this.loadFailed.set(false);
    this.volunteerStats.set(null);
    this.volunteerHistory.set([]);
    this.closeAssignDrawer();
    this.emptyForm();

    const id = this.id();
    if (id) await this.loadPerson(id, isCurrent);
    if (this.isNewMode()) {
      const state = window.history.state;
      if (state && state.cloneData) {
        const data = state.cloneData;
        this.payload.set({
          first_name: data.first_name ?? '',
          middle_names: data.middle_names ?? '',
          last_name: data.last_name ? `${data.last_name} (Copy)` : '',
          email: data.email ?? '',
          email2: data.email2 ?? '',
          home_phone: data.home_phone ?? '',
          mobile: data.mobile ?? '',
          notes: data.notes ?? '',
          company_id: data.company_id ?? '',
          preferred_contact: data.preferred_contact ?? '',
          linkedin: data.linkedin ?? '',
          twitter: data.twitter ?? '',
          facebook: data.facebook ?? '',
          instagram: data.instagram ?? '',
          assigned_to: data.assigned_to ? String(data.assigned_to) : '',
          custom_fields: this.customFieldTexts(this.clonedCustomFields(data)),
        });
        if (data.household_id) {
          this.pendingHouseholdId.set(data.household_id);
        }
      }
    }
  }

  /** An empty form with nothing left to save, for a person who still has to load or for the next new one. */
  private emptyForm(): void {
    this.payload.set({ ...EMPTY_FORM, custom_fields: this.customFieldTexts({}) });
    this.pendingHouseholdId.set(null);
    this.pendingAddress.set(null);
    this.closeAddressEntry();
    this.tags.set([]);
    this.issues.set([]);
    this.draftSupport.set('');
    this.draftVoting.set('');
    this.draftSubscribe.set(false);
    this.draftDnc.set(false);
    this.draftVolunteer.set('');
    this.draftStaff.set('');
    this.identityRequested.set(false);
    this.emailError.set(null);
    this.form().reset();
  }

  /** The fields can answer after the person did. What was typed in the meantime stays. */
  protected async loadCustomFields(): Promise<void> {
    this.customFieldsReading.set(true);
    try {
      await this.customFieldsSvc.load();
      this.customFieldsFailed.set(false);
      const stored = this.customFieldTexts(
        this.person()?.custom_fields ?? this.clonedCustomFields(window.history.state?.cloneData),
      );
      this.payload.update((p) => ({ ...p, custom_fields: { ...stored, ...p.custom_fields } }));
      if (this.stored) this.stored = { ...this.stored, custom_fields: { ...stored, ...this.stored.custom_fields } };
    } catch (err) {
      console.error('Failed to load the custom fields', err);
      this.customFieldsFailed.set(true);
    } finally {
      this.customFieldsReading.set(false);
    }
  }

  /** The values of the person being copied. A row of the table names each one by its column. */
  private clonedCustomFields(copied: unknown): Record<string, unknown> {
    if (!this.isNewMode() || !isRecord(copied)) return {};
    const stored = readCustomFieldValues(copied['custom_fields']);
    return Object.fromEntries(this.customFields().map(({ id }) => [id, stored[id] ?? copied[customFieldKey(id)]]));
  }

  /** The text of every custom field, as its input takes it, from the values of a stored person. */
  private customFieldTexts(stored: unknown): Record<string, string> {
    const values = readCustomFieldValues(stored);
    return Object.fromEntries(this.customFields().map(({ id }) => [id, String(values[id] ?? '')]));
  }

  /** The control of a custom field, or null until the form knows the field. */
  protected customControl(id: string): FieldTree<string> | null {
    return id in this.payload().custom_fields ? (this.form.custom_fields[id] ?? null) : null;
  }

  protected customInputType(field: CustomField): 'text' | 'number' | 'date' {
    return field.field_type === 'number' || field.field_type === 'date' ? field.field_type : 'text';
  }

  private async loadSuggestionNames() {
    try {
      this.allTagNames.set(await this.tagOptionsSvc.getTagNames('tag'));
      this.allIssueNames.set(await this.tagOptionsSvc.getTagNames('issue'));
    } catch (err) {
      console.error('Failed to load tag/issue suggestions', err);
    }
  }

  private async loadCompanies() {
    try {
      const res = await this.companiesSvc.getAll();
      this.companies.set((res.rows || []).map(toNamedOption));
    } catch {
      this.companies.set([]);
    }
  }

  protected async deletePerson() {
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.confirmDlg.confirm({
      title: 'Delete person',
      message: 'Are you sure you want to delete this person? This action cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.personsSvc.delete(id);
      this.recordLists.reload('persons');
      this.alertSvc.showSuccess('Person deleted');
      if (this.recordId() !== id) return;
      this.form().reset(); // there is nothing left to save, so leaving must not ask
      await this.router.navigate(['/people']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the person. Try again.');
      this.alertSvc.showError(message);
    }
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.formName() || 'this person', () =>
      this.save(undefined, true),
    );
  }

  public async save(done?: () => unknown, stayPut = false): Promise<boolean> {
    if (this.saving()) return false;
    // Without the stored values every field would be sent, and an empty form would erase the record.
    if (this.waitingForRecord()) {
      this.alertSvc.showError('This person has not loaded, so nothing was saved. Reload the page and try again.');
      return false;
    }
    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    if (!this.id() && !this.hasIdentity()) {
      this.identityRequested.set(true);
      this.host.nativeElement.querySelector<HTMLElement>('pc-input input')?.focus();
      return false;
    }
    this.identityRequested.set(false);
    if (!this.addressSettled()) return false;
    const data = this.values();
    if (!this.id()) return this.add(data, done, stayPut);
    const changes = this.changesIn(data);
    if (Object.keys(changes).length === 0) {
      // Nothing to store: Save only closes the page.
      this.form().reset();
      done?.();
      return true;
    }
    return this.update(changes, done);
  }

  /** What a save sends. Of the custom fields too only those that differ, so another person's edit stays. */
  private changesIn(data: UpdatePersonsType): Partial<UpdatePersonsType> {
    const changes = changedValues(this.stored, data);
    if (!changes.custom_fields) return changes;
    const stored = this.stored?.custom_fields ?? {};
    const custom = Object.entries(changes.custom_fields).filter(([id, value]) => value !== stored[id]);
    return { ...changes, custom_fields: Object.fromEntries(custom) };
  }

  /** The fields of the form as the server takes them. */
  private values(): UpdatePersonsType {
    const { custom_fields, ...raw } = this.payload();
    return {
      ...raw,
      ...(Object.keys(custom_fields).length > 0 ? { custom_fields } : {}),
      company_id: raw.company_id || null,
      assigned_to: raw.assigned_to || null,
      preferred_contact: raw.preferred_contact || null,
    } as UpdatePersonsType;
  }

  protected async applyEdit(input: { key: string; value: string; changed: boolean }) {
    if (input.changed) {
      const row = { [input.key]: input.value };
      await this.update(row);
    }
  }

  protected async assignToHousehold(household_id: string) {
    // NEW PERSON: just store the pending selection; it will be sent on save
    if (!this.id()) {
      this.pendingAddress.set(null);
      this.closeAddressEntry();
      this.pendingHouseholdId.set(household_id);
      this.alertSvc.showSuccess('Household selected. It will be saved when you add the person');
      this.closeAssignDrawer();
      return;
    }
    await this.moveTo(() => Promise.resolve(household_id));
  }

  /** The address may have a household already. Then the server answers with that one, and no second one is made. */
  protected async useNewAddress(address: NewAddress): Promise<void> {
    if (!this.id()) {
      this.pendingHouseholdId.set(null);
      this.pendingAddress.set(address);
      this.closeAddressEntry();
      return;
    }
    await this.moveTo(() => this.addHousehold(address));
  }

  private async addHousehold(address: NewAddress): Promise<string> {
    const household = await this.householdsSvc.add(address.household);
    if (household.already_existed) {
      this.alertSvc.showInfo('This address already had a household. No second one was added.');
    }
    return String(household.id);
  }

  /** Ask who moves, then move them. The household is only made once the user has answered. */
  private async moveTo(findHousehold: () => Promise<string>): Promise<void> {
    const id = this.recordId();
    if (!id || this.moving()) return;
    const currentHousehold = this.householdId();
    const who = await this.askWhoMoves(currentHousehold);
    if (who === null || this.recordId() !== id) return;

    this.moving.set(true);
    using _ = this._loading.begin();
    try {
      const household_id = await findHousehold();
      if (household_id !== currentHousehold) {
        if (who === 'all' && currentHousehold) {
          // Single atomic tRPC call to the backend
          await this.personsSvc.moveEntireHousehold(currentHousehold, household_id);
        } else {
          // Only move this person
          await this.personsSvc.update(id, { household_id } as UpdatePersonsType);
        }
        this.recordLists.reload('persons');
      }
      this.alertSvc.showSuccess('Assigned to selected household');

      // update local state for current person and UI
      if (this.recordId() !== id) return;
      this.person.update((p) => (p ? { ...p, household_id } : p));
      this.closeAssignDrawer();
      this.closeAddressEntry();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t assign the household. Try again.'));
    } finally {
      this.moving.set(false);
    }
  }

  /** Null when the user cancels: then nobody moves. */
  private async askWhoMoves(currentHousehold: string | null): Promise<'all' | 'one' | null> {
    // Everyone-in-the-household is only meaningful for a real household. The placeholder
    // household is the shared bucket every address-less person sits in, so "everyone" there
    // would move unrelated contacts across the whole workspace (REVIEW5 T1-10).
    if (currentHousehold && !this.isPlaceholderHousehold()) {
      return this.confirmDlg.choose<'all' | 'one'>({
        title: 'Change household',
        message: 'Apply to everyone in the current household, or just this person?',
        variant: 'info',
        choices: [
          { label: 'Everyone in the current household', value: 'all' },
          { label: 'Just this person', value: 'one' },
        ],
        cancelText: 'Cancel',
      });
    }
    const confirmed = await this.confirmDlg.confirm({
      title: 'Change household',
      message: 'Move this person to this address?',
      variant: 'info',
      confirmText: 'Move this person',
      cancelText: 'Cancel',
    });
    return confirmed ? 'one' : null;
  }

  protected openAddressEntry(): void {
    this.closeAssignDrawer();
    this.addressEntryOpen.set(true);
  }

  protected closeAddressEntry(): void {
    this.addressEntryOpen.set(false);
  }

  /** An address that is still being typed must not be lost by Save. False when the user has to act first. */
  private addressSettled(): boolean {
    const entry = this.addressEntry();
    if (!entry || !this.addressEntryOpen() || entry.isEmpty()) return true;
    if (this.isNewMode()) return entry.useAddress();
    entry.remindToFinish();
    return false;
  }

  protected closeAssignDrawer() {
    this.assignDrawerOpen.set(false);
  }

  protected formatHouseholdRow(row: GridRow) {
    const address = {
      apt: row['apt'] ?? null,
      street_num: row['street_num'] ?? '',
      street1: row['street1'] ?? '',
      street2: row['street2'] ?? '',
      city: row['city'] ?? '',
      state: row['state'] ?? '',
      zip: row['zip'] ?? '',
      country: row['country'] ?? '',
    } as AddressType;
    return this.getFormattedAddress(address);
  }

  protected getId() {
    const id = this.person()?.id;
    if (!id) return null;

    return id as unknown as string;
  }

  protected getUserName(id: string | null | undefined = null): string {
    if (!id) return '?';
    return this.usersById.get(String(id))?.first_name ?? '?';
  }

  protected navigateToHousehold() {
    const household_id = this.householdId();
    if (household_id) {
      void this.router.navigate(['households', household_id]);
    }
  }

  protected onHouseholdSearch(ev: Event) {
    const target = ev.target as HTMLInputElement | null;
    const val = target?.value ?? '';
    this.householdSearch.set(val);
    if (this.householdFetchTimer) clearTimeout(this.householdFetchTimer);
    this.householdFetchTimer = setTimeout(() => void this.fetchHouseholds(), 200);
  }

  protected openAssignDrawer() {
    this.assignDrawerOpen.set(true);
    // Initial fetch
    void this.fetchHouseholds();
  }

  protected async removeAddress() {
    // New person: just clear the pending household — no API call needed yet
    if (!this.id()) {
      this.pendingHouseholdId.set(null);
      this.pendingAddress.set(null);
      return;
    }

    const id = this.recordId();
    if (!id) return;

    const confirmed = await this.confirmDlg.confirm({
      title: 'Remove address',
      message: 'This will move the person to a new blank household (clearing address). Continue?',
      variant: 'danger',
      confirmText: 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    using _ = this._loading.begin();
    try {
      await this.personsSvc.removeHousehold(id);
      this.recordLists.reload('persons');
      if (this.recordId() === id) this.person.update((p) => (p ? { ...p, household_id: null } : p));
      this.alertSvc.showInfo('The person has been removed from the household. You may select a different household');
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t remove the person from the household. Try again.'));
    }
  }

  private async add(data: UpdatePersonsType, done?: () => unknown, stayPut = false): Promise<boolean> {
    if (data.custom_fields) {
      const filled = Object.entries(data.custom_fields).filter(([, value]) => value !== '');
      data = { ...data, custom_fields: Object.fromEntries(filled) };
    }

    // do_not_contact is a plain person field — save it with the person.
    if (this.draftDnc()) {
      data = { ...data, do_not_contact: true } as UpdatePersonsType;
    }

    // Volunteer/staff are global person status (§15) — fold non-empty values in.
    if (this.draftVolunteer()) {
      data = { ...data, volunteer_status: this.draftVolunteer() } as UpdatePersonsType;
    }
    if (this.draftStaff()) {
      data = { ...data, staff_status: this.draftStaff() } as UpdatePersonsType;
    }

    // Snapshot the tags, issues and campaign-scoped standing NOW, before the success handler
    // resets their signals — they are applied after the person id exists.
    const standing = {
      tags: this.tags(),
      issues: this.issues(),
      support: this.draftSupport(),
      voting: this.draftVoting(),
      subscribe: this.draftSubscribe(),
      email: this.payload().email,
    };

    this.emailError.set(null);
    this.saving.set(true);
    using _ = this._loading.begin();
    try {
      const newAddress = this.pendingAddress();
      if (newAddress) {
        // Kept as the chosen household: if adding the person fails now, the next try uses it.
        this.pendingHouseholdId.set(await this.addHousehold(newAddress));
        this.pendingAddress.set(null);
      }
      const household_id = this.pendingHouseholdId();
      if (household_id) data = { ...data, household_id } as UpdatePersonsType;
      const created: unknown = await this.personsSvc.add(data, { context: { skipErrorHandler: true } });
      this.alertSvc.showSuccess(`Added ${this.formName() || 'person'}.`);
      this.recordLists.reload('persons');
      void this.applyStanding(created, standing);
      // `stayPut` is the leave guard saving on its way out: the person is stored, so empty the form
      // exactly as the Save button does — it just doesn't hand control back to a done().
      if (done || stayPut) {
        done?.();
        this.emptyForm();
      }
      return true;
    } catch (err: unknown) {
      if (this.isDuplicateEmailError(err)) {
        this.emailError.set('This email address is already used by another person.');
      } else {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t save the person. Try again.'));
      }
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Apply the tags, issues and standing captured on the add form once the person exists (§15).
   * Campaign-scoped writes are keyed to the active context; a failure here does
   * not undo the person — it was already saved — so we surface a soft error.
   */
  private async applyStanding(
    created: unknown,
    standing: {
      tags: string[];
      issues: string[];
      support: SupportLevel | '';
      voting: VotingStatus | '';
      subscribe: boolean;
      email: string;
    },
  ): Promise<void> {
    const personId = isRecord(created) && created['id'] != null ? String(created['id']) : null;
    if (!personId) return;

    if (standing.tags.length > 0 || standing.issues.length > 0) {
      const failed = await attachToNewRecord(this.personsSvc, this.tagOptionsSvc, personId, standing);
      if (failed) this.alertSvc.showError(`The person was added, but these could not be saved: ${failed}.`);
      this.personsSvc.triggerRefresh();
    }

    const wantsFact = !!standing.support || !!standing.voting;
    const wantsSubscription = standing.subscribe && !!standing.email.trim();
    if (!wantsFact && !wantsSubscription) return;

    try {
      await this.campaignContext.ensureLoaded();
      const campaign_id = this.campaignContext.activeCampaignId();
      if (!campaign_id) return;

      if (wantsFact) {
        await this.campaignsSvc.upsertPersonFact({
          campaign_id,
          person_id: personId,
          ...(standing.support ? { support_level: standing.support } : {}),
          ...(standing.voting ? { voting_status: standing.voting } : {}),
        });
      }
      if (wantsSubscription) {
        await this.campaignsSvc.setSubscription({ campaign_id, person_id: personId, status: 'subscribed' });
      }
      this.personsSvc.triggerRefresh();
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'The person was added, but we couldn’t save their campaign standing.'),
      );
    }
  }

  private isDuplicateEmailError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    // tRPC wraps backend errors; check both data.httpStatus and message
    return (
      errorHttpStatus(err) === 409 ||
      String('message' in err ? err.message : '')
        .toLowerCase()
        .includes('already exists')
    );
  }

  private async fetchHouseholds() {
    const token = ++this.householdFetchToken;
    try {
      this.householdsLoading.set(true);
      const opts = {
        searchStr: this.householdSearch(),
        limit: 25,
        columns: ['id', 'street_num', 'street1', 'street2', 'apt', 'city', 'state', 'zip', 'country', 'persons_count'],
      };
      const res = await this.householdsSvc.getAll(opts);
      if (token !== this.householdFetchToken) return; // a newer query superseded this one
      this.householdResults.set(res.rows || []);
    } catch (err) {
      if (token !== this.householdFetchToken) return;
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load the households. Try again.'));
      this.householdResults.set([]);
    } finally {
      if (token === this.householdFetchToken) this.householdsLoading.set(false);
    }
  }

  private getFormattedAddress(address: AddressType): string {
    const parts: string[] = [];

    const streetParts = [
      address.apt ? `Apt ${address.apt}` : null,
      address.street_num,
      address.street1,
      address.street2,
    ].filter(Boolean);

    const locationParts = [address.city, address.state, address.zip, address.country].filter(Boolean);

    if (streetParts.length) parts.push(streetParts.join(' ').trim());
    if (locationParts.length) parts.push(locationParts.join(', ').trim());

    const formatted = parts.join(', ').trim();
    return formatted || 'No Address Assigned';
  }

  private async loadPerson(id: string, isCurrent: () => boolean): Promise<void> {
    using _ = this._loading.begin();
    try {
      const person = (await this.personsSvc.getById(id, { skipErrorHandler: true })) as
        Selectable<Persons> | null | undefined;
      if (!isCurrent()) return;
      if (!person) throw new Error('The server sent no person');
      this.person.set(person);

      // Before the tags: a failed tag request must not leave the form blank.
      this.refreshForm();
      try {
        await this.updateTags();
      } catch (err) {
        if (!isCurrent()) return;
        this.alertSvc.showError(
          getUserErrorMessage(err, 'We couldn’t load the tags and issues. Refresh the page to try again.'),
        );
      }
      if (isCurrent()) await this.loadVolunteerInfo(id);
    } catch (err) {
      if (!isCurrent()) return;
      this.loadFailedReason.set(loadFailureReason(err) ?? null);
      this.loadFailed.set(true);
      console.error('Failed to load the person', err);
    }
  }

  private refreshForm() {
    const person = this.person();
    if (!person) return;

    this.payload.set({
      first_name: person.first_name ?? '',
      middle_names: person.middle_names ?? '',
      last_name: person.last_name ?? '',
      email: person.email ?? '',
      email2: person.email2 ?? '',
      home_phone: person.home_phone ?? '',
      mobile: person.mobile ?? '',
      notes: person.notes ?? '',
      company_id: person.company_id ?? '',
      preferred_contact: person.preferred_contact ?? '',
      linkedin: person.linkedin ?? '',
      twitter: person.twitter ?? '',
      facebook: person.facebook ?? '',
      instagram: person.instagram ?? '',
      assigned_to: person.assigned_to ? String(person.assigned_to) : '',
      custom_fields: this.customFieldTexts(person.custom_fields),
    });
    this.stored = this.values();
  }

  // Friendly labels for the field-naming save toast (§4).
  private readonly fieldLabels: Record<string, string> = {
    first_name: 'first name',
    middle_names: 'middle name',
    last_name: 'last name',
    email: 'email',
    email2: 'secondary email',
    mobile: 'mobile phone',
    home_phone: 'home phone',
    company_id: 'company',
    preferred_contact: 'preferred contact',
    assigned_to: 'owner',
    notes: 'notes',
    linkedin: 'LinkedIn',
    twitter: 'X',
    facebook: 'Facebook',
    instagram: 'Instagram',
  };

  private changedFieldLabels(): string[] {
    return [...this.changedStandardLabels(), ...this.changedCustomLabels()];
  }

  private changedCustomLabels(): string[] {
    return this.customFields()
      .filter(({ id }) => this.customControl(id)?.().dirty())
      .map(({ name }) => name);
  }

  private changedStandardLabels(): string[] {
    const f = this.form as unknown as Record<string, () => { dirty?: () => boolean }>;
    return Object.keys(this.fieldLabels)
      .filter((k) => {
        try {
          return !!f[k]?.().dirty?.();
        } catch {
          return false;
        }
      })
      .map((k) => this.fieldLabels[k]!);
  }

  private joinWithAnd(items: string[]): string {
    if (items.length <= 1) return items[0] ?? '';
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  }

  private async update(data: Partial<UpdatePersonsType>, done?: () => unknown): Promise<boolean> {
    const id = this.recordId();
    if (!id) return false;

    const changed = this.changedFieldLabels();
    const savedName = this.formName() || 'person';

    this.emailError.set(null);
    this.saving.set(true);
    using _ = this._loading.begin();
    try {
      await this.personsSvc.update(id, data, { context: { skipErrorHandler: true } });
      // Name the fields that changed (§4), e.g. "Saved Amira Hassan — email and mobile phone updated".
      const detail = changed.length ? `: ${this.joinWithAnd(changed)} updated` : '';
      this.alertSvc.showSuccess(`Saved ${savedName}${detail}.`);
      this.recordLists.reload('persons');
      // The form can show another person by now: it stays open, with what was typed for them.
      if (this.recordId() !== id) return true;
      const custom_fields = { ...this.stored?.custom_fields, ...data.custom_fields };
      this.stored = { ...this.stored, ...data, custom_fields };
      this.form().reset();
      done?.();
      return true;
    } catch (err: unknown) {
      if (this.recordId() === id && this.isDuplicateEmailError(err)) {
        this.emailError.set('This email address is already used by another person.');
      } else {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t save the person. Try again.'));
      }
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  private async updateTags() {
    const id = this.recordId();
    if (!id) return;

    const tags = await this.personsSvc.getTags(id, 'tag');
    if (this.recordId() !== id) return;
    this.tags.set(tags);

    const issues = await this.personsSvc.getTags(id, 'issue');
    if (this.recordId() === id) this.issues.set(issues);
  }

  private async loadVolunteerInfo(id: string) {
    try {
      const stats = await this.volunteerSvc.getVolunteerStats(id);
      if (this.recordId() !== id) return;
      this.volunteerStats.set(stats);
      const history = await this.volunteerSvc.getHistoryForPerson(id);
      if (this.recordId() === id) this.volunteerHistory.set(history || []);
    } catch (err) {
      console.error('Failed to load volunteer info', err);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
