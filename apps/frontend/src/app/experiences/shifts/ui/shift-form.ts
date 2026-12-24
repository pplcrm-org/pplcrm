import { ElementRef, Component, computed, effect, inject, input, signal, untracked, OnInit } from '@angular/core';
import { FormField, form, validateStandardSchema } from '@angular/forms/signals';
import { Router, RouterModule } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Card as PcCard } from '@uxcommon/components/card/card';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { EntityOverview as PcEntityOverview } from '@uxcommon/components/entity-overview/entity-overview';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { FieldsSelector } from '@uxcommon/components/fields-selector/fields-selector';
import { PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';

import {
  AddVolunteerEventObj,
  AddVolunteerEventType,
  UpdateVolunteerEventType,
  UpdateVolunteerShiftType,
  VolunteerStatus,
} from '../../../../../../../libs/common/src';
import { AuthService } from '../../../auth/auth-service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { TimeZoneLabelPipe } from '../../../shared/pipes/time-zone-label.pipe';
import { publicPageUrl } from '../../../shared/public-pages';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PersonsService } from '../../persons/services/persons-service';
import { injectTypedTimes } from '../../events/ui/typed-times';
import { ShiftsService } from '../services/shifts-service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { changedValues } from '../../../shared/changed-values';

/** Saved together: a new start with the end that somebody else moved is a time nobody chose. */
const TOGETHER = [['start_time', 'end_time']] as const;

/** True only for a real typed zero — a blank field (null or '') means "unlimited". */
function isZeroCapacity(capacity: number | null): boolean {
  if (capacity == null || String(capacity).trim() === '') return false;
  return Number(capacity) === 0;
}

/** 'former' is left out, as on the team page: someone who quit shouldn't be added again silently. */
const ADDABLE_VOLUNTEER_STATUSES = ['prospective', 'active', 'inactive'] as const satisfies readonly VolunteerStatus[];

/** Normalizes a roster row's hours field for the wire: blank stays null, a typed 0 stays 0. */
function normalizeHoursWorked(hours: unknown): number | null {
  if (hours == null || String(hours).trim() === '') return null;
  return Number(hours);
}

@Component({
  selector: 'pc-shift-form',
  imports: [
    PcDateTimePipe,
    TimeZoneLabelPipe,
    FormField,
    PcInput,
    PcTextarea,
    RouterModule,
    Icon,
    PcDetailHeader,
    PcEntityOverview,
    PcCard,
    FieldsSelector,
    PublicLinkPanel,
  ],
  templateUrl: './shift-form.html',
  providers: [VolunteerService],
})
export class ShiftFormComponent implements OnInit {
  private readonly _loading = createLoadingGate();
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly personsSvc = inject(PersonsService);
  private readonly router = inject(Router);
  private readonly volunteerEventsSvc = inject(ShiftsService);
  private readonly volunteerSvc = inject(VolunteerService);

  private slugTimeoutId: ReturnType<typeof setTimeout> | null = null;

  protected readonly selectedFields = signal<string[]>(['first_name', 'last_name', 'email', 'mobile', 'notes']);
  protected readonly publicUrl = computed(() => {
    const slug = this.payload().slug;
    if (!slug || this.isNew()) return '';
    return publicPageUrl(this.auth.getUser()?.tenant_slug, `v/${slug}`);
  });

  protected readonly detail = signal<any>(null);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const shifts: PcBreadcrumb = { label: 'Events & shifts', route: '/events/shifts' };
    const id = this.id();
    if (id) {
      return [
        shifts,
        { label: this.detail()?.name || 'Volunteer event', route: ['/events/shifts', id] },
        { label: 'Edit' },
      ];
    }
    return [shifts, { label: 'New volunteer event' }];
  });

  protected readonly payload = signal({
    name: '',
    slug: '',
    description: '',
    location_address: '',
    start_time: '',
    end_time: '',
    capacity: null as number | null,
    contact_email: '',
    contact_phone: '',
    is_private: false,
    send_reminder: true,
    send_signup_confirmation: true,
    send_volunteer_alert: true,
  });
  /** The start and end, typed and shown on the workspace's clock. */
  protected readonly times = injectTypedTimes(this.payload);
  protected readonly endBeforeStartError = this.times.endsBeforeItStarts;
  protected readonly volunteerListUrl = computed(() => publicPageUrl(this.auth.getUser()?.tenant_slug, 'volunteer'));
  protected readonly error = signal<string | null>(null);
  protected readonly eventPassed = computed(() => {
    const end = this.times.end();
    return end !== null && end < new Date();
  });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddVolunteerEventObj);
  });
  /** The event as loaded or last saved, as `values()` builds it. A save sends the differences. */
  private stored: ReturnType<typeof this.values> | null = null;
  /** The signup fields as last loaded or saved; they are ticked in a picker, not in the form. */
  private readonly savedFields = signal<readonly string[]>(this.selectedFields());
  protected readonly unsavedChanges = injectUnsavedChanges(
    this.form,
    this.payload,
    computed(() =>
      JSON.stringify([...this.selectedFields()].sort()) === JSON.stringify([...this.savedFields()].sort())
        ? []
        : ['signup fields'],
    ),
  );
  protected readonly isNew = computed(() => !this.id());
  protected readonly loading = this._loading.visible;

  // Roster state
  protected readonly roster = signal<any[]>([]);
  /**
   * Roster rows whose Hours or Notes have been typed but not written yet. The header
   * "Save event" flushes these, and the leave guard counts them, so they can no longer
   * be lost by clicking the button that looks like it saves everything on the page.
   */
  protected readonly dirtyShiftIds = signal<ReadonlySet<string>>(new Set());
  /** A cancelled shift has given its spot back, so it is not one of the people coming. */
  protected readonly activeRosterCount = computed(() => this.roster().filter((r) => r.status !== 'cancelled').length);
  protected readonly dirtyFieldCount = computed(() => this.unsavedChanges.dirtyCount() + this.dirtyShiftIds().size);
  protected readonly saving = signal(false);
  protected readonly slugChecking = signal(false);
  protected readonly slugUnique = signal<boolean | null>(null);
  protected readonly volunteerSearch = signal('');
  /** Non-null when the volunteer search could not run, so an empty search can say so. */
  protected readonly volunteersError = signal<string | null>(null);

  /**
   * Server-searched matches, roster members excluded. This used to be a computed filtering an
   * up-front `allVolunteers` load: the form fetched up to 1000 FULL person rows (wide joined
   * grid rows) on open just to search four fields client-side, and any volunteer past the load
   * window was silently unfindable. Each (debounced) keystroke now asks the backend, whose
   * search covers the same fields the People grid searches, windowed to a dropdown's worth.
   */
  protected readonly volunteerSearchResults = signal<any[]>([]);
  private volunteerFetchTimer: ReturnType<typeof setTimeout> | null = null;
  private volunteerFetchToken = 0;

  protected slugManuallyEdited = false;

  public readonly id = input<string>();

  constructor() {
    const nameSignal = computed(() => this.payload().name);
    effect(() => {
      const name = nameSignal();
      if (this.isNew() && !this.slugManuallyEdited) {
        const suggested = this.slugify(name);
        if (untracked(this.payload).slug !== suggested) {
          this.payload.update((p) => ({
            ...p,
            slug: suggested,
          }));
        }
      }
    });

    const slugSignal = computed(() => this.payload().slug);
    effect(() => {
      const slug = slugSignal();
      if (this.slugTimeoutId) {
        clearTimeout(this.slugTimeoutId);
        this.slugTimeoutId = null;
      }

      if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
        this.slugUnique.set(null);
        this.slugChecking.set(false);
        return;
      }

      this.slugChecking.set(true);
      this.slugTimeoutId = setTimeout(() => {
        void (async () => {
          try {
            const res = await this.volunteerEventsSvc.checkSlugUnique(slug, this.isNew() ? null : (this.id() ?? null));
            if (untracked(slugSignal) === slug) {
              this.slugUnique.set(res.unique);
            }
          } catch (err) {
            console.error('Failed to check slug uniqueness', err);
          } finally {
            if (untracked(slugSignal) === slug) {
              this.slugChecking.set(false);
            }
          }
        })();
      }, 300);
    });
  }

  public ngOnInit(): void {
    const end = this._loading.begin();
    try {
      void this.loadEvent().finally(() => end());
    } catch {
      end();
    }
  }

  // Roster Management
  protected async addVolunteer(person: any) {
    try {
      await this.volunteerSvc.signupVolunteer({
        event_id: this.id()!,
        person_id: String(person.id),
        status: 'signed_up',
      });
      this.volunteerSearch.set('');
      this.volunteerSearchResults.set([]);
      this.alerts.showSuccess(`${person.first_name} added to roster`);
      await this.loadRoster();
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to add volunteer');
    }
  }

  protected copyToClipboard(url: string) {
    navigator.clipboard
      .writeText(url)
      .then(() => this.alerts.showSuccess('Link copied to clipboard'))
      .catch((err) => console.error('Failed to copy', err));
  }

  protected async deleteEvent() {
    if (!this.id()) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Delete this shift?',
      message: 'Everyone’s sign-ups for it are deleted too. You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;

    this.saving.set(true);
    try {
      await this.volunteerEventsSvc.delete(this.id()!);
      this.volunteerEventsSvc.triggerRefresh();
      this.alerts.showSuccess('Shift deleted');
      // The edits belonged to a record that is gone, so leaving must not ask about them.
      this.dirtyShiftIds.set(new Set());
      this.savedFields.set(this.selectedFields());
      this.form().reset();
      await this.router.navigate(['/events/shifts']);
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to delete event');
    } finally {
      this.saving.set(false);
    }
  }

  /** Reads the workspace's time zone, which the start and end are typed in. False when that failed. */
  private async prepareTimes(): Promise<boolean> {
    try {
      await this.times.waitForZone();
      return true;
    } catch (err) {
      this.error.set(err instanceof Error && err.message ? err.message : 'Failed to load the time zone');
      this.alerts.showError(this.error()!);
      return false;
    }
  }

  protected async loadEvent() {
    if (this.isNew()) {
      if (!(await this.prepareTimes())) return;
      const state = window.history.state;
      if (state && state.cloneData) {
        const event = state.cloneData;
        const times = this.times.show(event, await this.times.waitForZone());
        this.payload.set({
          name: event.name ? `${event.name} (Copy)` : '',
          slug: event.slug ? `${event.slug}-copy` : '',
          description: event.description ?? '',
          location_address: event.location_address ?? '',
          ...times,
          capacity: event.capacity ?? null,
          contact_email: event.contact_email ?? '',
          contact_phone: event.contact_phone ?? '',
          is_private: !!event.is_private,
          send_reminder: event.send_reminder !== false,
          send_signup_confirmation: event.send_signup_confirmation !== false,
          send_volunteer_alert: event.send_volunteer_alert !== false,
        });
      }
      return;
    }

    try {
      const event = (await this.volunteerEventsSvc.getById(this.id()!)) as any;
      const times = this.times.show(event, await this.times.waitForZone());
      this.detail.set(event);
      this.payload.set({
        name: event.name ?? '',
        slug: event.slug ?? '',
        description: event.description ?? '',
        location_address: event.location_address ?? '',
        ...times,
        capacity: event.capacity ?? null,
        contact_email: event.contact_email ?? '',
        contact_phone: event.contact_phone ?? '',
        is_private: !!event.is_private,
        send_reminder: event.send_reminder !== false,
        send_signup_confirmation: event.send_signup_confirmation !== false,
        send_volunteer_alert: event.send_volunteer_alert !== false,
      });

      if (Array.isArray((event as any).fields) && (event as any).fields.length > 0) {
        this.selectedFields.set((event as any).fields);
        this.savedFields.set((event as any).fields);
      }

      const [start, end] = [this.times.start(), this.times.end()];
      this.stored = start && end ? this.values(start, end) : null;
      await this.loadRoster();
    } catch (err) {
      this.error.set(err instanceof Error && err.message ? err.message : 'Failed to load event');
      this.alerts.showError(this.error()!);
    }
  }

  protected async loadRoster() {
    if (!this.id()) return;
    try {
      const roster = await this.volunteerSvc.getShiftsForEvent(this.id()!);
      this.showRoster(roster || []);
    } catch (err) {
      console.error('Failed to load event roster', err);
    }
  }

  /**
   * Shows a freshly read roster without losing hours and notes that are typed but not saved: saving
   * or removing one volunteer re-reads every row.
   */
  private showRoster(rows: any[]): void {
    const dirty = this.dirtyShiftIds();
    const typed = new Map(this.roster().map((r) => [String(r.id), r]));
    this.dirtyShiftIds.set(new Set(rows.map((r) => String(r.id)).filter((id) => dirty.has(id))));
    this.roster.set(
      rows.map((row) => {
        const edited = dirty.has(String(row.id)) ? typed.get(String(row.id)) : undefined;
        return edited ? { ...row, hours_worked: edited.hours_worked, notes: edited.notes } : row;
      }),
    );
  }

  private async fetchVolunteerMatches() {
    const token = ++this.volunteerFetchToken;
    const search = this.volunteerSearch().trim();
    if (!search) {
      this.volunteerSearchResults.set([]);
      return;
    }
    try {
      this.volunteersError.set(null);
      const res = await this.personsSvc.getAll({
        searchStr: search,
        volunteerStatus: [...ADDABLE_VOLUNTEER_STATUSES],
        startRow: 0,
        endRow: 25,
        columns: ['id', 'first_name', 'last_name', 'email'],
      });
      if (token !== this.volunteerFetchToken) return; // a newer keystroke superseded this one
      const rosterIds = new Set(this.roster().map((r) => String(r.person_id)));
      this.volunteerSearchResults.set((res?.rows || []).filter((v) => !rosterIds.has(String(v['id']))));
    } catch (err) {
      if (token !== this.volunteerFetchToken) return;
      console.error('Failed to search volunteers', err);
      // Only the console knew about this before, so the search box just looked empty.
      this.volunteersError.set(err instanceof Error && err.message ? err.message : 'Could not load your volunteers.');
    }
  }

  /** Retry for the search after a failure, without reloading the whole page. */
  protected reloadVolunteers(): void {
    void this.fetchVolunteerMatches();
  }

  protected onSlugInput() {
    this.slugManuallyEdited = true;
  }

  protected onVolunteerSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.volunteerSearch.set(input?.value ?? '');
    if (this.volunteerFetchTimer) clearTimeout(this.volunteerFetchTimer);
    this.volunteerFetchTimer = setTimeout(() => void this.fetchVolunteerMatches(), 200);
  }

  protected onShiftStatusChange(shift: any, event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select) return;
    void this.updateShiftStatus(shift, select.value).then((saved) => {
      // Refused, for example because the event is full: show the status the volunteer still has.
      if (!saved) select.value = shift.status;
    });
  }

  protected onShiftHoursInput(shift: any, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.updateShiftHours(shift, input?.value ?? '');
  }

  protected onShiftNotesInput(shift: any, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.updateShiftNotes(shift, input?.value ?? '');
  }

  protected async removeVolunteer(shift: any) {
    const confirmed = await this.dialogs.confirm({
      title: 'Remove volunteer',
      message: 'Remove this person from the event roster?',
      variant: 'danger',
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    try {
      await this.volunteerSvc.deleteShift(shift.id);
      this.alerts.showSuccess('Volunteer removed');
      await this.loadRoster();
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to remove volunteer');
    }
  }

  public async canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    const proceed = await this.unsavedChanges.confirmDiscardIfDirty(this.detail()?.name || 'this volunteer event', () =>
      this.save(undefined, true),
    );
    if (!proceed) return false;
    // That handle only watches the event payload. Roster hours and notes live in a separate
    // table on the same page and would otherwise disappear without a word.
    return this.confirmDiscardRosterEdits();
  }

  private async confirmDiscardRosterEdits(): Promise<boolean> {
    const count = this.dirtyShiftIds().size;
    if (count === 0) return true;
    return this.dialogs.confirm({
      title: 'Leave without saving?',
      message: `Hours or notes for ${count} volunteer${count === 1 ? '' : 's'} on the roster have not been saved. Leaving discards them.`,
      variant: 'warning',
      confirmText: 'Discard roster edits',
      cancelText: 'Keep editing',
      emphasizeCancel: true,
    });
  }

  /** The fields of the form as the server takes them. */
  private values(start: Date, end: Date) {
    const raw = this.payload();
    return {
      name: raw.name.trim(),
      slug: raw.slug.trim(),
      description: raw.description?.trim() || null,
      location_address: raw.location_address?.trim() || null,
      start_time: start,
      end_time: end,
      capacity: raw.capacity ? Number(raw.capacity) : null,
      contact_email: raw.contact_email?.trim() || null,
      contact_phone: raw.contact_phone?.trim() || null,
      is_private: !!raw.is_private,
      send_reminder: !!raw.send_reminder,
      send_signup_confirmation: !!raw.send_signup_confirmation,
      send_volunteer_alert: !!raw.send_volunteer_alert,
      fields: this.selectedFields(),
    };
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

    if (this.endBeforeStartError()) {
      this.alerts.showError('The event cannot end before it starts, please check the dates and times again.');
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    const start_time = this.times.start();
    const end_time = this.times.end();
    if (!start_time || !end_time) {
      this.alerts.showError('Enter the date and time of the start and the end.');
      return false;
    }

    // A typed 0 used to be saved as null and displayed as "Unlimited" — the opposite of
    // what the organizer asked for. Say so, and name the control that does close signups.
    if (isZeroCapacity(this.payload().capacity)) {
      this.alerts.showError(
        'A capacity of 0 is not a limit we can save. Leave it blank for unlimited, or mark the event Private to stop taking signups.',
      );
      return false;
    }

    if (this.slugUnique() === false) {
      this.alerts.showError('That address is in use. Try adding the date.');
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    this.saving.set(true);
    this.error.set(null);

    const data = this.values(start_time, end_time);

    try {
      // Hours and Notes typed into the roster table are pending edits on this page too.
      // Write them first: if one fails we stop here instead of navigating away with a
      // success toast that would leave the typing behind.
      const rosterChanged = this.dirtyShiftIds().size > 0;
      if (!this.isNew() && !(await this.saveDirtyShifts())) return false;

      if (this.isNew()) {
        const res = await this.volunteerEventsSvc.add(data as AddVolunteerEventType);
        this.volunteerEventsSvc.triggerRefresh();
        this.alerts.showSuccess('Event created.');
        this.savedFields.set(data.fields);
        this.form().reset();
        if (!stayPut) await this.router.navigate(['/events/shifts', res.id]);
      } else {
        const changes = changedValues(this.stored, data, TOGETHER);
        const eventChanged = Object.keys(changes).length > 0;
        if (eventChanged) {
          await this.volunteerEventsSvc.update(this.id()!, changes as UpdateVolunteerEventType);
          this.volunteerEventsSvc.triggerRefresh();
        }
        // With nothing to store, Save only closes the page.
        if (eventChanged || rosterChanged) this.alerts.showSuccess('Event updated.');
        // Pristine again, so the post-save navigation doesn't hit the leave guard.
        this.savedFields.set(data.fields);
        this.stored = data;
        this.form().reset();
        if (typeof done === 'function') {
          done();
        } else if (!stayPut) {
          await this.router.navigate(['/events/shifts', this.id()]);
        }
      }
      return true;
    } catch (err) {
      this.error.set(err instanceof Error && err.message ? err.message : 'Failed to save event');
      this.alerts.showError(this.error()!);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  protected async saveShiftDetails(shift: any) {
    try {
      await this.writeShift(shift, shift.status);
      this.alerts.showSuccess('Shift details saved');
      await this.loadRoster();
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to save shift details');
    }
  }

  protected slugify(text: string): string {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
  }

  protected updateShiftHours(shift: any, hours: any) {
    shift.hours_worked = normalizeHoursWorked(hours);
    this.markShiftDirty(shift);
  }

  protected updateShiftNotes(shift: any, notes: any) {
    shift.notes = notes || null;
    this.markShiftDirty(shift);
  }

  private markShiftDirty(shift: any): void {
    const id = String(shift.id);
    this.dirtyShiftIds.update((ids) => (ids.has(id) ? ids : new Set(ids).add(id)));
  }

  /**
   * Writes one roster row with this status. Its hours and notes go with it, so nothing is pending
   * afterwards, unless someone typed in the row while the write was running.
   */
  private async writeShift(
    shift: { id: string; hours_worked?: unknown; notes?: string | null },
    status: UpdateVolunteerShiftType['status'],
  ): Promise<void> {
    const id = String(shift.id);
    const written = {
      hours_worked: normalizeHoursWorked(shift.hours_worked),
      notes: shift.notes || null,
    };
    await this.volunteerSvc.updateShift(shift.id, { status, ...written });
    const row = this.roster().find((r) => String(r.id) === id);
    const typedMeanwhile =
      row !== undefined &&
      (normalizeHoursWorked(row.hours_worked) !== written.hours_worked || (row.notes || null) !== written.notes);
    if (typedMeanwhile) return;
    this.dirtyShiftIds.update((ids) => {
      if (!ids.has(id)) return ids;
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  }

  /**
   * Writes every roster row with pending Hours/Notes. Returns false if any write failed,
   * so the caller can stop rather than navigate away and report success.
   */
  private async saveDirtyShifts(): Promise<boolean> {
    const dirty = this.dirtyShiftIds();
    if (dirty.size === 0) return true;
    const rows = this.roster().filter((r) => dirty.has(String(r.id)));
    try {
      await Promise.all(rows.map((shift) => this.writeShift(shift, shift.status)));
      await this.loadRoster();
      return true;
    } catch (err) {
      this.alerts.showError(
        err instanceof Error && err.message ? err.message : 'Failed to save roster hours and notes',
      );
      return false;
    }
  }

  /** True when the change was saved. */
  protected async updateShiftStatus(shift: any, status: any): Promise<boolean> {
    try {
      await this.writeShift(shift, status);
      this.alerts.showSuccess('Shift status updated');
      await this.loadRoster();
      return true;
    } catch (err) {
      this.alerts.showError(err instanceof Error && err.message ? err.message : 'Failed to update shift');
      return false;
    }
  }
}
