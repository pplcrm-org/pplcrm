import type { OnInit } from '@angular/core';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { Icon } from '@icons/icon';

import { debounce } from '../../../../../../../libs/common/src';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { companionUrl, volunteerLinkDeliverySentence, type VolunteerLinkSent } from '../../../shared/public-pages';
import { PersonsService } from '../../persons/services/persons-service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { CanvassingService, type TurfCanvasser } from '../services/canvassing-service';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

interface PersonOption {
  id: string;
  name: string;
  contact: string;
}

interface AddedVolunteer {
  id: string;
  name: string;
  sent: VolunteerLinkSent;
  url: string;
}

/** A personal link the organizer has to copy, and why. */
interface ManualLink {
  id: string;
  name: string;
  reason: 'copy-failed' | 'no-contact';
  url: string;
}

/**
 * The canvasser roster for one turf (COMPANION-APPS-PLAN.md §5 B1).
 *
 * A turf holds as many volunteers as you put on it — a group walking it together is
 * the normal case, not an edge case — so this is add/remove, not a swap. Adding is
 * multi-select because volunteers arrive together.
 *
 * Companion links are personal: the access layer verifies each holder against their
 * own email/mobile on file, which is why membership starts with picking a person.
 */
@Component({
  selector: 'pc-assign-turf-dialog',
  imports: [LoadFailed, LoadingBlock, FormsModule, Icon, ModalShell],
  template: `
    <pc-modal-shell
      #dlg
      [open]="true"
      [title]="'Canvassers on ' + turfName()"
      icon="user-group"
      boxClass="max-w-lg"
      [hasUnsavedWork]="hasUnsavedWork()"
      (closed)="close()"
    >
      <div class="flex flex-col gap-4">
        @if (rosterSentence(); as sentence) {
          <p class="text-xs text-base-content/60">{{ sentence }}</p>
        }

        @if (roster().length === 0 && rosterGate.failed()) {
          <pc-load-failed
            message="We couldn’t load the canvassers."
            [compact]="true"
            [reason]="rosterGate.failedReason()"
            [busy]="rosterGate.active()"
            (retry)="loadRoster()"
          />
        } @else if (loadingRoster()) {
          <pc-loading-block shape="rows" label="Loading the roster" [count]="3" [gated]="true" />
        } @else if (roster().length > 0) {
          <ul class="flex flex-col rounded-box border border-base-300">
            @for (c of roster(); track c.person_id) {
              <li
                class="flex items-center justify-between gap-3 border-b border-base-300 p-3 last:border-b-0"
                [class.opacity-50]="busyPersonId() === c.person_id"
              >
                <div class="min-w-0">
                  <p class="truncate font-medium">{{ c.name }}</p>
                  <p class="text-xs text-base-content/50">
                    {{ c.team_name ? c.team_name + ' · ' : '' }}Added {{ addedLabel(c) }}
                  </p>
                </div>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs btn-circle cursor-pointer"
                  [attr.aria-label]="'Remove ' + c.name + ' from this turf'"
                  [disabled]="busyPersonId() !== null"
                  (click)="remove(c)"
                >
                  <pc-icon name="x-mark" [size]="4" />
                </button>
              </li>
            }
          </ul>
        } @else if (rosterGate.loaded()) {
          <div class="flex flex-col items-center gap-1 rounded-box border border-dashed border-base-300 p-6">
            <pc-icon name="identification" [size]="6" />
            <p class="text-xs text-base-content/60">Nobody is walking this turf yet.</p>
          </div>
        }

        <div class="flex flex-col gap-2">
          <label class="input input-bordered flex w-full items-center gap-2">
            <input
              type="text"
              class="grow"
              placeholder="Add canvassers by name…"
              aria-label="Search people to add"
              [ngModel]="query()"
              (ngModelChange)="onQuery($event)"
            />
          </label>

          @if (searching()) {
            <pc-loading-block shape="rows" label="Searching" [count]="3" [gated]="true" />
          } @else if (options().length > 0) {
            <ul class="menu w-full rounded-box border border-base-300 bg-base-100 p-1">
              @for (opt of options(); track opt.id) {
                <li>
                  <button type="button" class="cursor-pointer" (click)="stage(opt)">
                    <span class="font-medium">{{ opt.name }}</span>
                    <span class="text-xs text-base-content/50">{{ opt.contact || 'No email or mobile on file' }}</span>
                  </button>
                </li>
              }
            </ul>
          } @else if (searchError()) {
            <p class="text-xs text-error">We couldn’t search your people. Try again.</p>
          } @else if (query().trim().length > 1) {
            <p class="text-xs text-base-content/60">No people match. Check the spelling or add them first.</p>
          }

          @for (link of manualLinks(); track link.id) {
            <div class="flex flex-col gap-2 rounded-box border border-base-300 p-3" role="status">
              <p class="text-xs">
                @if (link.reason === 'no-contact') {
                  {{ link.name }} has no email or valid mobile number, so we can’t send this link and they can’t open it
                  yet. Add one to their record, then share the link.
                } @else {
                  We couldn’t copy {{ link.name }}’s link. Copy it here and send it directly to them.
                }
              </p>
              <input
                #linkField
                type="text"
                class="input input-bordered input-sm w-full"
                readonly
                [attr.aria-label]="'Personal link for ' + link.name"
                [value]="link.url"
                (focus)="linkField.select()"
              />
            </div>
          }

          @if (staged().length > 0) {
            <div class="flex flex-wrap gap-1">
              @for (s of staged(); track s.id) {
                <span class="badge badge-outline badge-secondary gap-1">
                  {{ s.name }}
                  <button
                    type="button"
                    class="cursor-pointer"
                    [attr.aria-label]="'Do not add ' + s.name"
                    (click)="unstage(s.id)"
                  >
                    <pc-icon name="x-mark" [size]="3" />
                  </button>
                </span>
              }
            </div>
            @if (stagedWithoutContact() > 0) {
              <p class="text-xs text-warning">
                {{ stagedWithoutContact() }} of them have no email or mobile on file. We’ll create their link, but they
                can’t open it until you add one to their record.
              </p>
            }
          }
        </div>
      </div>

      <div pc-modal-footer class="flex gap-2">
        <button type="button" class="btn btn-outline btn-accent btn-sm cursor-pointer" (click)="dlg.requestClose()">
          Done
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm cursor-pointer"
          [disabled]="staged().length === 0 || saving()"
          (click)="save()"
        >
          {{ addLabel() }}
        </button>
      </div>
    </pc-modal-shell>
  `,
})
export class AssignTurfDialog implements OnInit {
  public readonly turfId = input.required<string>();
  public readonly turfName = input.required<string>();
  /** Emitted once on close so the page reloads the turf list. */
  public readonly closed = output<void>();
  protected readonly busyPersonId = signal<string | null>(null);
  protected readonly manualLinks = signal<ManualLink[]>([]);
  protected readonly options = signal<PersonOption[]>([]);
  protected readonly query = signal('');
  protected readonly roster = signal<TurfCanvasser[]>([]);
  protected readonly saving = signal(false);
  protected readonly searchError = signal(false);
  protected readonly staged = signal<PersonOption[]>([]);
  /** The people a running "Add" is already adding; closing the dialog does not stop that. */
  private readonly adding = signal<ReadonlySet<string>>(new Set());
  /** Someone was picked and is not being added yet. */
  protected readonly hasUnsavedWork = computed(() => this.staged().some((s) => !this.adding().has(s.id)));

  protected readonly loadingRoster = computed(() => this.rosterGate.visible());
  protected readonly searching = computed(() => this.searchGate.visible());
  protected readonly stagedWithoutContact = computed(() => this.staged().filter((s) => !s.contact).length);

  private readonly alerts = inject(AlertService);
  private readonly confirm = inject(ConfirmDialogService);
  private readonly dates = inject(DateFormatService);
  private readonly personsSvc = inject(PersonsService);
  protected readonly rosterGate = createLoadingGate();
  private readonly searchGate = createLoadingGate();
  private readonly searchGuard = createRequestGuard();
  private readonly svc = inject(CanvassingService);

  private readonly debouncedSearch = debounce(
    (term: string, isCurrent: () => boolean) => void this.search(term, isCurrent),
    250,
  );

  /**
   * Init, not the constructor: `turfId` is bound after this component is constructed, so
   * `loadRoster()` used to read it too early, throw NG0950, and hit its own catch — the
   * roster came up empty every time the dialog opened.
   */
  public ngOnInit(): void {
    void this.loadRoster();
  }

  protected addedLabel(c: TurfCanvasser): string {
    if (!c.assigned_at) return 'recently';
    return this.dates.format(c.assigned_at, 'short');
  }

  protected addLabel(): string {
    const count = this.staged().length;
    if (this.saving()) return 'Adding…';
    if (count === 0) return 'Add canvassers';
    return count === 1 ? 'Add 1 canvasser' : `Add ${count} canvassers`;
  }

  protected close(): void {
    this.closed.emit();
  }

  protected onQuery(value: string): void {
    this.query.set(value);
    this.debouncedSearch(value, this.searchGuard.begin());
  }

  protected async remove(c: TurfCanvasser): Promise<void> {
    const ok = await this.confirm.confirm({
      confirmText: 'Remove from turf',
      message: `${c.name}'s link stops working right away. Doors they already knocked stay on the turf, credited to them.`,
      title: `Remove ${c.name}?`,
      variant: 'danger',
    });
    if (!ok) return;

    this.busyPersonId.set(c.person_id);
    try {
      await this.svc.removeCanvasser({ turf_id: this.turfId(), volunteer_person_id: c.person_id });
      this.roster.update((list) => list.filter((r) => r.person_id !== c.person_id));
      this.alerts.showSuccess(`Removed ${c.name} from this turf.`);
      await this.loadRoster();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t remove the canvasser. Try again.'));
    } finally {
      this.busyPersonId.set(null);
    }
  }

  protected rosterSentence(): string {
    const count = this.roster().length;
    if (count === 0 && this.rosterGate.failed()) return ''; // the block below says it
    if (count === 0 && !this.rosterGate.loaded()) return 'Loading the roster…';
    if (count === 0) return 'No canvassers yet. Anyone you add gets their own personal link.';
    return count === 1 ? '1 canvasser walking this turf' : `${count} canvassers walking this turf`;
  }

  /**
   * Add every staged person. Each gets their own link, so one failure must not
   * discard the rest — they are reported individually and the roster still reloads.
   */
  protected async save(): Promise<void> {
    const people = this.staged();
    if (people.length === 0 || this.saving()) return;
    const query = this.query();
    this.saving.set(true);
    this.adding.set(new Set(people.map((p) => p.id)));
    this.manualLinks.set([]);
    const added: AddedVolunteer[] = [];
    const failed: { name: string; err: unknown }[] = [];
    try {
      for (const person of people) {
        try {
          const res = await this.svc.assign({
            team_id: null,
            turf_id: this.turfId(),
            volunteer_person_id: person.id,
          });
          const url = companionUrl(`/t/${encodeURIComponent(res.token)}`);
          added.push({ id: person.id, name: person.name, sent: res.sent, url });
        } catch (err) {
          failed.push({ name: person.name, err });
        }
      }
      await this.announce(added, failed);
      // The dialog stays usable meanwhile: keep the people and the search entered since.
      const handled = new Set(people.map((p) => p.id));
      this.staged.update((list) => list.filter((s) => !handled.has(s.id)));
      if (this.query() === query) {
        this.searchGuard.begin(); // the box is emptied, so a search still running must not fill the list
        this.query.set('');
        this.options.set([]);
      }
      await this.loadRoster();
    } finally {
      this.saving.set(false);
      this.adding.set(new Set());
    }
  }

  /** One toast for the whole add, plus a copyable link for anyone we can't send one to. */
  private async announce(added: AddedVolunteer[], failed: { name: string; err: unknown }[]): Promise<void> {
    this.manualLinks.set(
      added
        .filter((v) => volunteerLinkDeliverySentence(v.sent) === null)
        .map(({ id, name, url }) => ({ id, name, reason: 'no-contact', url })),
    );

    const [firstFailure] = failed;
    if (firstFailure) {
      const unconfirmed = `We couldn’t confirm that we added ${failed.map((f) => f.name).join(', ')}. Check the roster before trying again.`;
      this.alerts.showError(
        added.length === 0 && failed.length === 1
          ? getUserErrorMessage(firstFailure.err, unconfirmed)
          : `Added ${added.length} of ${added.length + failed.length} volunteers. ${unconfirmed}`,
      );
      return;
    }

    const [only] = added;
    if (only && added.length === 1) {
      await this.announceOne(only);
      return;
    }
    this.alerts.showSuccess(
      this.manualLinks().length === 0
        ? `${added.length} volunteers added. We’ll send each of them their link.`
        : `${added.length} volunteers added. Some links can’t be sent. See the list below.`,
    );
  }

  /** Only a single add copies the link: in a group, each copy would replace the one before it. */
  private async announceOne(volunteer: AddedVolunteer): Promise<void> {
    const delivery = volunteerLinkDeliverySentence(volunteer.sent);
    if (!delivery) {
      this.alerts.showSuccess('Volunteer added.');
      return;
    }
    try {
      await navigator.clipboard.writeText(volunteer.url);
      this.alerts.showSuccess(`Volunteer added. ${delivery} The link is also copied.`);
    } catch {
      const { id, name, url } = volunteer;
      this.manualLinks.set([{ id, name, reason: 'copy-failed', url }]);
      this.alerts.showSuccess(`Volunteer added. ${delivery}`);
    }
  }

  protected stage(opt: PersonOption): void {
    this.staged.update((list) => (list.some((s) => s.id === opt.id) ? list : [...list, opt]));
    this.options.update((list) => list.filter((o) => o.id !== opt.id));
  }

  protected unstage(id: string): void {
    this.staged.update((list) => list.filter((s) => s.id !== id));
  }

  protected async loadRoster(): Promise<void> {
    using _ = this.rosterGate.begin();
    try {
      this.roster.set(await this.svc.getCanvassers(this.turfId()));
    } catch (err) {
      this.rosterGate.fail(loadFailureReason(err));
      // With names on screen they stay, and a message says they may be old. Without, the block says it.
      if (this.roster().length > 0) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t refresh the canvassers. Close and open this again.'),
        );
      }
    }
  }

  private async search(term: string, isCurrent: () => boolean): Promise<void> {
    if (term.trim().length < 2) {
      this.options.set([]);
      this.searchError.set(false);
      return;
    }
    using _ = this.searchGate.begin();
    try {
      const res = await this.personsSvc.getAllWithAddress({ searchStr: term.trim(), startRow: 0, endRow: 8 });
      if (!isCurrent()) return;
      const rows = (res?.rows ?? []) as Record<string, unknown>[];
      const excluded = new Set([...this.roster().map((c) => c.person_id), ...this.staged().map((s) => s.id)]);
      this.options.set(
        rows
          .map((r) => ({
            id: String(r['id']),
            name: [r['first_name'], r['last_name']].filter(Boolean).join(' ') || String(r['name'] ?? 'Unnamed person'),
            contact: [r['email'], r['mobile']].filter(Boolean).join(' · '),
          }))
          .filter((o) => !excluded.has(o.id)),
      );
      this.searchError.set(false);
    } catch {
      if (!isCurrent()) return;
      this.options.set([]);
      this.searchError.set(true);
    }
  }
}
