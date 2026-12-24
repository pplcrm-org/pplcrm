import type { ElementRef } from '@angular/core';
import { Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Icon } from '@icons/icon';
import { createModalDialog } from '@uxcommon/components/modal-shell/modal-dialog';

import type { CommandAction } from '../../services/command-palette.service';
import { CommandPaletteService } from '../../services/command-palette.service';
import { HouseholdsService } from '../../experiences/households/services/households-service';
import { PersonsService } from '../../experiences/persons/services/persons-service';
import { SearchService } from '../../services/api/search-service';
import { MOD_KEY_LABEL, SHIFT_KEY_LABEL } from '../../shared/platform-keys';

interface PersonHit {
  id: string;
  name: string;
  email: string | null;
}

interface HouseholdHit {
  id: string;
  address: string;
  city: string | null;
}

type SearchHelp = typeof import('@common/help').searchHelp;

interface HelpHit {
  id: string;
  title: string;
  summary: string;
}

type ResultKind = 'Action' | 'Person' | 'Household' | 'Help' | 'Search';

interface PaletteResult {
  /** Names the row whatever its position: rows that arrive later can move it. */
  key: string;
  kind: ResultKind;
  label: string;
  sublabel?: string | null;
  icon: CommandAction['icon'];
  run: () => void;
}

const PEOPLE_LIMIT = 4;
const HOUSEHOLDS_LIMIT = 4;

/**
 * Always send an explicit window. Historically a bare `limit` field was IGNORED by
 * `resolvePageWindow` (fixed since — it now honours `limit`), so each keystroke's search was
 * returning up to 5,000 full grid rows to be sliced to 4 client-side (REVIEW7 D1). The
 * `startRow`/`endRow` pair remains the primary paging contract.
 */
const SEARCH_WINDOW = { startRow: 0, endRow: PEOPLE_LIMIT } as const;

/** One character matches nearly everything and costs a whole-table scan server-side. */
const MIN_QUERY_LENGTH = 2;
const HELP_LIMIT = 3;
const PEOPLE_DEBOUNCE_MS = 180;

/**
 * Command palette (⌘⇧K). Centered overlay: filtered actions always, plus matching people and a
 * "filter People" hand-off when a query is present. Enter runs the highlighted result; esc/backdrop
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
  private readonly router = inject(Router);
  private readonly searchSvc = inject(SearchService);

  protected readonly isOpen = this.palette.isOpen;

  /** Footer key caps, worded for the platform the browser reports. */
  protected readonly modKey = MOD_KEY_LABEL;
  protected readonly shiftKey = SHIFT_KEY_LABEL;

  protected readonly query = signal('');
  /** The row chosen with the arrow keys or the mouse; null while the user has chosen none. */
  private readonly chosenKey = signal<string | null>(null);
  /** The highlighted row, which Enter opens: the chosen one, otherwise the first. */
  protected readonly activeIndex = computed(() => {
    const key = this.chosenKey();
    return Math.max(
      0,
      this.results().findIndex((r) => r.key === key),
    );
  });
  private readonly people = signal<PersonHit[]>([]);
  private readonly householdHits = signal<HouseholdHit[]>([]);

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
      for (const p of this.people()) {
        rows.push({
          key: `person:${p.id}`,
          kind: 'Person',
          label: p.name,
          sublabel: p.email,
          icon: 'user-circle',
          run: () => this.runAndClose(() => void this.router.navigateByUrl(`/people/${p.id}`)),
        });
      }
      for (const h of this.householdHits()) {
        rows.push({
          key: `household:${h.id}`,
          kind: 'Household',
          label: h.address,
          sublabel: h.city,
          icon: 'house-modern',
          run: () => this.runAndClose(() => void this.router.navigateByUrl(`/households/${h.id}`)),
        });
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
    return rows;
  });

  constructor() {
    // Showing the dialog also puts the focus in the search box.
    effect(() => {
      if (this.dlgRef()) this.modal.show();
      else this.modal.returnFocus();
    });

    // Reset everything on close.
    effect(() => {
      if (!this.isOpen()) {
        this.query.set('');
        this.people.set([]);
        this.householdHits.set([]);
        this.chosenKey.set(null);
      }
    });

    // The first search downloads the help articles; their matches appear once they arrive.
    effect(() => {
      if (this.query().trim() && !untracked(this.searchHelp)) void this.loadHelpSearch();
    });

    // Debounced people search while the palette is open and a query is present.
    effect(() => {
      const open = this.isOpen();
      const q = this.query().trim();
      if (this.fetchTimer) {
        clearTimeout(this.fetchTimer);
      }
      // Before the check below: a short query must also drop the answer for the longer one before it.
      const token = ++this.fetchToken;
      if (!open || q.length < MIN_QUERY_LENGTH) {
        this.people.set([]);
        this.householdHits.set([]);
        return;
      }
      this.fetchTimer = setTimeout(() => {
        void this.fetchPeople(q, token);
        void this.fetchHouseholds(q, token);
      }, PEOPLE_DEBOUNCE_MS);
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

  private async fetchPeople(q: string, token: number): Promise<void> {
    try {
      const res = await this.persons.getAll({
        searchStr: q,
        ...SEARCH_WINDOW,
        columns: ['id', 'first_name', 'last_name', 'email'],
      });
      if (token !== this.fetchToken) return; // a newer query superseded this one
      // Rows are plain objects from tRPC; treat them as records to read the fields we asked for.
      const raw = (res?.rows ?? []) as ReadonlyArray<Record<string, unknown>>;
      const rows = raw.slice(0, PEOPLE_LIMIT).map((r) => ({
        id: String(r['id']),
        name: [r['first_name'], r['last_name']].filter(Boolean).join(' ').trim() || 'Unnamed',
        email: typeof r['email'] === 'string' ? r['email'] : null,
      }));
      this.people.set(rows);
    } catch {
      if (token === this.fetchToken) this.people.set([]);
    }
  }

  private async fetchHouseholds(q: string, token: number): Promise<void> {
    try {
      const res = await this.households.getAll({
        searchStr: q,
        ...SEARCH_WINDOW,
        columns: ['id', 'street_num', 'street1', 'city'],
      });
      if (token !== this.fetchToken) return; // a newer query superseded this one
      const raw = (res?.rows ?? []) as ReadonlyArray<Record<string, unknown>>;
      const rows = raw.slice(0, HOUSEHOLDS_LIMIT).map((r) => ({
        id: String(r['id']),
        address: [r['street_num'], r['street1']].filter(Boolean).join(' ').trim() || 'No address',
        city: typeof r['city'] === 'string' && r['city'] ? r['city'] : null,
      }));
      this.householdHits.set(rows);
    } catch {
      if (token === this.fetchToken) this.householdHits.set([]);
    }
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
