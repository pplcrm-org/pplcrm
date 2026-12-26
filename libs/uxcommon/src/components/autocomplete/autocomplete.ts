import { Component, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { createRequestGuard } from '@uxcommon/request-guard';

/** How long typing must pause before suggestions are asked for. */
const FILTER_PAUSE_MS = 250;
/** How long the list stays after focus has left, so that a click on a suggestion still lands. */
const HIDE_DELAY_MS = 200;

@Component({
  selector: 'pc-autocomplete',
  template: ` <div
      class="input w-full flex h-auto min-h-10 flex-wrap items-center gap-1.5 py-1.5 cursor-text"
      (click)="focusInput()"
    >
      <ng-content></ng-content>
      <input
        [attr.aria-label]="ariaLabel() || placeholder()"
        #inputEl
        type="text"
        class="grow basis-0 min-w-0 border-none bg-transparent p-0 focus:outline-none"
        [placeholder]="placeholder()"
        (keyup)="onKey($event)"
        (keydown)="onKeyDown($event)"
        (input)="onInput($event)"
        (focus)="showAutoCompleteList()"
        (blur)="onFocusLeft($event)"
      />
    </div>
    @if (matches().length && !hideAutoComplete()) {
      <ul class="mt-1.5 w-full rounded-box border border-base-300 bg-base-100 py-1 text-xs">
        @for (match of matches(); track match) {
          <li>
            <button
              type="button"
              class="w-full cursor-pointer px-4 py-1.5 text-left hover:bg-base-200 focus-visible:-outline-offset-2!"
              (click)="pick(match, $event)"
              (blur)="onFocusLeft($event)"
            >
              {{ match.charAt(0).toUpperCase() + match.slice(1) }}
            </button>
          </li>
        }
      </ul>
    }`,
})
export class AutoComplete {
  protected readonly matches = signal<string[]>([]);

  protected hideAutoComplete = signal(true);

  public readonly valueChange = output<string>();

  /** Emitted when Backspace is pressed while the text field is empty — lets the host pop the last chip. */
  public readonly backspaceEmpty = output<void>();

  public filterSvc = input<TFILTER | null>(null);
  public readonly inputRef = viewChild.required<ElementRef<HTMLInputElement>>('inputEl');

  /** The name of the text field. The placeholder is used without it. */
  public readonly ariaLabel = input<string>();
  public placeholder = input('');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Every change of the text starts a new search, so an answer for an earlier text is dropped. */
  private readonly searches = createRequestGuard();
  private filterTimer?: ReturnType<typeof setTimeout>;
  private hideTimer?: ReturnType<typeof setTimeout>;

  protected onInput(event: Event) {
    const target = event.target as HTMLInputElement;
    const key = target.value;
    const isCurrent = this.startSearch();
    this.filterTimer = setTimeout(() => void this.loadMatches(key, isCurrent), FILTER_PAUSE_MS);
  }

  /** Cancels the search that is due and gives up on the one that is running. */
  private startSearch(): () => boolean {
    clearTimeout(this.filterTimer);
    return this.searches.begin();
  }

  private async loadMatches(key: string, isCurrent: () => boolean): Promise<void> {
    const filterSvc = this.filterSvc();
    if (!filterSvc || !key.length) {
      this.matches.set([]);
      return;
    }
    const matches = await filterSvc.filter(key);
    if (isCurrent()) this.matches.set(matches);
  }

  /** Close the list only when focus leaves the component: Tab goes from the field into the matches. */
  protected onFocusLeft(event: FocusEvent | null) {
    const next = event?.relatedTarget;
    if (next instanceof Node && this.host.nativeElement.contains(next)) return;
    this.hideAutoCompleteList();
  }

  protected pick(match: string, event: MouseEvent) {
    this.reset(match);
    // `detail` is 0 for a key press. The button is about to disappear, so put focus back in the field.
    if (event.detail === 0) this.focusInput();
  }

  protected hideAutoCompleteList() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hideAutoComplete.set(true), HIDE_DELAY_MS);
  }

  protected onKey(event: KeyboardEvent) {
    const target = event.target as HTMLInputElement;
    if (event.key === 'Enter' || event.key === ',') {
      this.reset(target.value);
    }
  }

  protected onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLInputElement;
    if (event.key === 'Backspace' && target.value.length === 0) {
      this.backspaceEmpty.emit();
    }
  }

  protected focusInput() {
    this.inputRef()?.nativeElement.focus();
  }

  protected reset(key: string) {
    this.startSearch();
    this.valueChange.emit(key);
    this.matches.set([]);
    if (this.inputRef()?.nativeElement) {
      this.inputRef().nativeElement.value = '';
    }
  }

  protected showAutoCompleteList() {
    clearTimeout(this.hideTimer);
    this.hideAutoComplete.set(false);
  }
}

type TFILTER = {
  filter: (arg0: string) => Promise<string[]>;
};
