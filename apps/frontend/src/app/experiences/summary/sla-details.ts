import type { RouterOutputs } from '../../services/api/trpc-types';
import { Component, computed, input, model, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { Table } from '@uxcommon/components/table/table';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';

/**
 * What is known about a list's first page. No rows means "nothing is overdue" only once it is
 * `loaded`; before that, or after a failure, the list says nothing about response times.
 */
export type SlaListState = 'loading' | 'loaded' | 'failed';

@Component({
  selector: 'pc-sla-details',
  imports: [EmptyState, LoadFailed, LoadMore, RouterLink, TabBar, Table],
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

  protected readonly tabs = computed<PcTabOption[]>(() => [
    { id: 'emails', label: 'Conversations', badge: this.totalEmailBreaches() },
    { id: 'tasks', label: 'Tasks', badge: this.totalTaskBreaches() },
  ]);
}
