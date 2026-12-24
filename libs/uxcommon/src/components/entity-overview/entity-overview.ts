import { Component, input } from '@angular/core';
import { DatePipe } from '@angular/common';

@Component({
  selector: 'pc-entity-overview',
  imports: [DatePipe],
  template: `
    <div class="card pc-panel">
      <div class="card-body p-5 space-y-3">
        <h4 class="pc-eyebrow">{{ title() }}</h4>
        <div class="text-xs text-base-content/75 space-y-2">
          <ng-content select="[pc-overview-prefix]"></ng-content>

          @if (createdAt()) {
            <div class="flex justify-between">
              <span>Created</span>
              <span class="font-semibold">{{ createdAt() | date: 'medium' }}</span>
            </div>
          }
          @if (updatedAt()) {
            <div class="flex justify-between">
              <span>Updated</span>
              <span class="font-semibold">{{ updatedAt() | date: 'medium' }}</span>
            </div>
          }
          @if (createdBy()) {
            <div class="flex justify-between">
              <span>Created by</span>
              <span class="font-semibold">{{ createdBy() }}</span>
            </div>
          }

          <ng-content select="[pc-overview-suffix]"></ng-content>
        </div>
      </div>
    </div>
  `,
})
export class EntityOverview {
  public title = input<string>('Overview');
  public createdAt = input<any>();
  public updatedAt = input<any>();
  public createdBy = input<string | null | undefined>();
}
