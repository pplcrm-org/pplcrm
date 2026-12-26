import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { isPrivilegedRole } from '@common';
import { Notice } from '@uxcommon/components/notice/notice';

import { AuthService } from '../../auth/auth-service';

/**
 * Says that something is not in the workspace's plan, and what this user can do about it: somebody who
 * may change the plan gets the link, everybody else is told whom to ask. The text between the tags says
 * what the plan adds.
 */
@Component({
  selector: 'pc-plan-notice',
  imports: [Notice, RouterLink],
  host: { class: 'block' },
  template: `
    <pc-notice icon="lock-closed" [heading]="heading()">
      <ng-content />
      @if (!canUpgrade()) {
        <p>Ask an owner or admin of your workspace to change the plan.</p>
      }
      @if (canUpgrade()) {
        <a pcNoticeAction routerLink="/workspace/billing" class="btn btn-outline btn-primary btn-sm">See plans</a>
      }
    </pc-notice>
  `,
})
export class PlanNotice {
  /** What is not included, as a sentence: "Deliveries are part of the Movement plan." */
  public readonly heading = input.required<string>();

  private readonly auth = inject(AuthService);
  protected readonly canUpgrade = computed(() => isPrivilegedRole(this.auth.getUserSignal()()?.role));
}
