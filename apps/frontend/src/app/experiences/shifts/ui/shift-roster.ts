import { Component, DestroyRef, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { type PcStatusType, StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { CAN_WRITE } from '@uxcommon/write-access';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { warnBeforeTabCloses } from '@frontend/services/unsaved-changes-guard';

import type { VolunteerStatus } from '../../../../../../../libs/common/src';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PersonsService } from '../../persons/services/persons-service';

const STATUSES = ['signed_up', 'attended', 'no_show', 'cancelled'] as const;
type ShiftStatus = (typeof STATUSES)[number];

const STATUS_LABELS: Record<ShiftStatus, string> = {
  signed_up: 'Signed up',
  attended: 'Attended',
  no_show: 'No show',
  cancelled: 'Cancelled',
};

const STATUS_BADGES: Record<ShiftStatus, PcStatusType> = {
  signed_up: 'warning',
  attended: 'success',
  no_show: 'error',
  cancelled: 'neutral',
};

/** 'former' is left out, as on the team page: someone who quit shouldn't be added again silently. */
const ADDABLE_VOLUNTEER_STATUSES = ['prospective', 'active', 'inactive'] as const satisfies readonly VolunteerStatus[];

/** The page names the person in its own message. */
const QUIET = { skipErrorHandler: true };

const MAX_HOURS = 24;
const HOUR_MS = 3_600_000;
const SEARCH_DELAY_MS = 200;
const SEARCH_ROWS = 25;
const FLASH_MS = 1500;
/** How many people a message names before it counts the rest. */
const MAX_NAMES = 3;

export interface RosterRow {
  id: string;
  person_id: string;
  status: ShiftStatus;
  hours_worked: number | null;
  notes: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

type RowChange = Partial<Pick<RosterRow, 'status' | 'hours_worked' | 'notes'>>;
type TypedField = 'hours' | 'notes';
type Typed = Partial<Record<TypedField, string>>;
type Match = Pick<RosterRow, 'first_name' | 'last_name' | 'email'> & { id: string };

interface MarkedRow {
  before: RosterRow;
  change: RowChange;
}

/** A roster row as the page uses it. The database sends the hours as text, such as "3.00". */
export function toRosterRow(row: {
  id: unknown;
  person_id: unknown;
  status?: string | null;
  hours_worked?: unknown;
  notes?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}): RosterRow {
  return {
    id: String(row.id),
    person_id: String(row.person_id),
    status: isShiftStatus(row.status) ? row.status : 'signed_up',
    hours_worked: row.hours_worked == null ? null : Number(row.hours_worked),
    notes: row.notes ?? null,
    first_name: row.first_name ?? null,
    last_name: row.last_name ?? null,
    email: row.email ?? null,
  };
}

/**
 * The people of one volunteer shift. Every change is saved by itself: a status when it is picked, hours
 * and notes when the field is left.
 */
@Component({
  selector: 'pc-shift-roster',
  imports: [EmptyState, Icon, RouterLink, StatusBadge],
  templateUrl: './shift-roster.html',
})
export class ShiftRoster {
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly personsSvc = inject(PersonsService);
  private readonly volunteerSvc = inject(VolunteerService);

  public readonly eventId = input.required<string>();
  public readonly start = input<string | Date | null>(null);
  public readonly end = input<string | Date | null>(null);
  public readonly roster = model.required<RosterRow[]>();

  protected readonly canWrite = inject(CAN_WRITE);
  protected readonly statuses = STATUSES;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly statusBadges = STATUS_BADGES;
  protected readonly maxHours = MAX_HOURS;

  /** Hours and notes that are typed but not saved, by roster row. They are kept when a save fails. */
  private readonly typed = signal<ReadonlyMap<string, Typed>>(new Map());
  public readonly unsavedCount = computed(() => this.typed().size);

  protected readonly signedUpCount = computed(() => this.roster().filter((r) => r.status === 'signed_up').length);
  protected readonly marking = signal(false);
  protected readonly flashedId = signal<string | null>(null);
  /** Read out by a screen reader after a row is saved. */
  protected readonly savedMessage = signal('');

  protected readonly search = signal('');
  /** The text the matches belong to, so that "nobody found" is not said before the answer is in. */
  private readonly searchedFor = signal('');
  private readonly found = signal<Match[]>([]);
  protected readonly searchError = signal<string | null>(null);
  protected readonly matches = computed(() => {
    const onRoster = new Set(this.roster().map((r) => r.person_id));
    return this.found().filter((person) => !onRoster.has(person.id));
  });
  protected readonly nobodyFound = computed(
    () => this.searchedFor() !== '' && this.searchedFor() === this.search().trim() && this.matches().length === 0,
  );

  private destroyed = false;
  private flashTimer: ReturnType<typeof setTimeout> | undefined;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private searchToken = 0;
  /** The last write. Writes run one after another, so an earlier value never lands over a later one. */
  private lastWrite: Promise<unknown> = Promise.resolve();

  constructor() {
    warnBeforeTabCloses(() => this.unsavedCount() > 0);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.flashTimer);
      clearTimeout(this.searchTimer);
    });
    // The page moves from one shift to the next without being built again.
    effect(() => {
      this.eventId();
      untracked(() => {
        this.discardTyped();
        this.clearSearch();
      });
    });
  }

  // What the page around the roster calls

  /** Saves what is typed and answers for how many volunteers something is still not saved. */
  public async saveTyped(): Promise<number> {
    for (const [id, fields] of this.typed()) {
      if (fields.hours !== undefined) void this.saveField(id, 'hours');
      if (fields.notes !== undefined) void this.saveField(id, 'notes');
    }
    await this.inTurn(() => Promise.resolve());
    return this.unsavedCount();
  }

  public discardTyped(): void {
    this.typed.set(new Map());
  }

  // One row

  protected nameOf(person: Pick<RosterRow, 'first_name' | 'last_name' | 'email'>): string {
    return [person.first_name, person.last_name].filter(Boolean).join(' ') || person.email || 'this volunteer';
  }

  /** Hours count only for someone who attended, so they are shown only then. */
  protected hoursText(row: RosterRow): string {
    if (row.status !== 'attended') return '';
    return this.typed().get(row.id)?.hours ?? String(row.hours_worked ?? '');
  }

  protected notesText(row: RosterRow): string {
    return this.typed().get(row.id)?.notes ?? row.notes ?? '';
  }

  protected hoursInvalid(row: RosterRow): boolean {
    const text = this.typed().get(row.id)?.hours;
    return text !== undefined && parseHours(text) === undefined;
  }

  protected onType(row: RosterRow, field: TypedField, event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    const text = event.target.value;
    this.typed.update((all) => new Map(all).set(row.id, { ...all.get(row.id), [field]: text }));
  }

  protected async saveField(id: string, field: TypedField): Promise<void> {
    const text = this.typed().get(id)?.[field];
    if (text === undefined) return;
    const change = changeFrom(field, text);
    if (!change) return; // the message is under the field
    await this.inTurn(async () => {
      const row = this.rowOf(id);
      if (!row) return;
      if (isSaved(row, change) || (await this.save(row, change))) this.forgetTyped(id, field, text);
    });
  }

  protected async changeStatus(row: RosterRow, event: Event): Promise<void> {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || !isShiftStatus(select.value)) return;
    const status = select.value;
    const length = this.shiftHours();
    const saved = await this.inTurn(() => {
      const current = this.rowOf(row.id) ?? row;
      return this.save(current, status === 'attended' ? attendedChange(current, length) : { status });
    });
    // Hours that could not be saved can no longer be corrected, and count for nothing.
    if (saved && status !== 'attended' && this.hoursInvalid(row)) this.forgetTyped(row.id, 'hours');
    // Refused, for example because the shift is full: show the status the volunteer still has.
    if (!saved) select.value = (this.rowOf(row.id) ?? row).status;
  }

  protected async removeVolunteer(row: RosterRow): Promise<void> {
    const name = this.nameOf(row);
    const confirmed = await this.dialogs.confirm({
      title: 'Remove volunteer',
      message: `Remove ${name} from the shift? Their hours and notes for it are deleted too.`,
      variant: 'danger',
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    try {
      await this.inTurn(() => this.volunteerSvc.deleteShift(row.id, QUIET));
      this.setRoster((rows) => rows.filter((r) => r.id !== row.id));
      this.forgetTyped(row.id, 'hours');
      this.forgetTyped(row.id, 'notes');
      this.alerts.showSuccess(`${name} removed from the shift`);
    } catch (err) {
      this.alerts.showError(`${name}: ${getUserErrorMessage(err, 'We couldn’t remove this volunteer. Try again.')}`);
    }
  }

  // Everyone at once

  protected async markAllAttended(): Promise<void> {
    if (this.marking()) return;
    this.marking.set(true);
    const shift = this.eventId();
    const length = this.shiftHours();
    const { done, failed, reason } = await this.inTurn(() =>
      this.writeEach(
        this.roster()
          .filter((row) => row.status === 'signed_up')
          .map((before) => ({ before, change: attendedChange(before, length) })),
      ),
    );
    this.marking.set(false);
    if (done.length > 0) {
      this.alerts.showSuccess(`${volunteers(done.length)} marked as attended`, {
        label: 'Undo',
        run: () => void this.undoMarkAll(shift, done),
      });
    }
    if (failed.length > 0) this.alerts.showError(`Not marked as attended: ${this.listNames(failed)}. ${reason}`);
  }

  /** Puts back the status and hours from before, except for rows that somebody changed since. */
  private async undoMarkAll(shift: string, marked: MarkedRow[]): Promise<void> {
    const { done, failed, reason } = await this.inTurn(() => {
      const untouched = marked.filter(({ before, change }) => {
        if (this.destroyed || this.eventId() !== shift) return true; // those rows are no longer on screen
        const now = this.rowOf(before.id);
        return now !== undefined && isSaved(now, change);
      });
      return this.writeEach(
        untouched.map(({ before }) => ({
          before,
          change: { status: before.status, hours_worked: before.hours_worked },
        })),
      );
    });
    if (done.length > 0) this.alerts.showSuccess(`${volunteers(done.length)} set back to signed up`);
    if (failed.length > 0) this.alerts.showError(`Not undone: ${this.listNames(failed)}. ${reason}`);
  }

  private async writeEach(rows: MarkedRow[]): Promise<{ done: MarkedRow[]; failed: RosterRow[]; reason: string }> {
    const done: MarkedRow[] = [];
    const failed: RosterRow[] = [];
    let reason = '';
    for (const row of rows) {
      try {
        await this.write(row.before, row.change);
        done.push(row);
      } catch (err) {
        failed.push(row.before);
        reason = getUserErrorMessage(err, 'Try again.');
      }
    }
    return { done, failed, reason };
  }

  private listNames(rows: RosterRow[]): string {
    const names = rows.slice(0, MAX_NAMES).map((row) => this.nameOf(row));
    if (rows.length > MAX_NAMES) names.push(`${rows.length - MAX_NAMES} more`);
    return names.join(', ');
  }

  // Adding a volunteer

  protected onSearch(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.search.set(event.target.value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.findVolunteers(), SEARCH_DELAY_MS);
  }

  protected async findVolunteers(): Promise<void> {
    const token = ++this.searchToken;
    const text = this.search().trim();
    this.searchError.set(null);
    if (!text) {
      this.clearSearch();
      return;
    }
    try {
      const res = await this.personsSvc.getAll({
        searchStr: text,
        volunteerStatus: [...ADDABLE_VOLUNTEER_STATUSES],
        startRow: 0,
        endRow: SEARCH_ROWS,
        columns: ['id', 'first_name', 'last_name', 'email'],
      });
      if (token !== this.searchToken) return; // a newer search or another shift
      this.found.set((res?.rows ?? []).map(toMatch));
      this.searchedFor.set(text);
    } catch (err) {
      if (token !== this.searchToken) return;
      this.searchError.set(
        getUserErrorMessage(err, 'We couldn’t load your volunteers. Refresh the page to try again.'),
      );
    }
  }

  protected async addVolunteer(person: Match): Promise<void> {
    const shift = this.eventId();
    try {
      const added = await this.volunteerSvc.signupVolunteer(
        { event_id: shift, person_id: person.id, status: 'signed_up' },
        QUIET,
      );
      this.alerts.showSuccess(`${this.nameOf(person)} added to the shift`);
      if (this.destroyed || this.eventId() !== shift) return;
      const { first_name, last_name, email } = person;
      const row = toRosterRow({ ...added, person_id: person.id, first_name, last_name, email });
      this.setRoster((rows) => [...rows.filter((r) => r.id !== row.id), row].sort(byLastName));
      this.clearSearch();
    } catch (err) {
      this.alerts.showError(
        `${this.nameOf(person)}: ${getUserErrorMessage(err, 'We couldn’t add this volunteer. Try again.')}`,
      );
    }
  }

  private clearSearch(): void {
    this.searchToken++;
    clearTimeout(this.searchTimer);
    this.search.set('');
    this.searchedFor.set('');
    this.found.set([]);
    this.searchError.set(null);
  }

  // Saving

  /** Runs `work` after every write that was asked for before it. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.lastWrite.then(work);
    this.lastWrite = result.catch(() => undefined);
    return result;
  }

  /** Saves one row and reports the outcome. True when it was saved. */
  private async save(row: RosterRow, change: RowChange): Promise<boolean> {
    try {
      await this.write(row, change);
    } catch (err) {
      this.alerts.showError(
        `${this.nameOf(row)}: ${getUserErrorMessage(err, 'We couldn’t save this change. Try again.')}`,
      );
      return false;
    }
    if (!this.destroyed) this.flash(row);
    return true;
  }

  private async write(row: RosterRow, change: RowChange): Promise<void> {
    const saved = await this.volunteerSvc.updateShift(row.id, change, QUIET);
    // The server answers with nothing when the row is gone.
    if (!saved) throw new Error('No longer on this shift. Reload the page to see the current list.');
    this.setRoster((rows) => rows.map((r) => (r.id === row.id ? { ...r, ...change } : r)));
  }

  private setRoster(update: (rows: RosterRow[]) => RosterRow[]): void {
    if (!this.destroyed) this.roster.update(update);
  }

  private rowOf(id: string): RosterRow | undefined {
    return this.roster().find((row) => row.id === id);
  }

  /** Drops a typed value that is saved. With `text`, only when nothing else was typed since. */
  private forgetTyped(id: string, field: TypedField, text?: string): void {
    this.typed.update((all) => {
      const { [field]: current, ...rest } = all.get(id) ?? {};
      if (current === undefined || (text !== undefined && current !== text)) return all;
      const next = new Map(all);
      if (Object.keys(rest).length > 0) next.set(id, rest);
      else next.delete(id);
      return next;
    });
  }

  private flash(row: RosterRow): void {
    clearTimeout(this.flashTimer);
    this.flashedId.set(row.id);
    this.savedMessage.set(`Saved ${this.nameOf(row)}`);
    this.flashTimer = setTimeout(() => {
      this.flashedId.set(null);
      this.savedMessage.set('');
    }, FLASH_MS);
  }

  /** How long the shift lasts, in half hours and at most a day. Null when that is not known. */
  private shiftHours(): number | null {
    const [start, end] = [this.start(), this.end()];
    if (!start || !end) return null;
    const hours = (new Date(end).getTime() - new Date(start).getTime()) / HOUR_MS;
    return hours > 0 ? Math.min(MAX_HOURS, Math.max(0.5, Math.round(hours * 2) / 2)) : null;
  }
}

function isShiftStatus(value: unknown): value is ShiftStatus {
  return STATUSES.some((status) => status === value);
}

function attendedChange(row: RosterRow, shiftHours: number | null): RowChange {
  return row.hours_worked === null && shiftHours !== null
    ? { status: 'attended', hours_worked: shiftHours }
    : { status: 'attended' };
}

/** What a typed value changes, or null when it cannot be saved. */
function changeFrom(field: TypedField, text: string): RowChange | null {
  if (field === 'notes') return { notes: text.trim() || null };
  const hours = parseHours(text);
  return hours === undefined ? null : { hours_worked: hours };
}

/** Blank is null and a typed 0 stays 0. Undefined for anything but 0 to 24 hours. */
function parseHours(text: string): number | null | undefined {
  const typed = text.trim().replace(',', '.');
  if (typed === '') return null;
  const hours = Number(typed);
  return hours >= 0 && hours <= MAX_HOURS ? Math.round(hours * 100) / 100 : undefined;
}

function isSaved(row: RosterRow, change: RowChange): boolean {
  return (
    (change.status === undefined || row.status === change.status) &&
    (change.hours_worked === undefined || row.hours_worked === change.hours_worked) &&
    (change.notes === undefined || row.notes === change.notes)
  );
}

function toMatch(row: Record<string, unknown>): Match {
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  return {
    id: String(row['id']),
    first_name: text(row['first_name']),
    last_name: text(row['last_name']),
    email: text(row['email']),
  };
}

/** The order the server lists them in; people without a last name come last. */
function byLastName(a: RosterRow, b: RosterRow): number {
  if (!a.last_name || !b.last_name) return Number(!a.last_name) - Number(!b.last_name);
  return a.last_name.localeCompare(b.last_name);
}

function volunteers(count: number): string {
  return `${count} volunteer${count === 1 ? '' : 's'}`;
}
