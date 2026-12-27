import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  output,
  signal,
  Injector,
} from '@angular/core';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { createRequestGuard } from '@uxcommon/request-guard';

import type { getAllOptionsType } from '../../../../../../../libs/common/src';

/** How long typing must stop before the server is searched. */
const SEARCH_PAUSE_MS = 250;
const SHOWN_PEOPLE = 10;

export interface PickedPerson {
  id: string;
  name: string;
}

/** A search result, with what a page that keeps its own list of people shows beside the name. */
export interface FoundPerson extends PickedPerson {
  first_name: string | null;
  last_name: string | null;
  email: string;
  mobile: string;
}

/** The name of a row of people, or the email address of someone without a name. */
export function toPickedPerson(row: Record<string, unknown>): PickedPerson & { email: string } {
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  const email = text(row['email']);
  const name = [text(row['first_name']), text(row['last_name'])].filter(Boolean).join(' ');
  return { id: String(row['id']), name: name || email || 'Unnamed person', email };
}

function toFoundPerson(row: Record<string, unknown>): FoundPerson {
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  return {
    ...toPickedPerson(row),
    first_name: text(row['first_name']) || null,
    last_name: text(row['last_name']) || null,
    mobile: text(row['mobile']),
  };
}

/**
 * The one search for a person. It chooses one person, or none (`[(person)]`).
 *
 * With `[several]="true"` the page keeps its own list: each choice is only reported (`picked`), and the box is
 * empty again for the next person. What stands between the tags is shown when a search found nobody.
 */
@Component({
  selector: 'pc-person-picker',
  host: { class: 'block' },
  imports: [Icon, UserAvatarComponent],
  template: `
    @if (person(); as chosen) {
      <div class="flex min-h-10 items-center gap-2.5 rounded-lg border border-line px-3 py-1.5 text-xs">
        <pc-user-avatar [name]="chosen.name" [size]="6" />
        <span class="min-w-0 flex-1 truncate font-medium">{{ chosen.name }}</span>
        <button
          type="button"
          class="btn btn-ghost btn-xs shrink-0"
          [attr.aria-label]="'Remove ' + chosen.name"
          (click)="clear()"
        >
          Remove
        </button>
      </div>
    } @else {
      <div class="relative">
        <input
          type="search"
          autocomplete="off"
          class="input input-bordered w-full pr-10"
          placeholder="Search by name or email"
          [id]="inputId()"
          [value]="search()"
          (input)="onSearch($any($event.target).value)"
          (keydown.enter)="$event.preventDefault()"
        />
        <pc-icon
          name="magnifying-glass"
          [size]="4"
          class="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-base-content/40"
        />
      </div>
      @if (shown().length > 0) {
        <ul class="mt-1.5 max-h-48 divide-y divide-line overflow-y-auto pc-panel text-xs">
          @for (row of shown(); track row.id) {
            <li>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-base-200"
                (click)="choose(row)"
              >
                <pc-user-avatar [name]="row.name" [size]="6" />
                <span class="flex min-w-0 flex-col">
                  <span class="truncate font-medium">{{ row.name }}</span>
                  @if (contactOf(row); as contact) {
                    <span class="truncate text-base-content/60">{{ contact }}</span>
                  }
                </span>
              </button>
            </li>
          }
        </ul>
      }
      <p class="text-xs text-base-content/65" role="status">
        @if (searching()) {
          Searching…
        } @else if (nobodyFor(); as text) {
          Nobody {{ found().length > 0 ? 'else ' : '' }}matches “{{ text }}”.
        }
      </p>
      @if (nobodyFor()) {
        <ng-content />
      }
    }
  `,
})
export class PersonPicker {
  /** The id of the search box, for the label that stands beside this. */
  public readonly inputId = input.required<string>();
  public readonly person = model<PickedPerson | null>(null);
  /** The page keeps its own list: a choice is only reported, and the box stays for the next person. */
  public readonly several = input(false);
  /** People who are not offered, for example because they are on the page already. */
  public readonly exclude = input<readonly string[]>([]);
  /** More conditions for the search, for example only people with a volunteer status. */
  public readonly only = input<Partial<getAllOptionsType>>({});
  public readonly picked = output<FoundPerson>();
  /** The text a search finished for, and '' as soon as the text changes. */
  public readonly searched = output<string>();

  private readonly persons = inject(PersonsService);
  private readonly alerts = inject(AlertService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly guard = createRequestGuard(inject(DestroyRef));
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly search = signal('');
  protected readonly searching = signal(false);
  protected readonly found = signal<FoundPerson[]>([]);
  protected readonly shown = computed(() => this.found().filter((row) => !this.exclude().includes(row.id)));
  private readonly finishedFor = signal('');
  /** The text a finished search found nobody for. */
  protected readonly nobodyFor = computed(() => (this.shown().length === 0 ? this.finishedFor() : ''));

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** Puts a text into the box, searches for it and moves the focus there. */
  public searchFor(text: string): void {
    this.person.set(null);
    this.onSearch(text);
    this.focus('input');
  }

  /** Empties the box; a search still running shows nothing any more. */
  public clearSearch(): void {
    this.onSearch('');
  }

  protected contactOf(row: FoundPerson): string {
    const contact = row.email || row.mobile;
    return contact === row.name ? '' : contact || 'No email or mobile on file';
  }

  protected onSearch(typed: string): void {
    clearTimeout(this.timer);
    this.search.set(typed);
    this.finishedFor.set('');
    this.searched.emit('');
    const isCurrent = this.guard.begin();
    const text = typed.trim().replace(/\s+/g, ' ');
    this.searching.set(text !== '');
    if (text) this.timer = setTimeout(() => void this.find(text, isCurrent), SEARCH_PAUSE_MS);
    else this.found.set([]);
  }

  private async find(text: string, isCurrent: () => boolean): Promise<void> {
    try {
      const { rows } = await this.persons.getAll({
        ...this.only(),
        startRow: 0,
        endRow: SHOWN_PEOPLE,
        // Text with a space is most likely a full name, so it is compared with names only.
        ...(text.includes(' ') ? { filterModel: { name: { op: 'contains', value: text } } } : { searchStr: text }),
      });
      if (!isCurrent()) return;
      this.found.set(rows.map(toFoundPerson));
      this.finishedFor.set(text);
      this.searched.emit(text);
    } catch (err) {
      if (!isCurrent()) return;
      this.found.set([]);
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t search your people. Try again.'));
    } finally {
      if (isCurrent()) this.searching.set(false);
    }
  }

  protected choose(found: FoundPerson): void {
    this.onSearch('');
    if (!this.several()) this.person.set({ id: found.id, name: found.name });
    this.picked.emit(found);
    this.focus(this.several() ? 'input' : 'button');
  }

  protected clear(): void {
    this.person.set(null);
    this.focus('input');
  }

  /** The control that had the focus is replaced, so the one in its place takes it. */
  private focus(control: 'button' | 'input'): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(control)?.focus(), {
      injector: this.injector,
    });
  }
}
