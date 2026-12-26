import { formatNumber } from '@uxcommon/number-text';
import { inject, signal, computed, Directive } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { createRequestGuard } from '@uxcommon/request-guard';
import { RecordListsService, type RecordKind } from '../../services/record-lists.service';
import { DuplicatesService } from './services/duplicates-service';
import { DateFormatService } from '../../shared/services/date-format.service';
import { getUserErrorMessage } from '../../services/api/user-message';
import type { ComparedRecord, ComparedRow } from './duplicate-group';

export interface DuplicateGroup<T> {
  reason: string;
  /** `potential_duplicates.group_key` — the identity a "Not duplicates" verdict is remembered
   * against (spec §9.3), and what the nightly sweep re-checks before re-flagging a pair. */
  groupKey: string;
  items: T[]; // Normalized array (replaces specific persons/households/companies arrays)
  selectedTargetId?: string;
  selectedSourceId?: string;
}

/** The kept record, the removed one, and `quiet` when the page itself reports a failure. */
export type MergeArgs = [targetId: string, sourceId: string, options?: { quiet: boolean }];

/** One pair of a "Merge selected", as it was when the button was pressed. */
interface SelectedPair {
  groupKey: string;
  targetId: string;
  sourceId: string;
}

/** "home phone, notes and website" */
export function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** A field of which the merge keeps one value: that of the kept record, or the other one's where that is blank. */
export interface ComparedField<K extends string = string> {
  key: K;
  label: string;
  /** Whether two different texts are the same value. Default: only when equal, spaces around them aside. */
  same?: (a: string, b: string) => boolean;
  /** Name the field only, without its value: a long text, or a value the page has no words for. */
  nameOnly?: boolean;
}

type FieldValues<K extends string> = Partial<Record<K, unknown>>;

/** The value as the merge sees it: a text of spaces counts as blank. */
export function valueOf<K extends string>(item: FieldValues<K>, key: K): string {
  return String(item[key] ?? '').trim();
}

/** The fields where both records have a value and the two differ, so the removed one's is deleted. */
export function lostTextValues<K extends string>(
  kept: FieldValues<K>,
  removed: FieldValues<K>,
  fields: readonly ComparedField<K>[],
): string[] {
  return fields.flatMap(({ key, label, same, nameOnly }) => {
    const [a, b] = [valueOf(kept, key), valueOf(removed, key)];
    if (!a || !b || a === b || same?.(a, b)) return [];
    return [nameOnly ? label : `${label} ${b}`];
  });
}

/** What a merge does with the values of the two records, for the sentence under the comparison. */
export interface MergeOutcome {
  /** Labels of the blank fields of the kept record that take the other one's value. */
  filled: string[];
  /** Values that move to another field, such as "email x@y.com kept as secondary email". */
  moved?: string[];
  /** Whole remarks: what else moves or stays. */
  remarks?: string[];
  /** The records differ in something that is not a value named here, so "already agreed" would be wrong. */
  differs?: boolean;
  /** Values that are deleted, as {@link lostTextValues} words them. "Merge selected" leaves such a pair out. */
  lost: string[];
}

/**
 * "One record: Mia Osei · email filled in from the duplicate · nothing overwritten". A value that the merge
 * deletes is always named, so the sentence never promises more than the merge does.
 */
export function describeMerge(name: string, outcome: MergeOutcome): string {
  const { filled, moved = [], remarks = [], differs = false, lost } = outcome;
  const parts = [`One record: ${name}`];
  if (filled.length) parts.push(`${joinWithAnd(filled)} filled in from the duplicate`);
  if (moved.length) parts.push(joinWithAnd(moved));
  parts.push(...remarks);
  if (lost.length) parts.push(`the duplicate’s ${joinWithAnd(lost)} will be deleted, not kept`);
  else if (!filled.length && !moved.length && !differs) parts.push('both records already agreed');
  if (!lost.length) parts.push('nothing overwritten');
  return parts.join(' · ');
}

/** The labels of the fields that are blank in the kept record and not in the other one. */
export function filledFields<K extends string>(
  kept: FieldValues<K>,
  removed: FieldValues<K>,
  fields: readonly ComparedField<K>[],
): string[] {
  return fields.filter(({ key }) => !valueOf(kept, key) && valueOf(removed, key)).map(({ label }) => label);
}

/** One group as the page shows it. */
interface DuplicateCard<T> {
  group: DuplicateGroup<T>;
  records: ComparedRecord[];
  rows: ComparedRow[];
  confidence: 'high' | 'possible';
  why: string;
  preview: string;
}

/** Spec §9.3: "Matched on same mobile number" / exact identifiers = high confidence; a
 * name-based heuristic match = possible. Derived from the sweep's own `reason` string rather
 * than a stored column — see `DuplicateMaintenanceService.recomputeAllDuplicates` for the
 * reason strings this matches against. */
export function confidenceFor(reason: string): 'high' | 'possible' {
  return /matching (email|address|company name)/i.test(reason) ? 'high' : 'possible';
}

/** "Matching Email: "x@y.com"" → "same email address". Keeps the why-flagged sentence honest
 * about what the sweep actually checked instead of inventing spec-mockup wording (mobile/ward
 * matching) that isn't implemented — see the Track D report for that deferral. */
export function whyFlaggedFor(reason: string): string {
  const cleaned = reason.replace(/^Matching\s+/i, '').replace(/:\s*".*"$/, '');
  return `Matched on: ${cleaned.toLowerCase()}`;
}

/** "3 members move to it", or nothing when there are none. */
export function movedPeople(count: number, one: string, many: string): string[] {
  if (count === 0) return [];
  return [count === 1 ? `1 ${one} moves to it` : `${formatNumber(count)} ${many} move to it`];
}

@Directive() // Needed for abstract classes using dependency injection in Angular
export abstract class BaseDuplicateManager<
  T extends { id: string; created_at: string | Date },
  TRawGroup extends { group_key: string; reason: string },
> {
  private readonly dates = inject(DateFormatService);
  protected readonly alertSvc = inject(AlertService);
  protected readonly dialogs = inject(ConfirmDialogService);
  protected readonly duplicatesSvc = inject(DuplicatesService);
  private readonly recordLists = inject(RecordListsService);

  public readonly isLoading = signal(false);
  /** The page asked for could not be read. Without this, a failure looked like "No duplicates waiting". */
  public readonly loadFailed = signal(false);
  private readonly loadGuard = createRequestGuard();
  public readonly groups = signal<DuplicateGroup<T>[]>([]);

  public readonly currentPage = signal(1);
  public readonly pageSize = signal(10);
  public readonly totalGroups = signal(0);
  public readonly totalPages = computed(() => Math.ceil(this.totalGroups() / this.pageSize()));

  /**
   * True from a verdict or a merge until the list has been read again. The buttons are off meanwhile: the
   * next pair moves to the place of the one that leaves, and a second click would land on it.
   */
  protected readonly busy = signal(false);
  /** "Merging 3 of 20", while several pairs are merged. */
  protected readonly progress = signal<string | null>(null);

  private readonly selectedKeys = signal<ReadonlySet<string>>(new Set());
  protected readonly selectedGroups = computed(() => this.groups().filter((g) => this.selectedKeys().has(g.groupKey)));
  /** The selected groups that can be merged without a choice. The others have to be decided one by one. */
  protected readonly mergeableGroups = computed(() => this.selectedGroups().filter((g) => this.needsNoChoice(g)));

  /** When the nightly sweep last ran — spec §9.3's "last sweep 3:04 AM" and the empty state's
   * "The sweep runs nightly at 3:00 AM." both want this. */
  public readonly lastSweepAt = signal<string | null>(null);

  /** "N possible duplicates waiting · found by the nightly sweep — ... · last sweep TIME".
   * The methodology clause names what `DuplicateMaintenanceService` actually checks (email, or
   * shared name at the same household/address) rather than the spec mockup's illustrative
   * phone/ward example — see the Track D report for why that substitution was made. */
  public readonly sweepSentence = computed(() => {
    const n = this.totalGroups();
    const noun = n === 1 ? 'duplicate' : 'duplicates';
    const lead = `${formatNumber(n)} possible ${noun} waiting`;
    const method = 'found by the nightly sweep: email match, or shared name at the same household or address';
    const sweptAt = this.lastSweepAt();
    const time = this.dates.formatTime(sweptAt);
    return time ? `${lead} · ${method} · last sweep ${time}` : `${lead} · ${method}`;
  });

  protected readonly cards = computed<DuplicateCard<T>[]>(() =>
    this.groups().map((group) => ({
      group,
      records: group.items.map((item) => ({
        id: item.id,
        name: this.getItemDisplayName(item),
        link: `/${this.entityRoute()}/${item.id}`,
        createdAt: item.created_at,
      })),
      rows: this.comparedRows(group.items, group.reason.toLowerCase()),
      confidence: confidenceFor(group.reason),
      why: whyFlaggedFor(group.reason),
      preview: this.resultPreview(group),
    })),
  );

  // What the child components must supply
  protected abstract readonly title: string;
  protected abstract readonly description: string;
  /** The fields that stand side by side. `reason` is the sweep's own, in small letters. */
  protected abstract comparedRows(items: T[], reason: string): ComparedRow[];
  /** What the merge does with the values of the two records. */
  protected abstract mergeOutcome(kept: T, removed: T): MergeOutcome;
  protected abstract readonly recordKind: RecordKind;

  /** The address of the list page of this kind, which is also the first part of a record's address. */
  protected entityRoute(): string {
    return this.recordKind === 'persons' ? 'people' : this.recordKind;
  }
  protected abstract getEntityName(): string;
  protected abstract getItemDisplayName(item: T): string;
  protected abstract fetchFromService(options: {
    page: number;
    pageSize: number;
  }): Promise<{ groups: TRawGroup[]; total: number }>;
  protected abstract getItemsFromRawGroup(rawGroup: TRawGroup): T[];
  protected abstract mergeInService(...args: MergeArgs): Promise<unknown>;

  /**
   * A consequence of THIS pair's merge that the confirmation must state, or null when there is
   * none. Override where merging can cost something the record comparison does not show; people
   * override it because merging two volunteer records revokes one person's companion access.
   * A warning shown on every merge would be noise, so this is asked per pair.
   */
  protected mergeWarning(
    _targetId: string,
    _sourceId: string,
    _names: { target: string; source: string },
  ): Promise<string | null> {
    return Promise.resolve(null);
  }

  public async loadDuplicates(): Promise<void> {
    this.isLoading.set(true);
    this.loadFailed.set(false);
    await this.fetchCurrentPage();
  }

  /**
   * Resolving a group moves every later group forward on the server, so read the page again: the
   * freed places fill up, and the next page starts where this one ends. Without the spinner,
   * unless the page has nothing left to show, so the list keeps its place on the screen.
   */
  private async refreshAfterResolve(): Promise<void> {
    if (this.totalGroups() === 0) return;
    if (this.groups().length === 0) await this.loadDuplicates();
    else await this.fetchCurrentPage();
  }

  private async fetchCurrentPage(): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    try {
      const [response, sweepInfo] = await Promise.all([
        this.fetchFromService({
          page: this.currentPage(),
          pageSize: this.pageSize(),
        }),
        this.duplicatesSvc.getSweepInfo().catch(() => null),
      ]);
      if (!isCurrent()) return;

      if (sweepInfo) this.lastSweepAt.set(sweepInfo.lastSweepAt);
      this.totalGroups.set(response.total);

      // The page is past the end now that groups were resolved: step back to the last one.
      if (response.groups.length === 0 && response.total > 0 && this.currentPage() > 1) {
        this.currentPage.set(Math.min(this.currentPage() - 1, this.totalPages()));
        await this.fetchCurrentPage();
        return;
      }

      // Choices already made on cards that are still here survive the refresh.
      const shown = new Map(this.groups().map((group) => [group.groupKey, group]));
      const mappedGroups: DuplicateGroup<T>[] = response.groups.map((g) => {
        let selectedTargetId: string | undefined = undefined;
        let selectedSourceId: string | undefined = undefined;
        const items = this.getItemsFromRawGroup(g);
        const before = shown.get(g.group_key);
        const stillHere = (id: string | undefined) => (items.some((item) => item.id === id) ? id : undefined);

        const [firstItem, secondItem] = items;
        if (before) {
          selectedTargetId = stillHere(before.selectedTargetId);
          selectedSourceId = stillHere(before.selectedSourceId);
        } else if (items.length === 2 && firstItem && secondItem) {
          const date0 = new Date(firstItem.created_at).getTime();
          const date1 = new Date(secondItem.created_at).getTime();
          if (date0 <= date1) {
            selectedTargetId = firstItem.id;
            selectedSourceId = secondItem.id;
          } else {
            selectedTargetId = secondItem.id;
            selectedSourceId = firstItem.id;
          }
        }
        return { reason: g.reason, groupKey: g.group_key, items, selectedTargetId, selectedSourceId };
      });
      this.groups.set(mappedGroups);
      this.loadFailed.set(false);
    } catch (_err) {
      if (!isCurrent()) return;
      // A refresh behind the cards that fails leaves them in place, so a message is enough. A load the
      // user is waiting for has nothing to show: the page says so and offers Try again.
      this.loadFailed.set(this.isLoading());
      if (!this.isLoading()) {
        this.alertSvc.showError('We couldn’t refresh the duplicates. Refresh the page to try again.');
      }
    } finally {
      if (isCurrent()) this.isLoading.set(false);
    }
  }

  public selectRole(groupIndex: number, itemId: string, role: 'target' | 'source') {
    this.groups.update((current) => {
      const updated = [...current];

      // 1. Create a shallow copy of the group to avoid mutating the original reference
      const existingGroup = updated[groupIndex];
      if (!existingGroup) return current;
      const updatedGroup = { ...existingGroup };

      // 2. Apply your logic to the NEW object
      if (role === 'target') {
        updatedGroup.selectedTargetId = itemId;
        if (updatedGroup.selectedSourceId === itemId) updatedGroup.selectedSourceId = undefined;
      } else {
        updatedGroup.selectedSourceId = itemId;
        if (updatedGroup.selectedTargetId === itemId) updatedGroup.selectedTargetId = undefined;
      }

      // 3. Assign the new object back to the array
      updated[groupIndex] = updatedGroup;

      return updated;
    });
  }

  public getDisplayNameForId(items: T[], id?: string): string {
    const item = items.find((i) => i.id === id);
    return item ? this.getItemDisplayName(item) : '';
  }

  protected isSelected(groupKey: string): boolean {
    return this.selectedKeys().has(groupKey);
  }

  protected toggleSelected(groupKey: string, selected: boolean): void {
    this.selectedKeys.update((keys) => {
      const next = new Set(keys);
      if (selected) next.add(groupKey);
      else next.delete(groupKey);
      return next;
    });
  }

  /** Selects every group on this page, or none. */
  protected selectAllOnPage(selected: boolean): void {
    this.selectedKeys.set(new Set(selected ? this.groups().map((g) => g.groupKey) : []));
  }

  /** What the merge of the two chosen records will do; '' until both are chosen. */
  protected resultPreview(group: DuplicateGroup<T>): string {
    const target = group.items.find((i) => i.id === group.selectedTargetId);
    const source = group.items.find((i) => i.id === group.selectedSourceId);
    if (!target || !source) return '';
    return describeMerge(this.getItemDisplayName(target), this.mergeOutcome(target, source));
  }

  private lostInMerge(group: DuplicateGroup<T>): string[] {
    const target = group.items.find((i) => i.id === group.selectedTargetId);
    const source = group.items.find((i) => i.id === group.selectedSourceId);
    return target && source ? this.mergeOutcome(target, source).lost : [];
  }

  /** Two records, both roles given, and no value that would be deleted. */
  protected needsNoChoice(group: DuplicateGroup<T>): boolean {
    return (
      group.items.length === 2 &&
      !!group.selectedTargetId &&
      !!group.selectedSourceId &&
      this.lostInMerge(group).length === 0
    );
  }

  public async mergeGroup(groupIndex: number) {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.mergeOne(groupIndex);
    } finally {
      this.busy.set(false);
    }
  }

  private async mergeOne(groupIndex: number): Promise<void> {
    const group = this.groups()[groupIndex];
    if (!group) return;
    const targetId = group.selectedTargetId;
    const sourceId = group.selectedSourceId;
    if (!targetId || !sourceId) return;

    const targetItem = group.items.find((i) => i.id === targetId);
    const sourceItem = group.items.find((i) => i.id === sourceId);
    if (!targetItem || !sourceItem) return;

    const primaryName = this.getItemDisplayName(targetItem);
    const dupName = this.getItemDisplayName(sourceItem);

    const base = `Are you sure you want to merge "${dupName}" into "${primaryName}"? This action will permanently delete this duplicate ${this.getEntityName()} and cannot be undone.`;
    const extra = await this.mergeWarning(targetId, sourceId, { target: primaryName, source: dupName });

    const confirmed = await this.dialogs.confirm({
      title: 'Confirm merge',
      message: extra ? `${base}\n\n${extra}` : base,
      variant: 'warning',
      confirmText: 'Merge',
      cancelText: 'Cancel',
    });

    if (!confirmed) return;

    try {
      await this.mergeInService(targetId, sourceId);
      this.recordLists.reload(this.recordKind);
      this.alertSvc.showSuccess(`Merged into "${primaryName}"`);

      this.removeMergedRecord(sourceId);
      await this.refreshAfterResolve();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t merge these records. Try again.'));
    }
  }

  private removeMergedRecord(sourceId: string): void {
    // The merged-away record leaves every group it appears in, including the one just merged.
    // A cluster of three or more still has a pair left to review, so a group disappears only
    // when fewer than two records remain in it — dropping the whole group hid that pair until
    // the page was reloaded.
    let updatedGroups = this.groups().map((g) => {
      const items = g.items.filter((i) => i.id !== sourceId);
      if (items.length === g.items.length) return g;
      return {
        ...g,
        items,
        selectedTargetId: g.selectedTargetId === sourceId ? undefined : g.selectedTargetId,
        selectedSourceId: g.selectedSourceId === sourceId ? undefined : g.selectedSourceId,
      };
    });

    const initialLength = updatedGroups.length;
    updatedGroups = updatedGroups.filter((g) => g.items.length > 1);
    const groupsRemovedCount = initialLength - updatedGroups.length;

    this.groups.set(updatedGroups);
    this.totalGroups.update((t) => Math.max(0, t - groupsRemovedCount));
  }

  /**
   * Merges the selected pairs that need no choice, one after the other: one page of pairs at most, and a
   * pair that fails changes nothing for the others. A pair whose merge has a consequence of its own
   * ({@link mergeWarning}) is left out as well.
   */
  protected async mergeSelected(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const pairs = await this.pairsWithoutWarning(this.mergeableGroups());
      if (pairs.length === 0) {
        this.alertSvc.showWarn('None of these pairs can be merged together. Merge them one by one.');
        return;
      }
      const confirmed = await this.dialogs.confirm({
        title: `Merge ${this.countOfPairs(pairs.length)}?`,
        message: this.mergeSelectedQuestion(pairs.length, this.selectedGroups().length - pairs.length),
        variant: 'warning',
        confirmText: `Merge ${this.countOfPairs(pairs.length)}`,
        cancelText: 'Cancel',
      });
      if (confirmed) await this.mergePairs(pairs);
    } finally {
      this.progress.set(null);
      this.busy.set(false);
    }
  }

  private async pairsWithoutWarning(groups: DuplicateGroup<T>[]): Promise<SelectedPair[]> {
    const checked = await Promise.all(
      groups.map(async (group) => {
        const target = group.items.find((i) => i.id === group.selectedTargetId);
        const source = group.items.find((i) => i.id === group.selectedSourceId);
        if (!target || !source) return null;
        const names = { target: this.getItemDisplayName(target), source: this.getItemDisplayName(source) };
        const warning = await this.mergeWarning(target.id, source.id, names);
        return warning ? null : { groupKey: group.groupKey, targetId: target.id, sourceId: source.id };
      }),
    );
    return checked.filter((pair) => pair !== null);
  }

  private countOfPairs(count: number): string {
    return count === 1 ? '1 pair' : `${formatNumber(count)} pairs`;
  }

  private mergeSelectedQuestion(merging: number, leftOut: number): string {
    const removed = merging === 1 ? '1 duplicate is' : `${formatNumber(merging)} duplicates are`;
    const question = `In each pair the record marked to keep stays. ${removed} deleted for good. This cannot be undone.`;
    if (leftOut === 0) return question;
    const verb = leftOut === 1 ? 'is' : 'are';
    return `${question}\n\n${formatNumber(leftOut)} of your selection ${verb} left out and must be decided one by one.`;
  }

  private async mergePairs(pairs: SelectedPair[]): Promise<void> {
    let merged = 0;
    const failures: unknown[] = [];
    for (const [index, { groupKey, targetId, sourceId }] of pairs.entries()) {
      // An earlier merge in this run can have removed one of the two records.
      const items = this.groups().find((g) => g.groupKey === groupKey)?.items ?? [];
      if (!items.some((i) => i.id === targetId) || !items.some((i) => i.id === sourceId)) continue;
      this.progress.set(`Merging ${index + 1} of ${pairs.length}`);
      try {
        await this.mergeInService(targetId, sourceId, { quiet: true });
        merged++;
        this.removeMergedRecord(sourceId);
      } catch (err) {
        failures.push(err);
      }
    }
    if (merged > 0) this.recordLists.reload(this.recordKind);
    this.reportMerged(merged, failures);
    await this.refreshAfterResolve();
  }

  private reportMerged(merged: number, failures: unknown[]): void {
    if (failures.length === 0) {
      this.alertSvc.showSuccess(`${this.countOfPairs(merged)} merged.`);
      return;
    }
    if (merged === 0) {
      this.alertSvc.showError(getUserErrorMessage(failures[0], 'We couldn’t merge these pairs. Try again.'));
      return;
    }
    const reason = getUserErrorMessage(failures[0], 'Try again.');
    this.alertSvc.showWarn(`${merged} merged, ${failures.length} could not be merged. ${reason}`);
  }

  /** Quiet "Not duplicates" verdict (spec §9.3) — remembered server-side (`dismissed_duplicate_groups`)
   * so the nightly sweep never re-flags this exact group_key again. The toast offers Undo. */
  public async dismissGroup(groupIndex: number) {
    const group = this.groups()[groupIndex];
    if (group) await this.dismiss([group]);
  }

  protected async dismissSelected(): Promise<void> {
    await this.dismiss(this.selectedGroups());
  }

  private async dismiss(dismissed: DuplicateGroup<T>[]): Promise<void> {
    if (this.busy() || dismissed.length === 0) return;
    this.busy.set(true);
    // Read now: the page can change while the request runs.
    const page = this.currentPage();
    const before = this.groups();
    const keys = new Set(dismissed.map((g) => g.groupKey));
    try {
      await this.duplicatesSvc.dismissGroups([...keys]);
      const text =
        keys.size === 1 ? 'Marked as not duplicates.' : `${formatNumber(keys.size)} pairs marked as not duplicates.`;
      this.alertSvc.showSuccess(text, {
        label: 'Undo',
        run: () => void this.undoDismiss(dismissed, before, page),
      });

      // By key, not by index: the cards may have moved while the request was running.
      const updatedGroups = this.groups().filter((g) => !keys.has(g.groupKey));
      const removed = this.groups().length - updatedGroups.length;
      this.totalGroups.update((t) => Math.max(0, t - removed));
      this.groups.set(updatedGroups);

      await this.refreshAfterResolve();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t dismiss this pair. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  /** Takes the verdict back. On the page where it was given, the groups return at their places at once. */
  private async undoDismiss(dismissed: DuplicateGroup<T>[], before: DuplicateGroup<T>[], page: number): Promise<void> {
    this.busy.set(true);
    try {
      await this.duplicatesSvc.restoreGroups(dismissed.map((g) => g.groupKey));
      this.totalGroups.update((t) => t + dismissed.length);
      if (this.currentPage() === page) {
        const returning = new Set(dismissed.map((g) => g.groupKey));
        const now = this.groups();
        const shown = new Set(now.map((g) => g.groupKey));
        const known = new Set(before.map((g) => g.groupKey));
        this.groups.set([
          ...before.filter((g) => returning.has(g.groupKey) || shown.has(g.groupKey)),
          ...now.filter((g) => !known.has(g.groupKey)),
        ]);
      }
      this.alertSvc.showSuccess(dismissed.length === 1 ? 'The pair is back.' : 'The pairs are back.');
      await this.refreshAfterResolve();
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t undo this. The records are still marked as not duplicates.'),
      );
    } finally {
      this.busy.set(false);
    }
  }

  public nextPage() {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.update((p) => p + 1);
      this.selectAllOnPage(false);
      void this.loadDuplicates();
    }
  }

  public prevPage() {
    if (this.currentPage() > 1) {
      this.currentPage.update((p) => p - 1);
      this.selectAllOnPage(false);
      void this.loadDuplicates();
    }
  }
}
