import type { RouterOutputs } from '../../../services/api/trpc-types';
import { ElementRef, Component, computed, effect, inject, input, signal, untracked, OnInit } from '@angular/core';
import { FormField, form, validateStandardSchema } from '@angular/forms/signals';
import { Router, RouterModule } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Notice } from '@uxcommon/components/notice/notice';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { Toggle as PcToggle } from '@uxcommon/components/toggle/toggle';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { FieldsSelector } from '@uxcommon/components/fields-selector/fields-selector';
import { PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';

import {
  AddVolunteerEventObj,
  AddVolunteerEventType,
  UpdateVolunteerEventType,
} from '../../../../../../../libs/common/src';
import { AuthService } from '../../../auth/auth-service';
import { TimeZoneLabelPipe } from '../../../shared/pipes/time-zone-label.pipe';
import { framedPageEmbed } from '../../../shared/embed-code';
import { publicPageUrl } from '../../../shared/public-pages';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { injectTypedTimes } from '../../events/ui/typed-times';
import { EventRenderComponent, type PublicEventPreview } from '../../events/ui/event-render';
import { formatStartAndEnd } from '../../../shared/format-in-zone';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { ShiftsService } from '../services/shifts-service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { changedValues } from '../../../shared/changed-values';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { deleteTitle } from '../../../shared/delete-title';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

/** Saved together: a new start with the end that somebody else moved is a time nobody chose. */
const TOGETHER = [['start_time', 'end_time']] as const;

/** True only for a real typed zero — a blank field (null or '') means "unlimited". */
function isZeroCapacity(capacity: number | null): boolean {
  if (capacity == null || String(capacity).trim() === '') return false;
  return Number(capacity) === 0;
}

@Component({
  selector: 'pc-shift-form',
  imports: [
    LoadFailed,
    LoadingBlock,
    Notice,
    TimeZoneLabelPipe,
    FormField,
    PcInput,
    PcTextarea,
    PcToggle,
    RouterModule,
    PcDetailHeader,
    FieldsSelector,
    PublicLinkPanel,
    EventRenderComponent,
  ],
  templateUrl: './shift-form.html',
})
export class ShiftFormComponent implements OnInit {
  private readonly _loading = createLoadingGate();
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly router = inject(Router);
  private readonly settings = inject(SettingsService);
  private readonly volunteerEventsSvc = inject(ShiftsService);

  private slugTimeoutId: ReturnType<typeof setTimeout> | null = null;

  protected readonly selectedFields = signal<string[]>(['first_name', 'last_name', 'email', 'mobile', 'notes']);
  protected readonly publicUrl = computed(() => {
    const slug = this.payload().slug;
    if (!slug || this.isNew()) return '';
    return publicPageUrl(this.auth.getUser()?.tenant_slug, `v/${slug}`);
  });
  /** The code that puts the public page on another website. */
  protected readonly embedCodes = computed(() =>
    framedPageEmbed(this.publicUrl(), this.payload().name || 'Volunteer shift', 'The sign-up page', 'the shift'),
  );

  protected readonly detail = signal<RouterOutputs['volunteer']['getById'] | null>(null);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const shifts: PcBreadcrumb = { label: 'Shifts', route: '/shifts' };
    const id = this.id();
    if (id) {
      return [shifts, { label: this.detail()?.name || 'Shift', route: ['/shifts', id] }, { label: 'Edit' }];
    }
    return [shifts, { label: 'New shift' }];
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
      JSON.stringify(this.selectedFields().toSorted()) === JSON.stringify(this.savedFields().toSorted())
        ? []
        : ['signup fields'],
    ),
  );
  protected readonly isNew = computed(() => !this.id());
  protected readonly loading = this._loading.visible;

  protected readonly dirtyFieldCount = this.unsavedChanges.dirtyCount;
  protected readonly saving = signal(false);
  protected readonly slugChecking = signal(false);
  protected readonly slugUnique = signal<boolean | null>(null);
  protected slugManuallyEdited = false;

  /** Named in the preview. The real name replaces the default once the settings are read. */
  protected readonly orgName = signal('Your organization');

  /** The public page as visitors will see it, with the edits that are not saved yet. */
  protected readonly preview = computed<PublicEventPreview>(() => {
    const raw = this.payload();
    const [start, end, zone] = [this.times.start(), this.times.end(), this.times.zone()];
    return {
      name: raw.name.trim() || 'Untitled shift',
      description: raw.description.trim(),
      when: start && end && zone ? formatStartAndEnd(start, end, zone) : '',
      location: raw.location_address.trim(),
      capacity: raw.capacity ? Number(raw.capacity) : null,
      remaining: this.isNew() && raw.capacity ? Number(raw.capacity) : null,
      contactEmail: raw.contact_email.trim(),
      contactPhone: raw.contact_phone.trim(),
      isPast: this.eventPassed(),
      isPrivate: raw.is_private,
      tickets: [],
      fields: this.selectedFields(),
    };
  });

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
    void this.loadOrgName();
    const end = this._loading.begin();
    try {
      void this.loadEvent().finally(() => end());
    } catch {
      end();
    }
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

  protected async deleteEvent() {
    // Taken before the question: the address can change while it is open.
    const id = this.id();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('shift', this.detail()?.name),
      message: 'Everyone’s sign-ups for it are deleted too. You can’t undo this.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;

    this.saving.set(true);
    try {
      await this.volunteerEventsSvc.delete(id);
      this.volunteerEventsSvc.triggerRefresh();
      this.alerts.showSuccess('Shift deleted');
      // The edits belonged to a record that is gone, so leaving must not ask about them.
      this.savedFields.set(this.selectedFields());
      this.form().reset();
      await this.router.navigate(['/shifts']);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete the shift. Try again.'));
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
      this.error.set(getUserErrorMessage(err, 'We couldn’t load the time zone. Refresh the page to try again.'));
      this.alerts.showError(this.error()!);
      return false;
    }
  }

  protected retryLoad(): void {
    this.error.set(null);
    void this.loadEvent();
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
      const event = await this.volunteerEventsSvc.getById(this.id()!);
      if (!event) throw new Error('We couldn’t find this shift. It may have been deleted.');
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

      if (Array.isArray(event.fields) && event.fields.length > 0) {
        this.selectedFields.set(event.fields);
        this.savedFields.set(event.fields);
      }

      const [start, end] = [this.times.start(), this.times.end()];
      this.stored = start && end ? this.values(start, end) : null;
    } catch (err) {
      this.error.set(getUserErrorMessage(err, 'We couldn’t load the shift.'));
      this.alerts.showError(this.error()!);
    }
  }

  protected onSlugInput() {
    this.slugManuallyEdited = true;
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.detail()?.name || 'this shift', () =>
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
      this.alerts.showError('The shift can’t end before it starts. Check the dates and times.');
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
        'A capacity of 0 is not a limit we can save. Leave it blank for unlimited, or mark the shift Private to stop taking signups.',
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
      if (this.isNew()) {
        const res = await this.volunteerEventsSvc.add(data as AddVolunteerEventType);
        this.volunteerEventsSvc.triggerRefresh();
        this.alerts.showSuccess('Shift created.');
        this.savedFields.set(data.fields);
        this.form().reset();
        if (!stayPut) await this.router.navigate(['/shifts', res.id]);
      } else {
        const changes = changedValues(this.stored, data, TOGETHER);
        const eventChanged = Object.keys(changes).length > 0;
        if (eventChanged) {
          await this.volunteerEventsSvc.update(this.id()!, changes as UpdateVolunteerEventType);
          this.volunteerEventsSvc.triggerRefresh();
        }
        // With nothing to store, Save only closes the page.
        if (eventChanged) this.alerts.showSuccess('Shift updated.');
        // Pristine again, so the post-save navigation doesn't hit the leave guard.
        this.savedFields.set(data.fields);
        this.stored = data;
        this.form().reset();
        if (typeof done === 'function') {
          done();
        } else if (!stayPut) {
          await this.router.navigate(['/shifts', this.id()]);
        }
      }
      return true;
    } catch (err) {
      this.error.set(getUserErrorMessage(err, 'We couldn’t save the shift. Try again.'));
      this.alerts.showError(this.error()!);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  protected slugify(text: string): string {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
  }
}
