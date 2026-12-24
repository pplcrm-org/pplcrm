import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { form, validateStandardSchema } from '@angular/forms/signals';
import { Router, RouterModule } from '@angular/router';
import { UpdateHouseholdsType, UpdateHouseholdsObj } from '../../../../../../../libs/common/src';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { AddressAutocomplete } from '@uxcommon/components/address-autocomplete/address-autocomplete';
import { Tags } from '@experiences/tags/ui/tags';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Card as PcCard } from '@uxcommon/components/card/card';
import { AddressFormGroup as PcAddressFormGroup } from '@uxcommon/components/address-form-group/address-form-group';
import { GeocodeRetry, type GeocodeRetryResult } from './geocode-retry';
import { GeocodeChip } from '@uxcommon/components/geocode-chip/geocode-chip';

import type { Selectable } from 'kysely';
import { changedValues } from '../../../shared/changed-values';
import { HouseholdsService } from '../services/households-service';
import { readHouseholdAreas, isWaitingForDailyLimit } from '../services/household-areas';
import { Households, AddressType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { attachToNewRecord } from '../../tags/services/attach-to-new-record';
import { RecordListsService } from '../../../services/record-lists.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PersonsService } from '../../persons/services/persons-service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { getUserErrorMessage } from '@frontend/services/api/user-message';

const EMPTY_FORM = {
  formatted_address: '',
  type: '',
  lat: 0,
  lng: 0,
  street_num: '',
  street1: '',
  street2: '',
  apt: '',
  city: '',
  state: '',
  country: '',
  zip: '',
  home_phone: '',
  notes: '',
};

/** The address fields that decide the place on the map. A unit number does not move the building. */
const LOCATION_FIELDS = ['street_num', 'street1', 'street2', 'city', 'state', 'zip', 'country'] as const;

/** Saved together: the parts of an address and its place on the map mean something only as a set. */
const ADDRESS_GROUP = [['apt', ...LOCATION_FIELDS, 'formatted_address', 'type', 'lat', 'lng']] as const;

/** The parts of an address as the form holds them. A phone number is not one of them. */
const ADDRESS_FIELDS = ['apt', ...LOCATION_FIELDS] as const;

function locationKey(address: Record<(typeof LOCATION_FIELDS)[number], string>): string {
  return JSON.stringify(LOCATION_FIELDS.map((field) => address[field].trim()));
}

@Component({
  selector: 'pc-household-form',
  imports: [
    PcTextarea,
    AddressAutocomplete,
    Tags,
    Icon,
    RouterModule,
    PcDetailHeader,
    PcCard,
    PcAddressFormGroup,
    GeocodeChip,
    GeocodeRetry,
    DatePipe,
  ],
  templateUrl: './household-form.html',
})
export class HouseholdForm {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alertSvc = inject(AlertService);
  private readonly householdsSvc = inject(HouseholdsService);
  private readonly tagOptionsSvc = inject(TagOptionsService);
  private readonly router = inject(Router);
  private readonly dialogSvc = inject(ConfirmDialogService);
  private readonly personsSvc = inject(PersonsService);
  private readonly recordLists = inject(RecordListsService);

  private _loading = createLoadingGate();
  private readonly requestGuard = createRequestGuard(inject(DestroyRef));

  /** Disables Save immediately on click — the loading gate stays false for its first
   *  300ms by design, which would leave a double-click window. */
  protected readonly saving = signal(false);

  protected readonly household = signal<Selectable<Households> | null>(null);
  /**
   * The stored household this form shows, and the only one it may change. The router keeps the form when
   * the address changes to another household, so the address can already name one that has not loaded.
   */
  private readonly recordId = computed(() => {
    const id = this.household()?.id;
    return id == null ? null : String(id);
  });
  /** What the server is known to hold of the fields below, as `values()` builds it. A save sends the differences. */
  private stored: Partial<UpdateHouseholdsType> | null = null;
  protected readonly loadFailed = signal(false);
  protected readonly waitingForDailyLimit = computed(() => isWaitingForDailyLimit(this.household()));

  /** Show the new location status; nothing else on the page changes, so unsaved edits stay. */
  protected onLookupQueued(result: GeocodeRetryResult): void {
    this.household.update((h) => (h ? { ...h, ...result } : h));
  }

  /** Member count for the Overview rail — loaded alongside the household (§6). */
  protected readonly peopleCount = signal(0);

  /**
   * Every boundary this address falls inside, one entry per map the workspace holds. There is no
   * fixed number of them: an address can be in a federal riding, a provincial riding, a city ward
   * and a precinct all at once, which is why the rail used to show three fixed rows and now shows a
   * list.
   */
  protected readonly electoralAreas = computed(() => readHouseholdAreas(this.household()));

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const households: PcBreadcrumb = { label: 'Households', route: '/households' };
    const id = this.household()?.id;
    if (id) {
      return [households, { label: 'Household', route: ['/households', String(id)] }, { label: 'Edit' }];
    }
    return [households, { label: this.isNewMode() ? 'New household' : 'Edit household' }];
  });

  protected addressVerified = false;

  /** The text in the Google address search box. */
  protected readonly addressSearch = signal('');

  /** Signals so pc-tags' two-way binding propagates new array references back here. */
  protected readonly tags = signal<string[]>([]);

  protected readonly issues = signal<string[]>([]);

  protected readonly payload = signal({ ...EMPTY_FORM });

  /** The address that the payload's coordinates and formatted address belong to. */
  private readonly locatedAddress = signal(locationKey(this.payload()));

  /** True once the address was changed by hand, so the coordinates are those of another address. */
  private readonly locationOutdated = computed(() => locationKey(this.payload()) !== this.locatedAddress());

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, UpdateHouseholdsObj);
  });

  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload);

  /** True once Save was pressed without an address. */
  private readonly addressAsked = signal(false);
  /** Every household needs an address; people without one belong to the placeholder household. */
  protected readonly addressError = computed(() =>
    this.addressAsked() && this.addressBlank() ? 'Enter an address.' : null,
  );
  private readonly addressBlank = computed(() => ADDRESS_FIELDS.every((field) => !this.payload()[field].trim()));

  protected readonly addressString = computed(() => {
    const raw = this.payload();

    // If formatted_address is present (e.g. populated via Google Places autocomplete)
    if (raw.formatted_address && !this.locationOutdated()) {
      return raw.formatted_address;
    }

    const parts: string[] = [];

    const streetParts = [raw.apt ? `Apt ${raw.apt}` : null, raw.street_num, raw.street1, raw.street2].filter(Boolean);

    const locationParts = [raw.city, raw.state, raw.zip, raw.country].filter(Boolean);

    if (streetParts.length) {
      parts.push(streetParts.join(' ').trim());
    }
    if (locationParts.length) {
      parts.push(locationParts.join(', ').trim());
    }

    return parts.join(', ').trim();
  });

  protected id = input<string>();
  protected isLoading = this._loading.visible;

  public mode = input<'new' | 'edit'>('edit');
  protected readonly isNewMode = computed(() => this.mode() === 'new' || !this.id());
  /** The address names a household that is not in the form yet. */
  protected readonly waitingForRecord = computed(() => !!this.id() && !this.household());

  constructor() {
    effect(() => {
      this.id();
      void untracked(() => this.loadOnInit());
    });
  }

  public handleAddressChange(address: AddressType) {
    const end = this._loading.begin();
    try {
      if (!address || !address.street1) {
        this.alertSvc.showError('Please select the correct address from the list or leave it blank');
        return;
      }
      this.payload.update((prev) => ({
        ...prev,
        formatted_address: address.formatted_address ?? '',
        type: address.type ?? '',
        lat: address.lat ?? 0,
        lng: address.lng ?? 0,
        street_num: address.street_num ?? '',
        street1: address.street1 ?? '',
        street2: address.street2 ?? '',
        apt: address.apt ?? '',
        city: address.city ?? '',
        state: address.state ?? '',
        country: address.country ?? '',
        zip: address.zip ?? '',
      }));
      this.locatedAddress.set(locationKey(this.payload()));
      this.form.street1().markAsDirty();
      this.addressVerified = true;
    } finally {
      end();
    }
  }

  /** Runs for the first household and again for every other household the address changes to. */
  protected async loadOnInit(): Promise<void> {
    const isCurrent = this.requestGuard.begin();
    this.household.set(null);
    this.loadFailed.set(false);
    this.peopleCount.set(0);
    this.emptyForm();

    const id = this.id();
    if (id) await this.loadHousehold(id, isCurrent);
    if (this.isNewMode()) {
      const state = window.history.state;
      if (state && state.cloneData) {
        const data = state.cloneData;
        this.payload.set({
          formatted_address: data.formatted_address ?? '',
          type: data.type ?? '',
          lat: data.lat ?? 0,
          lng: data.lng ?? 0,
          street_num: data.street_num ?? '',
          street1: data.street1 ?? '',
          street2: data.street2 ?? '',
          apt: data.apt ?? '',
          city: data.city ?? '',
          state: data.state ?? '',
          country: data.country ?? '',
          zip: data.zip ?? '',
          home_phone: data.home_phone ?? '',
          notes: data.notes ?? '',
        });
        this.locatedAddress.set(locationKey(this.payload()));
      }
    }
  }

  /** An empty form with nothing left to save, for a household that still has to load or for the next new one. */
  private emptyForm(): void {
    this.payload.set({ ...EMPTY_FORM });
    this.locatedAddress.set(locationKey(this.payload()));
    this.addressVerified = false;
    this.addressSearch.set('');
    this.addressAsked.set(false);
    this.tags.set([]);
    this.issues.set([]);
    this.form().reset();
  }

  protected async applyEdit(input: { key: string; value: string; changed: boolean }) {
    if (input.changed) {
      const row = { [input.key]: input.value };
      await this.update(row);
    }
  }

  protected async deleteHousehold() {
    const id = this.recordId();
    if (!id) return;
    const end = this._loading.begin();
    try {
      // Fetch people belonging to this household
      const people = (await this.personsSvc.getByHouseholdId(id, { columns: ['id'] })) as Array<{ id: string }>;
      const personIds = people.map((p) => p.id);
      const peopleCount = personIds.length;

      if (peopleCount > 0) {
        // Show the 3-option warning dialog
        const choice = await this.dialogSvc.choose<'delete-people' | 'keep-people'>({
          title: 'Households have people',
          message: `1 household(s) being deleted contain ${peopleCount} person(s).\nWhat would you like to do with those people?`,
          variant: 'warning',
          choices: [
            { label: 'Delete people too', value: 'delete-people', variant: 'danger' },
            { label: 'Keep people, just remove their address', value: 'keep-people', variant: 'warning' },
          ],
          cancelText: 'Cancel',
        });

        if (!choice) return; // Handled (user clicked Cancel, so do nothing)

        if (choice === 'keep-people') {
          for (const pid of personIds) {
            await this.personsSvc.removeHousehold(pid);
          }
        } else if (choice === 'delete-people') {
          await this.personsSvc.deleteMany(personIds);
        }
      } else {
        const confirmed = await this.dialogSvc.confirm({
          title: 'Delete household',
          message: 'Are you sure you want to delete this household? This action cannot be undone.',
          variant: 'danger',
          confirmText: 'Delete',
        });
        if (!confirmed) return;
      }

      await this.householdsSvc.delete(id);
      this.recordLists.reload('households');
      this.alertSvc.showSuccess('Household deleted');
      if (this.recordId() !== id) return;
      this.form().reset(); // there is nothing left to save, so leaving must not ask
      await this.router.navigate(['/households']);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : isRecord(err) &&
              isRecord(err['data']) &&
              typeof err['data']['message'] === 'string' &&
              err['data']['message']
            ? err['data']['message']
            : 'Unable to delete household';
      this.alertSvc.showError(message);
    } finally {
      end();
    }
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.addressString() || 'this household', () =>
      this.save(undefined, true),
    );
  }

  protected async save(done?: () => unknown, stayPut = false): Promise<boolean> {
    if (this.saving()) return false;
    // Without the stored values every field would be sent, and an empty form would erase the record.
    if (this.waitingForRecord()) {
      this.alertSvc.showError('This household has not loaded, so nothing was saved. Reload the page and try again.');
      return false;
    }
    this.form().markAsTouched();
    this.addressAsked.set(true);
    if (this.form().invalid() || this.addressBlank()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    const data = this.values();
    if (!this.id()) {
      this.saving.set(true);
      const end = this._loading.begin();
      try {
        const result = await this.householdsSvc.add(data);
        this.announceAdded(result);
        this.householdsSvc.triggerRefresh();
        const names = { tags: this.tags(), issues: this.issues() };
        if (names.tags.length > 0 || names.issues.length > 0) {
          const failed = await attachToNewRecord(this.householdsSvc, this.tagOptionsSvc, String(result.id), names);
          if (failed) {
            const what = result.already_existed ? 'was there already' : 'was added';
            this.alertSvc.showError(`The household ${what}, but these could not be saved: ${failed}.`);
          }
          this.householdsSvc.triggerRefresh();
        }
        // Mark the form pristine so the deactivate guard doesn't prompt
        // "Leave without saving?" on the post-save navigation.
        this.form().reset();
        const addAnother = done?.() === true;
        // stayPut: the leave guard saved on the way out — the router is already navigating.
        if (addAnother) this.emptyForm();
        else if (!stayPut) await this.router.navigate(['/households', result.id]);
        return true;
      } catch (err: unknown) {
        this.alertSvc.showError(getUserErrorMessage(err, 'Could not add the household. Please try again.'));
        return false;
      } finally {
        end();
        this.saving.set(false);
      }
    }
    const changes = changedValues(this.stored, data, ADDRESS_GROUP);
    if (Object.keys(changes).length === 0) {
      // Nothing to store: Save only closes the page.
      this.form().reset();
      done?.();
      return true;
    }
    return this.update(changes, done);
  }

  /** The fields of the form as the server takes them. */
  private values(): UpdateHouseholdsType {
    const raw = this.payload();
    const outdated = this.locationOutdated();
    return {
      home_phone: raw.home_phone,
      street_num: raw.street_num,
      street1: raw.street1,
      street2: raw.street2,
      apt: raw.apt,
      city: raw.city,
      state: raw.state,
      zip: raw.zip,
      country: raw.country,
      notes: raw.notes,
      formatted_address: outdated ? null : raw.formatted_address || null,
      type: outdated ? null : raw.type || null,
      lat: outdated ? null : raw.lat || null,
      lng: outdated ? null : raw.lng || null,
    };
  }

  /** The address may have had a household already: then no second one is made, and its own phone and notes are kept. */
  private announceAdded(result: { already_existed?: boolean; not_saved?: string[] }): void {
    if (!result.already_existed) {
      this.alertSvc.showSuccess('Household added.');
      return;
    }
    this.alertSvc.showInfo('This address already had a household. No second one was added.');
    const labels: Record<string, string> = { home_phone: 'phone number', notes: 'notes' };
    const notSaved = (result.not_saved ?? []).map((field) => labels[field] ?? field);
    if (notSaved.length === 0) return;
    this.alertSvc.showWarn(
      `What you typed for the ${notSaved.join(' and the ')} was not saved: this household already has something there.`,
    );
  }

  protected async tagAdded(tag: string) {
    const id = this.recordId();
    if (!id) return;
    try {
      await this.householdsSvc.attachTag(id, tag, 'tag');
      this.householdsSvc.triggerRefresh();
      await this.tagOptionsSvc.invalidate('tag');
    } catch (err) {
      console.error('Failed to attach tag:', err);
      // The chip is rendered optimistically, so a failed save left a tag on screen that was
      // never stored. Take it back off and say why.
      if (this.recordId() === id) this.tags.update((curr) => curr.filter((t) => t !== tag));
      this.alertSvc.showError(getUserErrorMessage(err, `Could not add the tag "${tag}". Please try again.`));
    }
  }

  protected async tagRemoved(tag: string) {
    const id = this.recordId();
    if (!id) return;
    try {
      await this.householdsSvc.detachTag(id, tag, 'tag');
      this.householdsSvc.triggerRefresh();
      await this.tagOptionsSvc.invalidate('tag');
    } catch (err) {
      console.error('Failed to detach tag:', err);
      if (this.recordId() === id) this.tags.update((curr) => (curr.includes(tag) ? curr : [...curr, tag]));
      this.alertSvc.showError(getUserErrorMessage(err, `Could not remove the tag "${tag}". Please try again.`));
    }
  }

  protected async issueAdded(issue: string) {
    const id = this.recordId();
    if (!id) return;
    try {
      await this.householdsSvc.attachTag(id, issue, 'issue');
      this.householdsSvc.triggerRefresh();
      await this.tagOptionsSvc.invalidate('issue');
    } catch (err) {
      console.error('Failed to attach issue:', err);
      if (this.recordId() === id) this.issues.update((curr) => curr.filter((i) => i !== issue));
      this.alertSvc.showError(getUserErrorMessage(err, `Could not add the issue "${issue}". Please try again.`));
    }
  }

  protected async issueRemoved(issue: string) {
    const id = this.recordId();
    if (!id) return;
    try {
      await this.householdsSvc.detachTag(id, issue, 'issue');
      this.householdsSvc.triggerRefresh();
      await this.tagOptionsSvc.invalidate('issue');
    } catch (err) {
      console.error('Failed to detach issue:', err);
      if (this.recordId() === id) this.issues.update((curr) => (curr.includes(issue) ? curr : [...curr, issue]));
      this.alertSvc.showError(getUserErrorMessage(err, `Could not remove the issue "${issue}". Please try again.`));
    }
  }

  private async getTags(id: string, isCurrent: () => boolean): Promise<void> {
    const tags = await this.householdsSvc.getTags(id, 'tag');
    if (!isCurrent()) return;
    this.tags.set(tags);
    const issues = await this.householdsSvc.getTags(id, 'issue');
    if (isCurrent()) this.issues.set(issues);
  }

  private async loadHousehold(id: string, isCurrent: () => boolean): Promise<void> {
    const end = this._loading.begin();

    try {
      const household = (await this.householdsSvc.getById(id)) as Selectable<Households> | null | undefined;
      if (!isCurrent()) return;
      if (!household) throw new Error('The server sent no household');
      this.household.set(household);
      // Before the tags: a failed tag request must not leave the form blank.
      this.refreshForm();
      try {
        await this.getTags(id, isCurrent);
      } catch (err) {
        if (!isCurrent()) return;
        this.alertSvc.showError(getUserErrorMessage(err, 'Could not load the tags and issues. Please try again.'));
      }
      const people = await this.householdsSvc.getPeopleCount(id).catch(() => 0);
      if (isCurrent()) this.peopleCount.set(people);
    } catch (err) {
      if (!isCurrent()) return;
      this.loadFailed.set(true);
      this.alertSvc.showError(getUserErrorMessage(err, 'Could not load the household. Please try again.'));
    } finally {
      end();
    }
  }

  private refreshForm() {
    const household = this.household();
    if (!household) return;

    this.payload.set({
      formatted_address: household.formatted_address ?? '',
      type: household.type ?? '',
      lat: household.lat ?? 0,
      lng: household.lng ?? 0,
      street_num: household.street_num ?? '',
      street1: household.street1 ?? '',
      street2: household.street2 ?? '',
      apt: household.apt ?? '',
      city: household.city ?? '',
      state: household.state ?? '',
      country: household.country ?? '',
      zip: household.zip ?? '',
      home_phone: household.home_phone ?? '',
      notes: household.notes ?? '',
    });
    this.locatedAddress.set(locationKey(this.payload()));
    this.stored = this.values();
    this.form().reset();
  }

  private async update(data: Partial<UpdateHouseholdsType>, done?: () => unknown): Promise<boolean> {
    const id = this.recordId();
    if (!id) {
      return false;
    }

    this.saving.set(true);
    const end = this._loading.begin();
    try {
      await this.householdsSvc.update(id, data);
      this.alertSvc.showSuccess('Household updated.');
      this.recordLists.reload('households');
      // The form can show another household by now: it stays open, with what was typed for that one.
      if (this.recordId() !== id) return true;
      this.stored = { ...this.stored, ...data };
      this.form().reset();
      done?.();
      return true;
    } catch (err: unknown) {
      this.alertSvc.showError(getUserErrorMessage(err, 'Could not save the household. Please try again.'));
      return false;
    } finally {
      end();
      this.saving.set(false);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
