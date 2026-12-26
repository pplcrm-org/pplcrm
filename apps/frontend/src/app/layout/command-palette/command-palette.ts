import type { ElementRef } from '@angular/core';
import { Component, computed, effect, inject, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { TASK_OPEN_FIRST_SORT } from '@common';
import { Icon } from '@icons/icon';
import { createModalDialog } from '@uxcommon/components/modal-shell/modal-dialog';

import type { CommandAction } from '../../services/command-palette.service';
import { CommandPaletteService } from '../../services/command-palette.service';
import { CompaniesService } from '../../experiences/companies/services/companies-service';
import { HouseholdsService } from '../../experiences/households/services/households-service';
import { ListsService } from '../../experiences/lists/services/lists-service';
import { PersonsService } from '../../experiences/persons/services/persons-service';
import { TasksService } from '../../experiences/tasks/services/tasks-service';
import { SearchService } from '../../services/api/search-service';
import { MOD_KEY_LABEL, SHIFT_KEY_LABEL } from '../../shared/platform-keys';

type RecordKind = 'Person' | 'Household' | 'Company' | 'Task' | 'List';

/** One record that matches what was typed. */
interface RecordHit {
  id: string;
  label: string;
  sublabel?: string | null;
}

interface RecordSource {
  kind: RecordKind;
  icon: CommandAction['icon'];
  /** The address of the records; the id is added to it. */
  path: string;
  limit: number;
  find: (query: string) => Promise<RecordHit[]>;
}

type RecordHits = Partial<Record<RecordKind, RecordHit[]>>;

type SearchHelp = typeof import('@common/help').searchHelp;

interface HelpHit {
  id: string;
  title: string;
  summary: string;
}

type ResultKind = 'Action' | RecordKind | 'Help' | 'Search';

interface PaletteResult {
  /** Names the row whatever its position: rows that arrive later can move it. */
  key: string;
  kind: ResultKind;
  label: string;
  sublabel?: string | null;
  icon: CommandAction['icon'];
  run: () => void;
}

/**
 * Always send an explicit window. Historically a bare `limit` field was IGNORED by
 * `resolvePageWindow` (fixed since — it now honours `limit`), so each keystroke's search was
 * returning up to 5,000 full grid rows to be sliced client-side (REVIEW7 D1). The
 * `startRow`/`endRow` pair remains the primary paging contract. More rows are asked for than are
 * shown, so that an exact match can be put first.
 */
const SEARCH_WINDOW = { startRow: 0, endRow: 10, limit: 10 } as const;

/** One character matches nearly everything and costs a whole-table scan server-side. */
const MIN_QUERY_LENGTH = 2;
const HELP_LIMIT = 3;
const SEARCH_DEBOUNCE_MS = 180;

/** An exact match first, then names that start with the query, then the rest. */
function matchRank(label: string, query: string): number {
  const [name, text] = [label.toLowerCase(), query.toLowerCase()];
  if (name === text) return 0;
  return name.startsWith(text) ? 1 : 2;
}

type Row = Record<string, unknown>;

/** The given columns of a row, joined, without the empty ones; null when all are empty. */
function joined(row: Row, columns: readonly string[], separator = ' '): string | null {
  const parts = columns.map((column) => String(row[column] ?? '').trim()).filter(Boolean);
  return parts.length > 0 ? parts.join(separator) : null;
}

function toHits(
  result: { rows?: unknown } | null | undefined,
  toHit: (row: Row) => Omit<RecordHit, 'id'>,
): RecordHit[] {
  // Rows are plain objects from tRPC; treat them as records to read the columns that were asked for.
  const rows = (result?.rows ?? []) as readonly Row[];
  return rows.map((row) => ({ id: String(row['id']), ...toHit(row) }));
}

/**
 * Command palette (⌘⇧K). Centered overlay: filtered actions always, plus matching records, help
 * articles and a "filter People" hand-off when a query is present. Enter runs the highlighted result; esc/backdrop
 * closes. Rendered once in the shell, on the browser's own modal dialog.
 */
@Component({
  selector: 'pc-command-palette',
  imports: [Icon],
  templateUrl: './command-palette.html',
  host: {
    '(window:keydown)': 'onWindowKey($event)',
  },
})
export class CommandPalette {
  private readonly palette = inject(CommandPaletteService);
  private readonly persons = inject(PersonsService);
  private readonly households = inject(HouseholdsService);
  private readonly companies = inject(CompaniesService);
  private readonly tasks = inject(TasksService);
  private readonly lists = inject(ListsService);
  private readonly router = inject(Router);
  private readonly searchSvc = inject(SearchService);

  protected readonly isOpen = this.palette.isOpen;

  /** Footer key caps, worded for the platform the browser reports. */
  protected readonly modKey = MOD_KEY_LABEL;
  protected readonly shiftKey = SHIFT_KEY_LABEL;

  /** Empty again each time the palette opens or closes. */
  protected readonly query = linkedSignal({ source: this.isOpen, computation: () => '' });
  /** The row chosen with the arrow keys or the mouse; null while the user has chosen none. */
  private readonly chosenKey = linkedSignal<boolean, string | null>({ source: this.isOpen, computation: () => null });
  /** The highlighted row, which Enter opens: the chosen one, otherwise the first. */
  protected readonly activeIndex = computed(() => {
    const key = this.chosenKey();
    return Math.max(
      0,
      this.results().findIndex((r) => r.key === key),
    );
  });
  private readonly recordHits = signal<RecordHits>({});

  private readonly sources: readonly RecordSource[] = [
    {
      kind: 'Person',
      icon: 'user-circle',
      path: '/people',
      limit: 4,
      find: async (searchStr) =>
        toHits(
          await this.persons.getAll({
            searchStr,
            ...SEARCH_WINDOW,
            columns: [
              'id',
              'first_name',
              'last_name',
              'email',
              'mobile',
              'home_phone',
              'street_num',
              'street1',
              'city',
            ],
          }),
          // Two people can have the same name: what is known about each tells them apart.
          (row) => ({
            label: joined(row, ['first_name', 'last_name']) ?? 'Unnamed',
            sublabel:
              [
                joined(row, ['email']),
                joined(row, ['mobile']) ?? joined(row, ['home_phone']),
                joined({ ...row, street: joined(row, ['street_num', 'street1']) }, ['street', 'city'], ', '),
              ]
                .filter(Boolean)
                .join(' · ') || null,
          }),
        ),
    },
    {
      kind: 'Household',
      icon: 'house-modern',
      path: '/households',
      limit: 3,
      find: async (searchStr) =>
        toHits(
          await this.households.getAll({
            searchStr,
            ...SEARCH_WINDOW,
            columns: ['id', 'street_num', 'street1', 'city'],
          }),
          (row) => ({
            label: joined(row, ['street_num', 'street1']) ?? 'No address',
            sublabel: joined(row, ['city']),
          }),
        ),
    },
    {
      kind: 'Company',
      icon: 'briefcase',
      path: '/companies',
      limit: 3,
      find: async (searchStr) =>
        toHits(
          await this.companies.getAll({ searchStr, ...SEARCH_WINDOW, columns: ['id', 'name', 'website'] }),
          (row) => ({ label: joined(row, ['name']) ?? 'Unnamed company', sublabel: joined(row, ['website']) }),
        ),
    },
    {
      kind: 'Task',
      icon: 'task',
      path: '/tasks',
      limit: 3,
      find: async (searchStr) =>
        toHits(
          await this.tasks.getAll({
            searchStr,
            ...SEARCH_WINDOW,
            columns: ['id', 'name', 'status', 'person_name'],
            sortModel: [{ colId: TASK_OPEN_FIRST_SORT, sort: 'asc' }],
          }),
          (row) => ({
            label: joined(row, ['name']) ?? '(no name)',
            sublabel:
              [row['status'] === 'done' ? 'Done' : null, joined(row, ['person_name'])].filter(Boolean).join(' · ') ||
              null,
          }),
        ),
    },
    {
      kind: 'List',
      icon: 'queue-list',
      path: '/lists',
      limit: 3,
      find: async (searchStr) =>
        toHits(await this.lists.getAll({ searchStr, ...SEARCH_WINDOW }, { skipErrorHandler: true }), (row) => ({
          label: joined(row, ['name']) ?? 'Unnamed list',
          sublabel: joined(row, ['description']),
        })),
    },
  ];

  private readonly dlgRef = viewChild<ElementRef<HTMLDialogElement>>('dlg');
  protected readonly modal = createModalDialog({
    element: () => this.dlgRef()?.nativeElement,
    canDismiss: () => true,
    hasUnsavedWork: () => false,
    close: () => this.close(),
  });
  protected readonly listId = 'pc-command-palette-results';
  private fetchTimer?: ReturnType<typeof setTimeout>;
  private fetchToken = 0;

  protected readonly filteredActions = computed<PaletteResult[]>(() => {
    const q = this.query().trim().toLowerCase();
    const actions = this.palette.actions();
    const matched = q ? actions.filter((a) => `${a.label} ${a.keywords ?? ''}`.toLowerCase().includes(q)) : actions;
    return matched.map((a) => ({
      key: `action:${a.id}`,
      kind: 'Action',
      label: a.label,
      icon: a.icon,
      run: () => this.runAndClose(a.run),
    }));
  });

  /** Undefined until the first search: the articles are downloaded then, not with the app. */
  private readonly searchHelp = signal<SearchHelp | undefined>(undefined);

  private readonly helpHits = computed<HelpHit[]>(() => {
    const q = this.query().trim();
    const searchHelp = this.searchHelp();
    if (!q || !searchHelp) return [];
    return searchHelp(q)
      .slice(0, HELP_LIMIT)
      .map((r) => ({ id: r.article.id, title: r.article.title, summary: r.article.summary }));
  });

  protected readonly results = computed<PaletteResult[]>(() => {
    const q = this.query().trim();
    const rows: PaletteResult[] = [...this.filteredActions()];
    if (q) {
      const hits = this.recordHits();
      for (const { kind, icon, path, limit } of this.sources) {
        const found = [...(hits[kind] ?? [])].sort((a, b) => matchRank(a.label, q) - matchRank(b.label, q));
        for (const hit of found.slice(0, limit)) {
          rows.push({
            key: `${kind}:${hit.id}`,
            kind,
            label: hit.label,
            sublabel: hit.sublabel,
            icon,
            run: () => this.runAndClose(() => void this.router.navigateByUrl(`${path}/${hit.id}`)),
          });
        }
      }
      for (const a of this.helpHits()) {
        rows.push({
          key: `help:${a.id}`,
          kind: 'Help',
          label: a.title,
          sublabel: a.summary,
          icon: 'question-mark-circle',
          run: () => this.runAndClose(() => void this.router.navigateByUrl(`/help/${a.id}`)),
        });
      }
      rows.push({
        key: 'search',
        kind: 'Search',
        label: `Filter People by "${q}"`,
        icon: 'magnifying-glass',
        run: () => this.runAndClose(() => this.filterPeople(q)),
      });
    }
    // Whatever has exactly the typed name comes first; the rest keeps its order.
    const isExact = (row: PaletteResult) => matchRank(row.label, q) === 0;
    return q ? [...rows.filter(isExact), ...rows.filter((row) => !isExact(row))] : rows;
  });

  constructor() {
    // Showing the dialog also puts the focus in the search box.
    effect(() => {
      if (this.dlgRef()) this.modal.show();
      else this.modal.returnFocus();
    });

    // The first search downloads the help articles; their matches appear once they arrive.
    effect(() => {
      if (this.query().trim() && !untracked(this.searchHelp)) void this.loadHelpSearch();
    });

    // Debounced record search while the palette is open and a query is present; closing drops the hits.
    effect(() => {
      const open = this.isOpen();
      const q = this.query().trim();
      if (this.fetchTimer) {
        clearTimeout(this.fetchTimer);
      }
      // Before the check below: a short query must also drop the answer for the longer one before it.
      const token = ++this.fetchToken;
      if (!open || q.length < MIN_QUERY_LENGTH) {
        this.recordHits.set({});
        return;
      }
      this.fetchTimer = setTimeout(() => {
        for (const source of this.sources) void this.fetchRecords(source, q, token);
      }, SEARCH_DEBOUNCE_MS);
    });
  }

  protected onWindowKey(event: KeyboardEvent): void {
    const isCtrlOrCmd = event.ctrlKey || event.metaKey;
    const isK = event.key?.toLowerCase() === 'k';
    if (isCtrlOrCmd && event.shiftKey && isK) {
      event.preventDefault();
      this.palette.toggle();
    }
  }

  protected onInputKey(event: KeyboardEvent): void {
    const count = this.results().length;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (count) this.moveTo((this.activeIndex() + 1) % count);
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (count) this.moveTo((this.activeIndex() - 1 + count) % count);
        break;
      case 'Enter': {
        event.preventDefault();
        this.select(this.activeIndex());
        break;
      }
      case 'Escape':
        event.preventDefault();
        this.palette.close();
        break;
      default:
        break;
    }
  }

  /** The arrow keys can move past the visible part of the list. */
  private moveTo(index: number): void {
    this.choose(index);
    const row = this.dlgRef()?.nativeElement.querySelector(`#${this.optionId(index)}`);
    if (row && 'scrollIntoView' in row) row.scrollIntoView({ block: 'nearest' });
  }

  protected onInput(value: string): void {
    this.query.set(value);
    this.chosenKey.set(null);
  }

  protected optionId(index: number): string {
    return `${this.listId}-${index}`;
  }

  /** The browser closed the dialog by itself. */
  protected onNativeClose(): void {
    if (this.isOpen()) this.palette.close();
  }

  protected choose(index: number): void {
    this.chosenKey.set(this.results()[index]?.key ?? null);
  }

  protected select(index: number): void {
    this.results()[index]?.run();
  }

  protected close(): void {
    this.palette.close();
  }

  private async loadHelpSearch(): Promise<void> {
    try {
      const { searchHelp } = await import('@common/help');
      this.searchHelp.set(searchHelp);
    } catch {
      // Offline, or the file is gone after a deploy. The other results still work, and the next
      // change to the query tries again.
    }
  }

  private async fetchRecords(source: RecordSource, q: string, token: number): Promise<void> {
    let found: RecordHit[] = [];
    try {
      found = await source.find(q);
    } catch {
      // The other kinds of record are still found.
    }
    // Otherwise a newer query took over.
    if (token === this.fetchToken) this.recordHits.update((hits) => ({ ...hits, [source.kind]: found }));
  }

  private filterPeople(q: string): void {
    void this.router.navigateByUrl('/people').then(() => this.searchSvc.doSearchImmediate(q));
  }

  /** Closed first, so that the focus is back on the page before the action opens a dialog of its own. */
  private runAndClose(run: () => void): void {
    this.dlgRef()?.nativeElement.close?.();
    this.palette.close();
    run();
  }
}
