import { Location } from '@angular/common';
import { Service, signal, debounced, effect, inject } from '@angular/core';

/** How long typing must pause, in ms, before a search or a typed column filter is sent. */
export const SEARCH_TYPING_PAUSE_MS = 300;

@Service()
export class SearchService {
  // Source raw search term
  private readonly _rawSearch = signal<string>('');

  private readonly _typedText = signal<string>('');
  /** The search as the user typed it, for the search box. Empty when no search is applied. */
  public readonly typedText = this._typedText.asReadonly();

  /**
   * How many mounted DataGrids are consuming the term right now. The navbar reads
   * this to decide what ⌘K means on the current page: a grid is listening → the box
   * filters it; no grid → the box would be a dead input, so ⌘K opens the command
   * palette instead. Grids register in ngOnInit and unregister in ngOnDestroy.
   *
   * Tracked by ELEMENT, not by counter: grid pages are kept alive by the route-reuse strategy,
   * which detaches them without ever running ngOnDestroy, so a counter never came back down and
   * ⌘K stayed captured by a grid that was no longer on screen for the rest of the session
   * (REVIEW7 D4). A detached component's element has `isConnected === false`, so checking at
   * ask-time answers for the page actually showing; the Set keeps at most one entry per live
   * grid instance and the reuse cache is capped at five, so the sweep is a handful of elements.
   */
  private readonly gridConsumers = new Set<Element>();

  public hasGridConsumer(): boolean {
    for (const el of this.gridConsumers) {
      if (el.isConnected) return true;
    }
    return false;
  }

  public registerGridConsumer(el: Element): void {
    this.gridConsumers.add(el);
  }

  public unregisterGridConsumer(el: Element): void {
    this.gridConsumers.delete(el);
  }

  // Native debounced signal
  private readonly _debouncedSearch = debounced(() => this._rawSearch(), SEARCH_TYPING_PAUSE_MS);

  public readonly searchSignal = signal<string>('');

  constructor() {
    // Keep public searchSignal in sync with native debounced signal
    effect(() => {
      const val = this._debouncedSearch.value();
      if (val !== undefined) {
        this.searchSignal.set(val);
      }
    });
  }

  private readonly location = inject(Location);

  /** The address, without its query, of the page the search was typed on. */
  private searchedPage: string | null = null;

  /** The search of a list while the page of one of its records shows a list of its own. */
  private outerSearch: { page: string; text: string } | null = null;

  /**
   * A list that uses the search is on screen. Each list has its own search, so one typed on another
   * list is cleared. One typed on this list is kept, also after opening a record and coming back.
   */
  public showList(): void {
    const page = this.currentPage();
    if (this.searchedPage === page) return;

    const text = this._typedText();
    const outer = this.searchedPage !== null && text ? { page: this.searchedPage, text } : this.outerSearch;
    if (this.searchedPage !== null) this.clearSearch();
    this.outerSearch = outer && page.startsWith(`${outer.page}/`) ? outer : null;
    if (outer?.page === page) this.doSearchImmediate(outer.text);
  }

  private currentPage(): string {
    return this.location.path().split(/[?#]/)[0] ?? '';
  }

  public clearSearch(): void {
    this.searchedPage = null;
    this._typedText.set('');
    if (this._rawSearch() !== '') {
      this._rawSearch.set('');
      this.searchSignal.set('');
    }
  }

  public doSearch(value: string): void {
    this.searchedPage = this.currentPage();
    this._typedText.set(value);
    const norm = this.normalize(value);
    if (norm !== this._rawSearch()) {
      this._rawSearch.set(norm);
    }
  }

  public getFilterText(): string {
    return this.searchSignal();
  }

  public doSearchImmediate(value: string): void {
    this.searchedPage = this.currentPage();
    this._typedText.set(value);
    const norm = this.normalize(value);
    if (norm !== this._rawSearch()) {
      this._rawSearch.set(norm);
    }
    if (norm !== this.searchSignal()) {
      this.searchSignal.set(norm);
    }
  }

  // Simple normalization to avoid redraws caused by cosmetic changes
  private normalize(v: string): string {
    return String(v ?? '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }
}
