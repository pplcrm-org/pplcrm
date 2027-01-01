import type { RouterOutputs } from '../../../services/api/trpc-types';
import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  OnInit,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormField, form, validateStandardSchema } from '@angular/forms/signals';
import { Router, RouterModule } from '@angular/router';
import { CdkDrag, CdkDragHandle, CdkDragPlaceholder, CdkDropList } from '@angular/cdk/drag-drop';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { FieldsSelector } from '@uxcommon/components/fields-selector/fields-selector';
import { PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';
import { AuthService } from '../../../auth/auth-service';
import { TimeZoneLabelPipe } from '../../../shared/pipes/time-zone-label.pipe';
import { framedPageEmbed } from '../../../shared/embed-code';
import { publicPageUrl } from '../../../shared/public-pages';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';

import { AddEventObj, AddEventType, UpdateEventType } from '../../../../../../../libs/common/src';
import { EventsService } from '../../../services/api/events-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { EventsFrontendService } from '../services/events-frontend-service';
import { Notice } from '@uxcommon/components/notice/notice';
import { Toggle as PcToggle } from '@uxcommon/components/toggle/toggle';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { deleteTitle } from '@frontend/shared/delete-title';
import { deleteEventQuestion } from './delete-event-question';
import { injectTypedTimes } from './typed-times';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { type ItemMove, createOrderSaver } from '@frontend/shared/components/move-buttons/item-move';
import { MoveButtons } from '@frontend/shared/components/move-buttons/move-buttons';
import { confirmDiscard, injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { centsToPrice, priceToCents } from './ticket-price';
import { EventRenderComponent, type PublicEventPreview } from './event-render';
import { formatStartAndEnd } from '../../../shared/format-in-zone';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { changedValues } from '../../../shared/changed-values';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

/** Saved together: a new start with the end that somebody else moved is a time nobody chose. */
const TOGETHER = [['start_time', 'end_time']] as const;

/** The page shows its own message for these requests. */
const QUIET = { skipErrorHandler: true };

/** True only for a real typed zero — a blank field (null or '') means "unlimited". */
function isZeroCapacity(capacity: number | null): boolean {
  if (capacity == null || String(capacity).trim() === '') return false;
  return Number(capacity) === 0;
}

/** The ticket type being typed in the table, before it is saved. */
interface TicketDraft {
  /** Null for a ticket type that does not exist yet. */
  id: string | null;
  name: string;
  description: string;
  /** As typed, in the workspace's currency and not in cents. */
  price: string;
  /** Null means unlimited. */
  capacity: number | null;
}

type TicketType = Awaited<ReturnType<EventsService['getTicketTypes']>>[number];

@Component({
  selector: 'pc-event-form',
  imports: [
    LoadingBlock,
    LoadFailed,
    NgTemplateOutlet,
    Notice,
    PcNumberPipe,
    PcToggle,
    TimeZoneLabelPipe,
    FormField,
    PcInput,
    PcTextarea,
    RouterModule,
    Icon,
    PcDetailHeader,
    FieldsSelector,
    PublicLinkPanel,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    CdkDragPlaceholder,
    MoveButtons,
    EventRenderComponent,
  ],
  templateUrl: './event-form.html',
  providers: [EventsService],
})
export class EventFormComponent implements OnInit {
  private readonly _loading = createLoadingGate();
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly eventsFrontendSvc = inject(EventsFrontendService);
  private readonly eventsSvc = inject(EventsService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly router = inject(Router);
  private readonly settings = inject(SettingsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  private slugTimeoutId: ReturnType<typeof setTimeout> | null = null;

  /** The one row of the ticket table that is being typed in, or null. */
  protected readonly ticketDraft = signal<TicketDraft | null>(null);
  /** The same row as it was before anything was typed. */
  private readonly ticketDraftStart = signal<TicketDraft | null>(null);
  protected readonly addingTicket = computed(() => this.ticketDraft()?.id === null);
  private readonly ticketDraftChanged = computed(
    () => JSON.stringify(this.ticketDraft()) !== JSON.stringify(this.ticketDraftStart()),
  );
  protected readonly currencyCode = computed(() => this.money.currency());
  protected readonly savingTicket = signal(false);
  protected readonly selectedFields = signal<string[]>(['first_name', 'last_name', 'email', 'mobile', 'notes']);
  protected readonly publicUrl = computed(() => {
    const slug = this.payload().slug;
    if (!slug || this.isNew()) return '';
    return publicPageUrl(this.auth.getUser()?.tenant_slug, `e/${slug}`);
  });
  /** The code that puts the public page on another website. */
  protected readonly embedCodes = computed(() =>
    framedPageEmbed(this.publicUrl(), this.payload().name || 'Event', 'The RSVP page', 'the event'),
  );
  protected readonly detail = signal<RouterOutputs['events']['getById'] | null>(null);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const events: PcBreadcrumb = { label: 'Events', route: '/events' };
    const id = this.id();
    if (id) {
      return [events, { label: this.detail()?.name || 'Event', route: ['/events/pages', id] }, { label: 'Edit' }];
    }
    return [events, { label: 'New event' }];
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
    is_published: false,
    send_reminder: true,
    send_registration_confirmation: true,
  });
  /** The start and end, typed and shown on the workspace's clock. */
  protected readonly times = injectTypedTimes(this.payload);
  protected readonly endBeforeStartError = this.times.endsBeforeItStarts;
  protected readonly error = signal<string | null>(null);
  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddEventObj);
  });
  /** The event as loaded or last saved, as `values()` builds it. A save sends the differences. */
  private stored: ReturnType<typeof this.values> | null = null;
  /** The collected fields as last loaded or saved; they are ticked in a picker, not in the form. */
  private readonly savedFields = signal<readonly string[]>(this.selectedFields());
  protected readonly unsavedChanges = injectUnsavedChanges(
    this.form,
    this.payload,
    computed(() => [
      ...(JSON.stringify(this.selectedFields().toSorted()) === JSON.stringify(this.savedFields().toSorted())
        ? []
        : ['collected fields']),
      ...(this.ticketDraftChanged() ? ['ticket type'] : []),
    ]),
  );
  protected readonly isNew = computed(() => !this.id());
  protected readonly loading = this._loading.visible;
  protected readonly saving = signal(false);
  protected readonly slugChecking = signal(false);
  protected readonly slugUnique = signal<boolean | null>(null);

  // Ticket types
  protected readonly ticketsGate = createLoadingGate();
  protected readonly ticketTypes = signal<TicketType[]>([]);
  private readonly saveTicketOrder = createOrderSaver(this.ticketTypes);

  protected slugManuallyEdited = false;

  /** Named in the preview. The real name replaces the default once the settings are read. */
  protected readonly orgName = signal('Your organization');

  /** The public page as visitors will see it, with the edits that are not saved yet. */
  protected readonly preview = computed<PublicEventPreview>(() => {
    const raw = this.payload();
    const [start, end, zone] = [this.times.start(), this.times.end(), this.times.zone()];
    return {
      name: raw.name.trim() || 'Untitled event',
      description: raw.description.trim(),
      when: start && end && zone ? formatStartAndEnd(start, end, zone) : '',
      location: raw.location_address.trim(),
      capacity: raw.capacity ? Number(raw.capacity) : null,
      remaining: this.isNew() && raw.capacity ? Number(raw.capacity) : null,
      contactEmail: raw.contact_email.trim(),
      contactPhone: raw.contact_phone.trim(),
      isPast: end !== null && end < new Date(),
      isPrivate: false,
      tickets: this.previewTickets(),
      fields: this.selectedFields(),
    };
  });

  /** The stored ticket types, with the row being typed in its place. */
  private readonly previewTickets = computed<PublicEventPreview['tickets']>(() => {
    const rows = this.ticketTypes().map((ticket) => ({
      id: String(ticket.id),
      name: ticket.name ?? '',
      description: ticket.description ?? '',
      price: this.formatPrice(Number(ticket.price_cents ?? 0)),
    }));
    const draft = this.ticketDraft();
    if (!draft?.name.trim()) return rows;
    const cents = priceToCents(draft.price);
    const typed = {
      id: draft.id ?? '',
      name: draft.name.trim(),
      description: draft.description.trim(),
      price: cents === null ? '' : this.formatPrice(cents),
    };
    return draft.id === null ? [...rows, typed] : rows.map((row) => (row.id === draft.id ? typed : row));
  });

  protected setTicketText(field: 'name' | 'description' | 'price', event: Event): void {
    const value = (event.target as HTMLInputElement | null)?.value ?? '';
    this.changeTicket({ [field]: value });
  }

  protected setTicketCapacity(event: Event): void {
    const value = (event.target as HTMLInputElement | null)?.value ?? '';
    this.changeTicket({ capacity: value ? +value : null });
  }

  /** Shows the typed price with its cents when the field is left, so 25 is seen to be 25.00. */
  protected completeTicketPrice(): void {
    const typed = this.ticketDraft()?.price.trim();
    const cents = typed ? priceToCents(typed) : null;
    if (cents !== null) this.changeTicket({ price: cents === 0 ? '0.00' : centsToPrice(cents) });
  }

  private changeTicket(change: Partial<TicketDraft>): void {
    this.ticketDraft.update((draft) => draft && { ...draft, ...change });
  }

  public readonly id = input<string>();

  constructor() {
    const nameSignal = computed(() => this.payload().name);
    effect(() => {
      const name = nameSignal();
      if (this.isNew() && !this.slugManuallyEdited) {
        const suggested = this.slugify(name);
        if (untracked(this.payload).slug !== suggested) {
          this.payload.update((p) => ({ ...p, slug: suggested }));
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
            const res = await this.eventsFrontendSvc.checkSlugUnique(slug, this.isNew() ? null : (this.id() ?? null));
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
    void this.loadEvent().finally(() => end());
    void this.loadOrgName();
  }

  private async loadOrgName(): Promise<void> {
    try {
      await this.settings.load();
      const name = this.settings.getValue<string>('organization.name', '');
      if (name) this.orgName.set(name);
    } catch {
      // The preview keeps its default name.
    }
  }

  protected closeTicketRow(): void {
    this.ticketDraft.set(null);
    this.ticketDraftStart.set(null);
  }

  protected async deleteEvent() {
    const id = this.id();
    if (!id) return;
    const registrations = await this.countRegistrations(id);
    if (!(await this.dialogs.confirm(deleteEventQuestion(this.detail()?.name, registrations)))) return;

    this.saving.set(true);
    try {
      await this.eventsFrontendSvc.delete(id);
      this.eventsFrontendSvc.triggerRefresh();
      this.alerts.showSuccess('Event deleted');
      // The edits belonged to a record that is gone, so leaving must not ask to save them.
      this.savedFields.set(this.selectedFields());
      this.closeTicketRow();
      this.form().reset();
      await this.router.navigate(['/events']);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete the event. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  /** Null when the number cannot be read: the question then says only that registrations are deleted. */
  private async countRegistrations(id: string): Promise<number | null> {
    this.saving.set(true);
    try {
      return (await this.eventsSvc.getRegistrations(id, QUIET)).length;
    } catch {
      return null;
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Reorders the ticket types, by drag or by the Move up and Move down buttons. The list changes at once and
   * the order is saved as each ticket's sort_order; a failure puts the last saved order back. This is the
   * order attendees see on the public event page.
   */
  protected async onTicketDrop(move: ItemMove): Promise<void> {
    const eventId = this.id();
    if (!eventId) return;
    try {
      await this.saveTicketOrder(move, (tickets) =>
        this.eventsSvc.reorderTicketTypes(
          eventId,
          tickets.map((ticket) => String(ticket.id)),
        ),
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change the order of the ticket types. Try again.'));
    }
  }

  protected async deleteTicketType(id: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('ticket type', this.ticketTypes().find((ticket) => String(ticket.id) === id)?.name),
      message: 'People who registered with it stay registered, without a ticket type. You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await this.eventsSvc.deleteTicketType(id);
      this.ticketTypes.update((tickets) => tickets.filter((ticket) => String(ticket.id) !== id));
      this.alerts.showSuccess('Ticket type deleted');
      await this.loadTicketTypes();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete the ticket type. Try again.'));
    }
  }

  protected formatPrice(cents: number): string {
    return cents ? this.money.format(cents) : 'Free';
  }

  /** Reads the workspace's time zone, which the start and end are typed in. False when that failed. */
  private async prepareTimes(): Promise<boolean> {
    try {
      await this.times.waitForZone();
      return true;
    } catch (err) {
      this.error.set(getUserErrorMessage(err, 'We couldn’t load the time zone. Refresh the page to try again.'));
      this.alerts.showError(this.error()!);
      return false;
    }
  }

  protected retryLoad(): void {
    this.error.set(null);
    this.ngOnInit();
  }

  protected async loadEvent() {
    if (this.isNew()) {
      await this.prepareTimes();
      return;
    }

    try {
      const event = await this.eventsFrontendSvc.getById(this.id()!);
      if (!event) throw new Error('We couldn’t find this event. It may have been deleted.');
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
        is_published: !!event.is_published,
        send_reminder: event.send_reminder !== false,
        send_registration_confirmation: event.send_registration_confirmation !== false,
      });
      if (Array.isArray(event.fields) && event.fields.length > 0) {
        this.selectedFields.set(event.fields);
        this.savedFields.set(event.fields);
      }
      const [start, end] = [this.times.start(), this.times.end()];
      this.stored = start && end ? this.values(start, end) : null;
      await this.loadTicketTypes();
    } catch (err) {
      this.error.set(getUserErrorMessage(err, 'We couldn’t load the event.'));
      this.alerts.showError(this.error()!);
    }
  }

  /** Never rejects: it also runs after a save, which must not be reported as failed. */
  protected async loadTicketTypes(): Promise<void> {
    const id = this.id();
    if (!id) return;
    using _ = this.ticketsGate.begin();
    try {
      const types = await this.eventsSvc.getTicketTypes(id, QUIET);
      this.ticketTypes.set(types || []);
    } catch (err) {
      console.error('Failed to load ticket types', err);
      this.ticketsGate.fail(loadFailureReason(err));
      if (this.ticketTypes().length) {
        this.alerts.showError('We couldn’t refresh the ticket types. Refresh the page to see the latest.');
      }
    }
  }

  protected onSlugInput() {
    this.slugManuallyEdited = true;
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.detail()?.name || 'this event', () =>
      this.save(undefined, true),
    );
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
      remaining: this.isNew() && raw.capacity ? Number(raw.capacity) : null,
      contact_email: raw.contact_email?.trim() || null,
      contact_phone: raw.contact_phone?.trim() || null,
      is_published: !!raw.is_published,
      send_reminder: !!raw.send_reminder,
      send_registration_confirmation: !!raw.send_registration_confirmation,
      fields: this.selectedFields(),
    };
  }

  protected async save(done?: (() => void) | Event, stayPut = false): Promise<boolean> {
    if (done instanceof Event) done.preventDefault();
    if (this.saving()) return false;
    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    if (this.endBeforeStartError()) {
      this.alerts.showError('The event can’t end before it starts. Check the dates and times.');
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
        'A capacity of 0 is not a limit we can save. Leave it blank for unlimited, or unpublish the event to stop taking registrations.',
      );
      return false;
    }

    if (this.slugUnique() === false) {
      this.alerts.showError('That page address is already in use. Try adding the date.');
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    this.saving.set(true);
    this.error.set(null);

    const data = this.values(start_time, end_time);

    try {
      // A ticket type still being typed is part of what the user is saving here.
      if (this.ticketDraftChanged() && !(await this.saveTicket())) return false;

      if (this.isNew()) {
        const res = await this.eventsFrontendSvc.add(data as AddEventType);
        this.eventsFrontendSvc.triggerRefresh();
        this.alerts.showSuccess('Event created.');
        this.savedFields.set(data.fields);
        this.form().reset();
        if (!stayPut) await this.router.navigate(['/events/pages', res.id]);
      } else {
        const changes = changedValues(this.stored, data, TOGETHER);
        // With nothing to store, Save only closes the page.
        if (Object.keys(changes).length > 0) {
          await this.eventsFrontendSvc.update(this.id()!, changes as UpdateEventType);
          this.eventsFrontendSvc.triggerRefresh();
          this.alerts.showSuccess('Event updated.');
        }
        // Pristine again, so the post-save navigation doesn't hit the leave guard.
        this.savedFields.set(data.fields);
        this.stored = data;
        this.form().reset();
        if (typeof done === 'function') {
          done();
        } else if (!stayPut) {
          await this.router.navigate(['/events/pages', this.id()]);
        }
      }
      return true;
    } catch (err) {
      this.error.set(getUserErrorMessage(err, 'We couldn’t save the event. Try again.'));
      this.alerts.showError(this.error()!);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  /** Stores the row being typed. False when it could not be stored; the row then stays as typed. */
  protected async saveTicket(): Promise<boolean> {
    const draft = this.ticketDraft();
    if (!draft || this.savingTicket()) return false;
    const price_cents = priceToCents(draft.price);
    if (!draft.name.trim()) {
      this.alerts.showError('Enter a name for the ticket type.');
      return false;
    }
    if (price_cents === null) {
      this.alerts.showError(
        'Enter the ticket price as a number, like 25 or 25.50, or leave it blank for a free ticket.',
      );
      return false;
    }
    if (draft.capacity !== null && (!Number.isInteger(draft.capacity) || draft.capacity < 1)) {
      this.alerts.showError(
        'Enter a whole number of 1 or more as the ticket capacity, or leave it blank for unlimited.',
      );
      return false;
    }
    const row = {
      name: draft.name.trim(),
      description: draft.description.trim() || null,
      price_cents,
      capacity: draft.capacity,
    };
    this.savingTicket.set(true);
    try {
      if (draft.id === null) await this.eventsSvc.addTicketType({ event_id: this.id()!, ...row });
      else await this.eventsSvc.updateTicketType(draft.id, row);
      this.closeTicketRow();
      this.alerts.showSuccess(draft.id === null ? 'Ticket type added' : 'Ticket type updated');
      await this.loadTicketTypes();
      return true;
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save the ticket type. Try again.'));
      return false;
    } finally {
      this.savingTicket.set(false);
    }
  }

  protected slugify(text: string): string {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
  }

  protected startAddTicket(): Promise<void> {
    return this.openTicketRow({ id: null, name: '', description: '', price: '', capacity: null });
  }

  protected editTicket(ticket: TicketType): Promise<void> {
    return this.openTicketRow({
      id: String(ticket.id),
      name: ticket.name ?? '',
      description: ticket.description ?? '',
      price: centsToPrice(Number(ticket.price_cents ?? 0)),
      capacity: ticket.capacity ?? null,
    });
  }

  /** One row is typed in at a time, so another one that holds changes is asked about first. */
  private async openTicketRow(draft: TicketDraft): Promise<void> {
    if (this.savingTicket()) return;
    if (
      this.ticketDraftChanged() &&
      !(await confirmDiscard(this.dialogs, 'The ticket type you are typing is not saved yet.'))
    ) {
      return;
    }
    this.ticketDraft.set(draft);
    this.ticketDraftStart.set(draft);
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('#ticket-name')?.focus(), {
      injector: this.injector,
    });
  }
}
