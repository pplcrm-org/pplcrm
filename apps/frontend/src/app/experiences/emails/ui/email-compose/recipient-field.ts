import { Component, DestroyRef, ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { createRequestGuard } from '@uxcommon/request-guard';

import { completeLastAddress, lastAddress, splitAddresses } from '../../services/address-list';
import { EmailsService } from '../../services/emails-service';

/** How long typing must pause before suggestions are asked for. */
const SEARCH_PAUSE_MS = 250;
const MIN_SEARCH_LENGTH = 2;
const SHOWN_PEOPLE = 6;

interface Suggestion {
  email: string;
  name: string;
}

let nextFieldId = 0;

/**
 * One address row of the compose window (To, Cc or Bcc). While an address is typed it suggests the
 * people of the workspace whose name or address begins with it. Addresses that belong to nobody in the
 * workspace can be typed as before, separated by commas or semicolons.
 */
@Component({
  selector: 'pc-recipient-field',
  host: { class: 'relative block min-w-0' },
  template: `
    <input
      #field
      type="text"
      class="input-pplcrm w-full"
      role="combobox"
      autocomplete="off"
      autocapitalize="none"
      spellcheck="false"
      aria-autocomplete="list"
      [id]="inputId()"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="open() ? listId : null"
      [attr.aria-activedescendant]="open() && active() >= 0 ? optionId(active()) : null"
      [attr.aria-invalid]="invalid() ? 'true' : null"
      [value]="value()"
      (input)="onInput(field.value)"
      (keydown)="onKeydown($event)"
      (blur)="close()"
    />
    @if (open()) {
      <ul
        role="listbox"
        aria-label="People"
        class="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-box border border-base-300 bg-base-100 py-1 text-xs shadow"
        [id]="listId"
      >
        @for (person of suggestions(); track person.email; let i = $index) {
          <!-- mousedown would take the focus out of the field and close the list before the click. -->
          <li
            role="option"
            class="flex min-h-11 cursor-pointer items-center gap-2 px-3 py-1.5 sm:min-h-0"
            [id]="optionId(i)"
            [attr.aria-selected]="i === active()"
            [class.bg-primary/10]="i === active()"
            (mousedown)="$event.preventDefault()"
            (mousemove)="active.set(i)"
            (click)="choose(person)"
          >
            @if (person.name) {
              <span class="shrink-0 font-medium">{{ person.name }}&ngsp;</span>
            }
            <span class="truncate text-base-content/70">{{ person.email }}</span>
          </li>
        }
      </ul>
    }
  `,
})
export class RecipientField {
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly emails = inject(EmailsService);
  private readonly searches = createRequestGuard();
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly listId = `pc-recipient-options-${nextFieldId++}`;
  protected readonly active = signal(-1);
  protected readonly suggestions = signal<Suggestion[]>([]);
  protected readonly open = computed(() => this.suggestions().length > 0);

  /** For the `for` of the label beside this field. */
  public readonly inputId = input.required<string>();
  public readonly invalid = input(false);
  public readonly value = input.required<string>();
  /** Every change the user makes, by typing or by choosing a person. */
  public readonly valueChange = output<string>();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.close());
  }

  public focus(): void {
    this.field().nativeElement.focus();
  }

  protected optionId(index: number): string {
    return `${this.listId}-${index}`;
  }

  protected onInput(text: string): void {
    this.valueChange.emit(text);
    const typed = lastAddress(text);
    clearTimeout(this.timer);
    const isCurrent = this.searches.begin();
    if (typed.length < MIN_SEARCH_LENGTH) {
      this.show([]);
      return;
    }
    this.timer = setTimeout(() => void this.search(typed, isCurrent), SEARCH_PAUSE_MS);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (!this.open()) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const count = this.suggestions().length;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.active.update((i) => (i < 0 && step < 0 ? count - 1 : (i + step + count) % count));
        return;
      }
      case 'Enter':
      case 'Tab': {
        const person = this.suggestions()[this.active()];
        if (!person) return;
        event.preventDefault();
        this.choose(person);
        return;
      }
      case 'Escape':
        // Closes the list only.
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return;
    }
  }

  protected choose(person: Suggestion): void {
    this.close();
    this.valueChange.emit(completeLastAddress(this.value(), person.email));
  }

  /** Closes the list and gives up on a search that is due or running. */
  protected close(): void {
    clearTimeout(this.timer);
    this.searches.begin();
    this.show([]);
  }

  private show(suggestions: Suggestion[]): void {
    this.active.set(-1);
    this.suggestions.set(suggestions);
  }

  private async search(typed: string, isCurrent: () => boolean): Promise<void> {
    try {
      const found = await this.emails.suggestRecipients(typed);
      if (!isCurrent()) return;
      const seen = new Set(splitAddresses(this.value()).map((address) => address.toLowerCase()));
      const fresh = found.filter(({ email }) => {
        // Two people can share one address; it is offered once.
        const key = email.toLowerCase();
        return !seen.has(key) && seen.add(key);
      });
      this.show(fresh.slice(0, SHOWN_PEOPLE));
    } catch {
      // Suggestions are a help only: the address can still be typed in full.
      if (isCurrent()) this.show([]);
    }
  }
}
