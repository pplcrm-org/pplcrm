import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { PREVIEW_LINK_PARAM } from '@common';
import { Icon } from '@icons/icon';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { getServerErrorCode, loadFailureReason } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { Tabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { AuthService } from '../../../auth/auth-service';
import { downloadCsv } from '../../../shared/csv-download';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { framedPageEmbed } from '../../../shared/embed-code';
import { publicPageUrl } from '../../../shared/public-pages';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { EventsFrontendService } from '../services/events-frontend-service';
import { EventsService } from '../../../services/api/events-service';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import { PersonPicker, type PickedPerson } from '../../../shared/components/person-picker/person-picker';
import { NewPersonInline, type AddedPerson } from '../../persons/ui/new-person-inline';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { Notice } from '@uxcommon/components/notice/notice';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { StatusBadge, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';

import { deleteEventQuestion } from './delete-event-question';
import { EventCheckinLinkPanel } from './event-checkin-link';

type EventDetail = NonNullable<RouterOutputs['events']['getById']>;
type TicketType = RouterOutputs['events']['getTicketTypesForEvent'][number];
type Registration = RouterOutputs['events']['getRegistrationsForEvent'][number];
type RegistrationStatus = Registration['status'];
/** What changing a guest's status needs. Somebody added at the door is not in the guest list yet. */
type Guest = Pick<Registration, 'id' | 'status'> &
  Partial<Pick<Registration, 'first_name' | 'last_name' | 'checked_in_at'>>;

const REGISTRATION_STATUSES: readonly string[] = [
  'registered',
  'attended',
  'no_show',
  'cancelled',
] satisfies RegistrationStatus[];

function isRegistrationStatus(value: string): value is RegistrationStatus {
  return REGISTRATION_STATUSES.includes(value);
}

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };
const LOAD_FAILED_TEXT = 'We couldn’t load this event.';

const STATUS_LABELS: Readonly<Record<string, string>> = {
  registered: 'Registered',
  attended: 'Attended',
  no_show: 'No show',
  cancelled: 'Cancelled',
};

/** From this long before the start, adding somebody usually means that they stand at the door. */
const DOORS_OPEN_MS = 3 * 60 * 60 * 1000;

/** First and last name, without the part that is not on file; '' when neither is. */
function personName(person: { first_name?: string | null; last_name?: string | null }): string {
  return `${person.first_name ?? ''} ${person.last_name ?? ''}`.trim();
}

@Component({
  selector: 'pc-event-view',
  imports: [
    EventCheckinLinkPanel,
    Notice,
    PcNumberPipe,
    PersonPicker,
    PublicLinkPanel,
    DetailItem,
    Section,
    RecordColumns,
    CanWriteDirective,
    NewPersonInline,
    StatusBadge,
    EmptyState,
    PcDateTimePipe,
    PcDatePipe,
    RouterModule,
    Icon,
    RecordActivities,
    DetailLayout,
    Tabs,
    TabPanel,
    StatCard,
  ],
  templateUrl: './event-view.html',
  providers: [EventsService],
})
export class EventViewComponent {
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  readonly id = input.required<string>();

  protected readonly recordNav = injectRecordNavigation('event', this.id);

  private readonly alertSvc = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly eventsFrontendSvc = inject(EventsFrontendService);
  private readonly eventsSvc = inject(EventsService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly dates = inject(DateFormatService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  /** The guest list is read by the page load and again after every change; only the newest read is shown. */
  private readonly registrationsGuard = createRequestGuard(inject(DestroyRef));

  protected readonly event = signal<EventDetail | null>(null);

  /** The event on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.event();
    return record?.id == null ? null : String(record.id);
  });

  protected readonly ticketTypes = signal<TicketType[]>([]);
  protected readonly registrations = signal<Registration[]>([]);
  protected readonly loadFailedText = signal(LOAD_FAILED_TEXT);
  protected readonly statuses = Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }));
  /** Registrations with a request on its way. Their row takes no other change until it is answered. */
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Events', route: '/events' },
    { label: this.event()?.name || 'Event' },
  ]);

  // Adding a registration
  protected readonly selectedPerson = signal<PickedPerson | null>(null);
  protected readonly selectedTicketTypeId = signal<string | null>(null);
  protected readonly addingRegistration = signal(false);
  /** The text whose search has finished; '' while somebody is typing, so nobody is offered as new too early. */
  protected readonly typedPerson = signal('');
  protected readonly canAddPerson = computed(
    () => this.typedPerson() !== '' && !this.selectedPerson() && !this.addingPerson(),
  );
  private readonly picker = viewChild(PersonPicker);
  /** True while the form for somebody who is not in the workspace yet is open. */
  protected readonly addingPerson = signal(false);
  protected readonly publishing = signal(false);
  /** A private preview link is being made, copied or turned off. */
  protected readonly sharing = signal(false);

  // Finding one guest in the list, by part of the name, email address or mobile number
  protected readonly attendeeFilter = signal('');
  protected readonly shownRegistrations = computed(() => {
    const text = this.attendeeFilter().trim().toLowerCase();
    if (!text) return this.registrations();
    return this.registrations().filter((reg) =>
      [personName(reg), reg.email, reg.mobile].some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(text),
      ),
    );
  });

  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['attendees', 'activity']);

  protected readonly eventTabs = computed<PcTabOption[]>(() => [
    {
      id: 'attendees',
      label: 'Attendees',
      badge: this.registrations().filter((r) => r.status !== 'cancelled').length,
    },
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly eventPassed = computed(() => {
    const end = this.event()?.end_time;
    if (!end) return false;
    return new Date(end) < new Date();
  });

  /** True from a few hours before the start: then the page also offers to check in who is being added. */
  protected readonly doorsOpen = computed(() => {
    const start = this.event()?.start_time;
    return start ? Date.now() >= new Date(start).getTime() - DOORS_OPEN_MS : false;
  });

  protected readonly activeCount = computed(() => this.registrations().filter((r) => r.status !== 'cancelled').length);

  protected readonly attendedCount = computed(() => this.registrations().filter((r) => r.status === 'attended').length);

  protected readonly publicUrl = computed(() => {
    const slug = this.event()?.slug;
    if (!slug) return '';
    return publicPageUrl(this.auth.getUser()?.tenant_slug, `e/${slug}`);
  });
  /** The code that puts the public page on another website. */
  protected readonly embedCodes = computed(() =>
    framedPageEmbed(this.publicUrl(), this.event()?.name || 'Event', 'The RSVP page', 'the event'),
  );

  protected readonly remainingCapacity = computed(() => {
    const ev = this.event();
    if (!ev || ev.capacity === null || ev.capacity === undefined) return 'Unlimited';
    return Math.max(0, ev.capacity - this.activeCount());
  });

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });
  }

  protected async loadAllData(id: string): Promise<void> {
    const isCurrent = this._requestGuard.begin();
    const isNewestList = this.registrationsGuard.begin();
    using _ = this._loading.begin();
    try {
      const [eventData, ticketData, regData] = await Promise.all([
        this.eventsFrontendSvc.getById(id, QUIET),
        this.eventsSvc.getTicketTypes(id, QUIET),
        this.eventsSvc.getRegistrations(id, QUIET),
      ]);
      if (!isCurrent()) return;
      const isOtherEvent = this.recordId() !== id;
      // A person or ticket type chosen for the previous event must not be registered for this one.
      if (isOtherEvent) {
        this.clearRegistrationForm();
        this.attendeeFilter.set('');
      }
      this.event.set(eventData ?? null);
      this.ticketTypes.set(ticketData || []);
      // A newer read of the previous event's guests does not make this event's guests old.
      if (isOtherEvent || isNewestList()) this.registrations.set(regData || []);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.event.set(null);
      if (getServerErrorCode(err) !== 'NOT_FOUND') this._loading.fail(loadFailureReason(err));
      this.loadFailedText.set(getUserErrorMessage(err, LOAD_FAILED_TEXT));
      if (this.event()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load the event. Refresh the page to try again.'));
      }
    }
  }

  /** Puts the RSVP page online from the notice that says it is not. */
  protected async publish(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    this.publishing.set(true);
    try {
      await this.eventsFrontendSvc.update(id, { is_published: true });
      this.eventsFrontendSvc.triggerRefresh();
      if (this.recordId() === id) this.event.update((event) => event && { ...event, is_published: true });
      this.alertSvc.showSuccess('Published. People can register on the RSVP page now.');
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t publish the event. Try again.'));
    } finally {
      this.publishing.set(false);
    }
  }

  /** Copies the private preview link of the unpublished event, making it first if there is none. */
  protected async copyPreviewLink(): Promise<void> {
    const id = this.recordId();
    if (!id || this.sharing()) return;
    this.sharing.set(true);
    try {
      let token = this.event()?.preview_token ?? null;
      if (!token) {
        token = (await this.eventsFrontendSvc.sharePreview(id)).preview_token;
        if (this.recordId() === id) this.event.update((event) => event && { ...event, preview_token: token });
      }
      await navigator.clipboard.writeText(`${this.publicUrl()}?${PREVIEW_LINK_PARAM}=${encodeURIComponent(token)}`);
      this.alertSvc.showSuccess(
        'Link copied. Anyone with the link can see this event. It takes no registrations until you publish.',
      );
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t copy the link. Try again.'));
    } finally {
      this.sharing.set(false);
    }
  }

  protected async stopPreviewLink(): Promise<void> {
    const id = this.recordId();
    if (!id || this.sharing()) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Turn the private link off?',
      message: 'The link stops working for everyone you sent it to. You can make a new one at any time.',
      confirmText: 'Turn it off',
      variant: 'danger',
    });
    if (!confirmed) return;
    this.sharing.set(true);
    try {
      await this.eventsFrontendSvc.stopPreview(id);
      if (this.recordId() === id) this.event.update((event) => event && { ...event, preview_token: null });
      this.alertSvc.showSuccess('The private link is turned off.');
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t turn the link off. Try again.'));
    } finally {
      this.sharing.set(false);
    }
  }

  protected editEvent() {
    this.recordNav.openEdit(this.recordId());
  }

  protected async deleteEvent() {
    // Read before the question: the page can move to another event while it is open.
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm(deleteEventQuestion(this.event()?.name, this.registrations().length));
    if (!confirmed) return;

    using _ = this._loading.begin();
    try {
      await this.eventsFrontendSvc.delete(id);
      this.eventsFrontendSvc.triggerRefresh();
      this.alertSvc.showSuccess('Event deleted');
      await this.router.navigate(['/events']);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t delete the event. Try again.'));
    }
  }

  protected onAttendeeFilter(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.attendeeFilter.set(input?.value ?? '');
  }

  /** The guest who is not on the list may be a person in the workspace. */
  protected lookUpInPeople(): void {
    const typed = this.attendeeFilter().trim();
    this.attendeeFilter.set('');
    this.addingPerson.set(false);
    this.picker()?.searchFor(typed);
  }

  protected onTicketTypeChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    this.selectedTicketTypeId.set(select?.value ? select.value : null);
  }

  protected onStatusChange(reg: Guest, event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select) return;
    if (!isRegistrationStatus(select.value)) return;
    void this.updateStatus(reg, select.value).then((saved) => {
      // Refused, for example because the event is full: show the status the person still has.
      if (!saved) select.value = reg.status;
    });
  }

  /** Registers the person who was just stored, and checks them in when they are at the door. */
  protected async registerNewPerson(person: AddedPerson): Promise<void> {
    this.addingPerson.set(false);
    // Chosen from here on, so that trying again after a refusal does not store them a second time.
    this.selectedPerson.set({ id: String(person.id), name: personName(person) || person.email || 'No name' });
    await this.addRegistration({ checkIn: this.doorsOpen() });
  }

  protected async addRegistration(options: { checkIn?: boolean } = {}): Promise<void> {
    const eventId = this.recordId();
    if (!eventId) return;
    const person = this.selectedPerson();
    if (!person) {
      this.alertSvc.showError('Choose a person to register.');
      return;
    }
    this.addingRegistration.set(true);
    try {
      const added = await this.eventsSvc.addRegistration({
        event_id: eventId,
        person_id: person.id,
        ticket_type_id: this.selectedTicketTypeId() || null,
      });
      if (options.checkIn) {
        // Registered already, whatever happens next, so a failure here is about the check-in only.
        await this.saveCheckIn({ id: added.id, first_name: person.name, status: 'registered' });
      } else {
        this.alertSvc.showSuccess('Registration added');
      }
      // Another event may be on screen by now; leave its form and its list alone.
      if (this.recordId() !== eventId) return;
      this.clearRegistrationForm();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the registration. Try again.'));
      return;
    } finally {
      this.addingRegistration.set(false);
    }
    await this.refreshRegistrations();
  }

  private clearRegistrationForm(): void {
    this.picker()?.clearSearch();
    this.typedPerson.set('');
    this.addingPerson.set(false);
    this.selectedPerson.set(null);
    this.selectedTicketTypeId.set(null);
  }

  /**
   * Reads the list again after a change that was saved. Never rejects: when the list cannot be read, the
   * message is about the list, and never says or suggests that the change was not saved.
   */
  private async refreshRegistrations(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    const isNewestList = this.registrationsGuard.begin();
    // Another event may be on screen by the time of the answer; it keeps its own list.
    const isWanted = (): boolean => isNewestList() && this.recordId() === id;
    try {
      const regs = await this.eventsSvc.getRegistrations(id, QUIET);
      if (isWanted()) this.registrations.set(regs || []);
    } catch {
      if (isWanted()) {
        this.alertSvc.showError(
          'Saved, but we couldn’t refresh the attendee list. Refresh the page to see the latest.',
        );
      }
    }
  }

  protected isBusy(reg: { id: unknown }): boolean {
    return this.busyIds().has(String(reg.id));
  }

  /** Runs one request for a registration, with its row disabled. False when another one is still running. */
  private async whileBusy(reg: { id: unknown }, save: () => Promise<boolean>): Promise<boolean> {
    const id = String(reg.id);
    if (this.busyIds().has(id)) return false;
    this.busyIds.update((ids) => new Set([...ids, id]));
    try {
      return await save();
    } finally {
      this.busyIds.update((ids) => new Set([...ids].filter((busy) => busy !== id)));
    }
  }

  /** Shows a saved change at once, so that it stays on screen also when the list cannot be read again. */
  private showSaved(reg: { id: unknown }, change: { status: RegistrationStatus; checked_in_at: Date | null }): void {
    this.registrations.update((list) =>
      list.map((row) => (String(row.id) === String(reg.id) ? { ...row, ...change } : row)),
    );
  }

  /** True when the person was checked in. */
  protected async checkIn(reg: Guest): Promise<boolean> {
    const saved = await this.whileBusy(reg, () => this.saveCheckIn(reg));
    if (saved) await this.refreshRegistrations();
    return saved;
  }

  private async saveCheckIn(reg: Guest): Promise<boolean> {
    try {
      try {
        await this.eventsSvc.checkIn(String(reg.id));
      } catch (err) {
        // Only someone who had cancelled can be refused for lack of a seat. They are at the door, so ask.
        if (getServerErrorCode(err) !== 'CONFLICT') throw err;
        if (!(await this.confirmOverCapacity(reg, err))) return false;
        await this.eventsSvc.checkInOverCapacity(String(reg.id));
      }
      this.showSaved(reg, { status: 'attended', checked_in_at: new Date() });
      this.alertSvc.showSuccess(`${reg.first_name || personName(reg) || 'Guest'} checked in`, {
        label: 'Undo',
        run: () => void this.updateStatus({ ...reg, status: 'attended' }, reg.status),
      });
      return true;
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t check this person in. Try again.'));
      return false;
    }
  }

  private confirmOverCapacity(reg: Guest, err: unknown): Promise<boolean> {
    const name = personName(reg) || 'this person';
    const reason = getUserErrorMessage(err, 'This event is at full capacity.');
    return this.dialogs.confirm({
      title: 'Check in anyway?',
      message: `${reason} Checking in ${name} goes over the limit. The limit itself does not change.`,
      variant: 'warning',
      confirmText: 'Check in anyway',
    });
  }

  /** True when the change was saved. */
  protected async updateStatus(reg: Guest, status: RegistrationStatus): Promise<boolean> {
    if (reg.status === 'cancelled' && status === 'attended') return this.checkIn(reg);
    const saved = await this.whileBusy(reg, async () => {
      try {
        await this.eventsSvc.updateRegistration(String(reg.id), { status });
        this.showSaved(reg, { status, checked_in_at: status === 'attended' ? (reg.checked_in_at ?? null) : null });
        return true;
      } catch (err) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t update the status. Try again.'));
        return false;
      }
    });
    if (saved) await this.refreshRegistrations();
    return saved;
  }

  protected async deleteRegistration(reg: Guest): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: 'Remove registration',
      message: `Remove ${personName(reg) || 'this person'} from this event?`,
      variant: 'danger',
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    const removed = await this.whileBusy(reg, async () => {
      try {
        await this.eventsSvc.deleteRegistration(String(reg.id));
        this.registrations.update((list) => list.filter((row) => String(row.id) !== String(reg.id)));
        this.alertSvc.showSuccess('Registration removed');
        return true;
      } catch (err) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t remove the registration. Try again.'));
        return false;
      }
    });
    if (removed) await this.refreshRegistrations();
  }

  protected formatPrice(cents: number | null | undefined): string {
    return cents ? this.money.format(cents) : 'Free';
  }

  protected exportCsv() {
    const regs = this.registrations().filter((r) => r.status !== 'cancelled');
    const headers = ['First Name', 'Last Name', 'Email', 'Mobile', 'Ticket Type', 'Price', 'Status', 'Checked In At'];
    const rows = regs.map((r) => [
      r.first_name ?? '',
      r.last_name ?? '',
      r.email ?? '',
      r.mobile ?? '',
      r.ticket_type_name ?? '',
      this.formatPrice(r.ticket_price_cents),
      STATUS_LABELS[r.status] ?? r.status ?? '',
      this.dates.formatDateTimeForRecord(r.checked_in_at),
    ]);

    downloadCsv(`${this.event()?.slug || 'event'}-attendees.csv`, [headers, ...rows]);
  }

  protected getStatusType(status: string | null | undefined): PcStatusType {
    switch (String(status || '').toLowerCase()) {
      case 'attended':
        return 'success';
      case 'registered':
        return 'warning';
      case 'no_show':
        return 'error';
      case 'cancelled':
        return 'neutral';
      default:
        return 'ghost';
    }
  }

  protected ticketTypeLabel(id: string | null): string {
    if (!id) return '';
    const t = this.ticketTypes().find((tt) => tt.id === id);
    return t ? t.name : '';
  }
}
