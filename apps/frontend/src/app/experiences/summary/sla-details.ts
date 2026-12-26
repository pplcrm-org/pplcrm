import type { RouterOutputs } from '../../services/api/trpc-types';
import { Component, input, model, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';

/**
 * What is known about a list's first page. No rows means "nothing is overdue" only once it is
 * `loaded`; before that, or after a failure, the list says nothing about response times.
 */
export type SlaListState = 'loading' | 'loaded' | 'failed';

@Component({
  selector: 'pc-sla-details',
  standalone: true,
  imports: [Icon, RouterLink],
  templateUrl: './sla-details.html',
})
export class SlaDetails {
  public readonly breachedEmails = input.required<RouterOutputs['dashboard']['getBreachedEmails']['items']>();
  public readonly breachedTasks = input.required<RouterOutputs['dashboard']['getBreachedTasks']['items']>();
  public readonly emailSlaHours = input<number>(24);
  public readonly taskSlaHours = input<number>(24);

  public readonly totalEmailBreaches = input<number>(0);
  public readonly totalTaskBreaches = input<number>(0);
  public readonly hasMoreEmails = input<boolean>(false);
  public readonly hasMoreTasks = input<boolean>(false);
  public readonly isLoadingEmails = input<boolean>(false);
  public readonly isLoadingTasks = input<boolean>(false);

  public readonly emailsState = input<SlaListState>('loading');
  public readonly tasksState = input<SlaListState>('loading');

  public readonly retryEmails = output<void>();
  public readonly retryTasks = output<void>();
  public readonly loadMoreEmails = output<void>();
  public readonly loadMoreTasks = output<void>();

  public readonly activeTab = model<'emails' | 'tasks'>('emails');
}
