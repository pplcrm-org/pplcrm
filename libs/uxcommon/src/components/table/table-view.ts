import { computed, signal, type Signal } from '@angular/core';

export type TableSortDirection = 'asc' | 'desc';
/** What a column sorts by. Text ignores case; numbers and dates go by value; nothing at all goes last. */
export type TableSortValue = string | number | Date | null | undefined;

export interface TableViewOptions<T, K extends string> {
  /** EVERY row of the list. Never one page of a longer list: the filter would hide rows without saying so. */
  rows: Signal<readonly T[]>;
  /** The texts of a row that the filter box looks in: what a person reads in the row. */
  search: (row: T) => readonly (string | null | undefined)[];
  /** The sortable columns: a key for `pcSortHeader`, and the value of a row in that column. */
  sort: Record<K, (row: T) => TableSortValue>;
}

/** The part of a view that a sortable heading needs. */
export interface TableSorter<K extends string> {
  readonly ariaSort: (key: K) => 'ascending' | 'descending' | 'none';
  readonly toggleSort: (key: K) => void;
}

/** The part of a view that the filter box and the "no match" message need. */
export interface TableFilterable {
  /** Counts the uses of `clear()`, so that the filter box can take the focus back. */
  readonly clears: Signal<number>;
  readonly clear: () => void;
  readonly filtering: Signal<boolean>;
  readonly setTyped: (text: string) => void;
  readonly shown: Signal<number>;
  readonly total: Signal<number>;
  /** The filter exactly as typed. */
  readonly typed: Signal<string>;
}

export interface TableView<T, K extends string> extends TableSorter<K>, TableFilterable {
  /** The rows to show: filtered, then sorted. */
  readonly rows: Signal<readonly T[]>;
}

/** Ignores case and accents, and puts "Ward 2" before "Ward 10". */
const TEXT_ORDER = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Lower case, without accents, with single spaces. */
function plainText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** A date becomes its time. An empty text, a missing number and an invalid date become null. */
function sortable(value: TableSortValue): string | number | null {
  const plain = value instanceof Date ? value.getTime() : value;
  if (typeof plain === 'number') return Number.isNaN(plain) ? null : plain;
  return plain?.trim() || null;
}

function compare(a: string | number, b: string | number): number {
  return typeof a === 'number' && typeof b === 'number' ? a - b : TEXT_ORDER.compare(String(a), String(b));
}

/**
 * Filtering and sorting for a `pc-table` whose rows are all in the browser. A heading sorts
 * ascending, then descending, then returns the rows to the order they came in.
 *
 * ```ts
 * protected readonly view = createTableView({
 *   rows: this.pledges,
 *   search: (p) => [p.name, p.email],
 *   sort: { donor: (p) => p.name, amount: (p) => p.amount },
 * });
 * ```
 */
export function createTableView<T, K extends string>(options: TableViewOptions<T, K>): TableView<T, K> {
  const typed = signal('');
  const clears = signal(0);
  const sort = signal<{ key: K; direction: TableSortDirection } | null>(null);

  const wanted = computed(() => plainText(typed()));

  const matching = computed(() => {
    const text = wanted();
    if (!text) return options.rows();
    return options.rows().filter((row) => options.search(row).some((part) => !!part && plainText(part).includes(text)));
  });

  const rows = computed<readonly T[]>(() => {
    const by = sort();
    if (!by) return matching();
    const valueOf = options.sort[by.key];
    const sign = by.direction === 'asc' ? 1 : -1;
    return matching()
      .map((row) => ({ row, value: sortable(valueOf(row)) }))
      .sort((a, b) => {
        if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
        return sign * compare(a.value, b.value);
      })
      .map((entry) => entry.row);
  });

  return {
    rows,
    typed: typed.asReadonly(),
    clears: clears.asReadonly(),
    filtering: computed(() => wanted().length > 0),
    shown: computed(() => matching().length),
    total: computed(() => options.rows().length),
    setTyped: (text) => typed.set(text),
    clear: () => {
      typed.set('');
      clears.update((count) => count + 1);
    },
    ariaSort: (key) => {
      const by = sort();
      if (by?.key !== key) return 'none';
      return by.direction === 'asc' ? 'ascending' : 'descending';
    },
    toggleSort: (key) =>
      sort.update((by) => {
        if (by?.key !== key) return { key, direction: 'asc' };
        return by.direction === 'asc' ? { key, direction: 'desc' } : null;
      }),
  };
}
