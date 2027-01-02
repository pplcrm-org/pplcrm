import { Component, input, model } from '@angular/core';
import { Icon } from '@icons/icon';

/**
 * Fields or text that most people do not need, behind one line that opens them: "More details", "Enter
 * address manually". The browser's own `<details>`, so it works by keyboard and "find in page" opens it.
 * It opens and closes smoothly where the browser can do that, and at once everywhere else.
 *
 * With `section` it is a titled part of a long form, drawn like `pc-section`: the label is a heading, and
 * `status` says beside it what is inside, so a closed part still tells what is set.
 */
@Component({
  selector: 'pc-disclosure',
  imports: [Icon],
  host: { '[class]': "section() ? 'block border-b border-line py-3 last:border-b-0' : 'block'" },
  template: `
    <details class="group" [open]="open()" (toggle)="onToggle($event)">
      <summary
        class="flex cursor-pointer list-none items-center gap-2 py-1 text-sm select-none"
        [class]="section() ? 'text-base-content' : 'font-medium text-muted hover:text-base-content'"
      >
        <!-- The turn is on a span: pc-icon puts its classes on two elements, which would turn it twice. -->
        <span class="transition-transform group-open:rotate-90"><pc-icon name="chevron-right" [size]="3" /></span>
        @if (section()) {
          <h2 class="shrink-0 font-semibold">{{ label() }}</h2>
          @if (status()) {
            <span class="ml-auto min-w-0 truncate text-muted">{{ status() }}</span>
          }
        } @else {
          {{ label() }}
        }
      </summary>
      <div class="pt-4"><ng-content /></div>
    </details>
  `,
  // The content is cut off only while it moves: afterwards a list of suggestions may reach past it.
  styles: `
    details {
      interpolate-size: allow-keywords;
    }
    details::details-content {
      height: 0;
      overflow: clip;
      transition:
        height 120ms ease-in,
        content-visibility 120ms allow-discrete;
    }
    details[open]::details-content {
      height: auto;
      overflow: visible;
      transition:
        height 200ms ease-out,
        content-visibility 200ms allow-discrete,
        overflow 0s 200ms allow-discrete;
    }
  `,
})
export class Disclosure {
  public readonly label = input.required<string>();
  public readonly open = model(false);
  public readonly section = input(false);
  /** A few words on what is inside, for a `section`. */
  public readonly status = input('');

  protected onToggle(event: Event): void {
    if (event.target instanceof HTMLDetailsElement) this.open.set(event.target.open);
  }
}
