import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, type ParamMap, type Params, Router } from '@angular/router';
import { CachedPageShownService } from '@frontend/routing/cached-page-shown.service';
import { AddressParams } from '@frontend/shared/address-params.service';

import {
  type GridColumnFilter,
  type QueryBuilderGroupNode,
  type QueryBuilderNode,
  isOfferedGridFilter,
  isValuelessFilterOperator,
  queryBuilderNodeSchema,
} from '../../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';
import type { DataGrid } from '../datagrid';
import { isRecord } from '../is-record';
import { GridStoreService } from '../services/grid-store.service';

/** The names of the filters in the address: `/people?tag=Donor&tag=Host&list=12`. */
const TAG = 'tag';
const ISSUE = 'issue';
const LIST = 'list';
/** The column filters, as JSON. */
const COLUMNS = 'filter';
/** The rules of the advanced query builder, as JSON. */
const RULES = 'rules';

/** Typing in a filter box changes the filters per letter. The address waits for a pause. */
const TYPING_PAUSE_MS = 250;
/**
 * Longer filters stay out of the address, because browsers and servers refuse very long ones. They are
 * still saved in the browser, so a reload restores them.
 */
const MAX_LENGTH = 4000;

/** The rows a page is narrowed to, apart from the search text. */
interface GridFilters {
  tags: string[];
  issues: string[];
  list: string | null;
  columns: Record<string, unknown>;
  rules: QueryBuilderGroupNode;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string' && one !== '') : [];

const parseJson = (text: string | null): unknown => {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

/** A rule tree without the ids, which only the builder on screen needs. */
const withoutIds = (node: QueryBuilderNode): unknown =>
  node.kind === 'rule'
    ? { field: node.field, op: node.op, ...(isValuelessFilterOperator(node.op) ? {} : { value: node.value }) }
    : { conjunction: node.conjunction, rules: node.rules.map(withoutIds) };

/** The opposite of `withoutIds`. What it returns still has to be checked. */
const withIds = (node: unknown, id: string): unknown => {
  if (!isRecord(node)) return null;
  const rules = node['rules'];
  if (!Array.isArray(rules)) return { ...node, kind: 'rule', id };
  return { ...node, kind: 'group', id, rules: rules.map((child, i) => withIds(child, `${id}-${i}`)) };
};

const noRules = (): QueryBuilderGroupNode => ({ kind: 'group', id: 'root', conjunction: 'AND', rules: [] });

/** One text per set of filters, to tell whether the address and the page show the same. */
const keyOf = (params: Params): string => {
  const set = Object.entries(params).filter(([, value]) => value !== null);
  return set.length ? JSON.stringify(set) : '';
};

/**
 * Keeps the filters of a list page in its address, and in the browser's saved state of that page.
 *
 * One rule for every kind of filter: when the address holds any, the address decides them all, so a
 * link shows the same rows to everyone. An address without filters restores what was saved, or keeps
 * what a page held in memory still shows, and is then completed with it.
 *
 * Only a page of its own does this. A table inside another page, such as the members of a list, leaves
 * that page's address alone.
 */
@Injectable()
export class FilterAddressController {
  private readonly store = inject(GridStoreService);
  private readonly address = inject(AddressParams);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly pageShown = inject(CachedPageShownService);

  private readonly params = toSignal(this.route.queryParamMap);
  private readonly started = signal(false);
  /** The filters of the address that was last taken into account. */
  private seen = '';
  /** The filters last sent to the address, so that their arrival is not taken for a link. */
  private sent = '';
  /** `pageShown.count` when the effect last ran. */
  private shown = untracked(this.pageShown.count);

  private readonly inAddress = computed<Params>(() => this.readParams(this.params()));
  private readonly onPage = computed<Params>(() => this.toParams(this.current()));

  constructor() {
    this.store.setMoreFilters({
      read: () => (this.ownsAddress() ? this.toSaved(this.current()) : undefined),
      restore: (saved) => {
        if (this.ownsAddress() && isRecord(saved)) this.restore(saved);
      },
    });

    effect((onCleanup) => {
      if (!this.started() || !this.ownsAddress()) return;
      const shown = this.pageShown.count();
      const address = keyOf(this.inAddress());
      const page = keyOf(this.onPage());
      const moving = this.router.currentNavigation() !== null;

      // A page held in memory can be left before its last change reached the address. Back to it keeps
      // the change. A link to the same address asks for the filters of the link again.
      const followed = shown !== this.shown && untracked(() => this.lastTrigger()) !== 'popstate';
      this.shown = shown;
      if (followed || (address !== this.seen && address !== this.sent)) {
        this.seen = this.sent = address;
        if (address && address !== page) {
          untracked(() => {
            this.show(this.fromParams(this.params()));
            void this.grid.loadPage(0);
          });
          return;
        }
      }
      this.seen = address;
      if (moving || page === address) return;

      const { url } = this.router;
      const timer = setTimeout(() => this.write(url), TYPING_PAUSE_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  private get grid(): DataGrid<keyof Models, unknown> {
    return this.store.grid as unknown as DataGrid<keyof Models, unknown>;
  }

  /** Whether the table is the page, not a part of one. The router gives a page's unused inputs undefined. */
  private readonly ownsAddress = computed(
    () => this.grid.showToolbar() && !this.grid.ignoreGlobalSearch() && this.grid.listId() == null,
  );

  /** Called once, after the saved state was restored and before the first rows are asked for. */
  public start(): void {
    if (this.ownsAddress()) {
      const address = keyOf(this.inAddress());
      this.seen = this.sent = address;
      if (address) this.show(this.fromParams(this.params()));
    }
    this.started.set(true);
  }

  private lastTrigger(): string | undefined {
    return (this.router.currentNavigation() ?? this.router.lastSuccessfulNavigation())?.trigger;
  }

  private write(url: string): void {
    // A page kept in memory is not destroyed when the user leaves, so its timer can still fire.
    if (this.router.url !== url || untracked(this.router.currentNavigation) !== null) return;
    const params = untracked(this.onPage);
    this.sent = keyOf(params);
    void this.address.write(this.route, params);
  }

  // ── What the page shows ───────────────────────────────────────────────────

  private current(): GridFilters {
    const { grid } = this;
    return {
      tags: grid.selectedTags(),
      issues: grid.selectedIssues(),
      list: grid.selectedListId(),
      columns: Object.fromEntries(Object.entries(grid.filterValues()).filter(([, filter]) => !this.isBlank(filter))),
      rules: grid.hasActiveAdvancedFilters() ? grid.advFilterRoot() : noRules(),
    };
  }

  private show(filters: GridFilters): void {
    const { grid } = this;
    grid.selectedNarrowType.set(null);
    grid.selectedTags.set(filters.tags);
    grid.selectedIssues.set(filters.issues);
    grid.selectedListId.set(filters.list);
    grid.filterValues.set(filters.columns);
    grid.panelFilters.set({});
    grid.advFilterRoot.set(filters.rules);
  }

  private isBlank(filter: unknown): boolean {
    if (isRecord(filter) && isValuelessFilterOperator(String(filter['op']))) return false;
    const value = isRecord(filter) ? filter['value'] : filter;
    return Array.isArray(value) ? value.length === 0 : String(value ?? '').trim() === '';
  }

  // ── The address ───────────────────────────────────────────────────────────

  private toParams(filters: GridFilters): Params {
    const json = (value: unknown, has: boolean): string | null => (has ? JSON.stringify(value) : null);
    const params: Params = {
      [TAG]: filters.tags.length ? filters.tags : null,
      [ISSUE]: filters.issues.length ? filters.issues : null,
      [LIST]: filters.list,
      [COLUMNS]: json(filters.columns, Object.keys(filters.columns).length > 0),
      [RULES]: json(withoutIds(filters.rules), filters.rules.rules.length > 0),
    };
    return keyOf(params).length <= MAX_LENGTH ? params : this.readParams(undefined);
  }

  private readParams(map: ParamMap | undefined): Params {
    const names = (param: string): string[] | null => {
      const found = strings(map?.getAll(param));
      return found.length ? found : null;
    };
    return {
      [TAG]: names(TAG),
      [ISSUE]: names(ISSUE),
      [LIST]: map?.get(LIST) || null,
      [COLUMNS]: map?.get(COLUMNS) || null,
      [RULES]: map?.get(RULES) || null,
    };
  }

  private fromParams(map: ParamMap | undefined): GridFilters {
    return this.checked({
      tags: map?.getAll(TAG),
      issues: map?.getAll(ISSUE),
      list: map?.get(LIST),
      columns: parseJson(map?.get(COLUMNS) ?? null),
      rules: parseJson(map?.get(RULES) ?? null),
    });
  }

  // ── The browser's saved state ─────────────────────────────────────────────

  /** The kinds the store does not save itself. */
  private toSaved(filters: GridFilters): Record<string, unknown> {
    return {
      tags: filters.tags,
      issues: filters.issues,
      list: filters.list,
      rules: filters.rules.rules.length ? withoutIds(filters.rules) : null,
    };
  }

  /** The store has already restored the column filters. */
  private restore(saved: Record<string, unknown>): void {
    const { tags, issues, list, rules } = this.checked(saved);
    const { grid } = this;
    grid.selectedTags.set(tags);
    grid.selectedIssues.set(issues);
    grid.selectedListId.set(list);
    grid.advFilterRoot.set(rules);
  }

  /** Only what this page offers. Neither an address nor an old saved state can be trusted to fit. */
  private checked(raw: Record<string, unknown>): GridFilters {
    const { grid } = this;
    const list = raw['list'];
    return {
      tags: grid.showTagFilter() ? strings(raw['tags']) : [],
      issues: grid.showIssueFilter() ? strings(raw['issues']) : [],
      list: grid.showListFilter() && typeof list === 'string' && /^\d+$/.test(list) ? list : null,
      columns: grid.allowFilter() && isRecord(raw['columns']) ? this.store.usableFilters(raw['columns']) : {},
      rules: grid.showQueryBuilder() ? this.checkedRules(raw['rules']) : noRules(),
    };
  }

  /** All the rules or none: leaving one out would show other rows than the ones asked for. */
  private checkedRules(raw: unknown): QueryBuilderGroupNode {
    const parsed = queryBuilderNodeSchema.safeParse(withIds(raw, 'root'));
    if (!parsed.success || parsed.data.kind !== 'group' || !this.offersRules(parsed.data)) return noRules();
    return parsed.data;
  }

  private offersRules(node: QueryBuilderNode): boolean {
    if (node.kind === 'group') return node.rules.every((child) => this.offersRules(child));
    if (!this.grid.colDefs().some((column) => column.field === node.field)) return false;
    if (this.grid.filterFields() === null) return true;
    const declared = this.grid.declaredFilter(node.field, 'rules');
    const filter: GridColumnFilter = { op: node.op, value: node.value };
    return declared !== null && isOfferedGridFilter(declared, filter);
  }
}
