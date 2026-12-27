import { NgTemplateOutlet } from '@angular/common';
import { Component, TemplateRef, contentChild, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { UserAvatarComponent } from '../user-avatar/user-avatar';

export interface PeopleListRow {
  id: string;
  /** What the row is called: the person's name, or their email address when they have none. */
  name: string;
  /** One quiet line under the name, usually the email address. */
  detail?: string | null;
}

/**
 * The one list of people inside another record: household members, a company's people, a team's volunteers.
 * Each row opens the person. A row's extra (a role, a Remove button) goes into
 * `<ng-template #rowExtra let-person>…</ng-template>` and stands at the right.
 */
@Component({
  selector: 'pc-people-list',
  imports: [NgTemplateOutlet, RouterLink, UserAvatarComponent],
  host: { class: 'block' },
  template: `
    <ul class="flex flex-col">
      @for (person of people(); track person.id) {
        <li class="flex items-center gap-2">
          <a
            [routerLink]="['/people', person.id]"
            class="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2.5 no-underline transition-colors hover:bg-base-200/60"
          >
            <pc-user-avatar [name]="person.name" [size]="9" aria-hidden="true" />
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-sm font-semibold text-base-content">{{ person.name }}</span>
              @if (person.detail && person.detail !== person.name) {
                <span class="truncate text-xs text-base-content/65">{{ person.detail }}</span>
              }
            </span>
          </a>
          @if (rowExtra(); as extra) {
            <span class="shrink-0">
              <ng-container [ngTemplateOutlet]="extra" [ngTemplateOutletContext]="{ $implicit: person }" />
            </span>
          }
        </li>
      }
    </ul>
  `,
})
export class PeopleList {
  public readonly people = input.required<readonly PeopleListRow[]>();
  protected readonly rowExtra = contentChild<TemplateRef<{ $implicit: PeopleListRow }>>('rowExtra');
}
