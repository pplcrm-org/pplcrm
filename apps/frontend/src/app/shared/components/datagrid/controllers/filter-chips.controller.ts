import { Injectable, inject } from '@angular/core';
import { SearchService } from '@frontend/services/api/search-service';
import type { DataGrid, GridFilterChip } from '../datagrid';
import { isRecord } from '../is-record';
import type { GridFiltersInForce } from '../types';
import { GridStoreService } from '../services/grid-store.service';
import {
  GRID_FILTER_OPERATORS,
  type GridFilterField,
  type GridFilterMenu,
  QueryBuilderGroupNode,
  gridFilterField,
  isOfferedGridFilter,
  isValuelessFilterOperator,
} from '../../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';

@Injectable()
export class FilterChipsController {
  private readonly store = inject(GridStoreService);
  private readonly searchSvc = inject(SearchService);

  private get grid(): DataGrid<keyof Models, unknown> {
    return this.store.grid as unknown as DataGrid<keyof Models, unknown>;
  }

  public removeFilterChip(chip: GridFilterChip): void {
    switch (chip.kind) {
      case 'narrow':
        this.grid.selectNarrowType(null);
        break;
      case 'tag':
        // One chip represents all OR-ed tags — clear them together.
        this.grid.clearTagsFilter();
        break;
      case 'issue':
        this.grid.clearIssuesFilter();
        break;
      case 'list':
        this.grid.clearListFilter();
        break;
      case 'column':
        this.grid.clearHeaderFilter(chip.key);
        break;
      case 'advanced':
        this.grid.clearAdvancedFilter();
        break;
      case 'search':
        this.searchSvc.clearSearch();
        break;
      default: {
        const _exhaustive: never = chip.kind;
        void _exhaustive;
      }
    }
  }

  /** Reset every filter domain at once, then reload from the first page. */
  public clearAllFilters(): void {
    this.grid.selectedNarrowType.set(null);
    this.grid.selectedTags.set([]);
    this.grid.selectedIssues.set([]);
    this.grid.selectedListId.set(null);
    this.grid.filterValues.set({});
    this.grid.panelFilters.set({});
    this.searchSvc.clearSearch();
    this.store?.requestPersist();
    if (this.grid.hasActiveAdvancedFilters()) {
      // clearAdvancedFilter triggers its own refresh.
      this.grid.clearAdvancedFilter();
    } else {
      void this.grid.loadPage(0);
    }
  }

  /** Every filter in force, in the words of its chip where it is not a condition on a column. */
  public filtersInForce(): GridFiltersInForce {
    const { grid } = this;
    const columns = Object.entries(grid.buildFilterModel()).flatMap(([field, filter]) =>
      isRecord(filter)
        ? [{ field, label: grid.columnLabelFor(field), op: String(filter['op']), value: filter['value'] }]
        : [],
    );
    return {
      tags: grid.selectedTags(),
      issues: grid.selectedIssues(),
      columns,
      rules: grid.buildAdvancedFilterModel() ?? null,
      withoutRule: grid
        .filterChips()
        .flatMap(({ kind, label }) => (kind === 'search' || kind === 'list' ? [label] : [])),
    };
  }

  /**
   * The chip text of a filter on a column the page declares in `filterFields`: the menu's own words
   * for the operator and the value ("does not contain Ottawa"). Null for other grids.
   */
  public describeDeclaredFilter(field: string, filter: unknown): string | null {
    const declared = this.declaredFilter(field, 'columns');
    if (!declared || !isRecord(filter)) return null;
    const op = String(filter['op'] ?? 'contains');
    const value = String(filter['value'] ?? '');
    const words = GRID_FILTER_OPERATORS[declared.kind].find((offered) => offered.value === op)?.label ?? op;
    if (isValuelessFilterOperator(op)) return words;
    return `${words} ${declared.choices?.find((choice) => choice.value === value)?.label ?? value}`;
  }

  // ── Which columns can be filtered ─────────────────────────────────────────
  /** How this page filters a column, or null when it does not offer it or declares no columns. */
  public declaredFilter(field: string, menu: GridFilterMenu): GridFilterField | null {
    const declared = this.grid.filterFields();
    return declared ? gridFilterField(declared, field, menu) : null;
  }

  /** Whether a menu offers this column. A page that declares no columns offers them all. */
  public offersFilter(field: string, menu: GridFilterMenu): boolean {
    return this.grid.filterFields() === null || this.declaredFilter(field, menu) !== null;
  }

  /** Whether a filter is complete enough to send. On other grids any value will do. */
  public isUsableFilter(field: string, op: string, value: string): boolean {
    const declared = this.declaredFilter(field, 'columns');
    if (declared) return isOfferedGridFilter(declared, { op, value });
    return isValuelessFilterOperator(op) || value !== '';
  }

  /** The column header menu's select on a page with declared columns: one value, or any. */
  public onHeaderFilterChoice(field: string, value: string): void {
    if (!value) return this.grid.clearHeaderFilter(field);
    this.grid.filterValues.set({ ...this.grid.filterValues(), [field]: { op: 'equals', value } });
    void this.grid.loadPage(0);
    this.store?.requestPersist();
  }

  /** The rule builder's filter as the server reads it. */
  public buildAdvancedFilterModel(): QueryBuilderGroupNode | undefined {
    return this.grid.advFilter.buildModel((field) => this.declaredFilter(field, 'rules')?.kind === 'text');
  }

  /** Human-readable value text for a column-filter chip, from the stored `{op,value}` /
   * array / plain-string shapes. Returns '' when the filter carries nothing to show. */
  public describeFilterValue(value: unknown): string {
    if (value === undefined || value === null) return '';
    if (Array.isArray(value)) return value.length ? value.join(', ') : '';
    if (typeof value === 'object' && 'value' in value) {
      const rec = value as { op?: unknown; value?: unknown };
      const op = String(rec.op ?? 'contains');
      if (op === 'isEmpty') return 'is empty';
      if (op === 'isNotEmpty') return 'is not empty';
      const v = rec.value;
      if (Array.isArray(v)) return v.length ? v.join(', ') : '';
      const s = v == null ? '' : String(v);
      return s;
    }
    return String(value);
  }

  /** Choose the Add-filter field. The operator and value start again: they may not suit it. */
  public selectAddFilterField(field: string): void {
    this.grid.addFilterField.set(field);
    this.grid.addFilterOp.set(this.grid.filterOperatorsFor(field)[0]?.value ?? 'contains');
    this.grid.addFilterValue.set('');
  }

  /** Commit the Add-filter pill selection as a column chip, then reload from page 1. */
  public applyAddFilter(): void {
    if (!this.grid.addFilterReady()) return;
    const field = this.grid.addFilterField();
    const op = this.grid.addFilterOp();
    const needsValue = this.grid.addFilterNeedsValue();
    const value = this.grid.addFilterValue().trim();
    const next = { ...this.grid.filterValues() };
    next[field] = { op, value: needsValue ? value : '' };
    this.grid.filterValues.set(next);
    this.grid.addFilterField.set('');
    this.grid.addFilterOp.set('contains');
    this.grid.addFilterValue.set('');
    void this.grid.loadPage(0);
    this.store?.requestPersist();
  }

  public isColFiltered(field: string): boolean {
    const fv = this.grid.filterValues();
    const val = fv[field];
    if (Array.isArray(val)) {
      return val.length > 0;
    }
    return val !== undefined && val !== null && val !== '';
  }
}
