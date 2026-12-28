import { PageTitle } from '@uxcommon/components/page-title/page-title';
import { Component, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';
import { CanWriteDirective } from '@uxcommon/write-access';

import { keepSetup } from '../../../layout/setup-return-bar';

const VIEWS: PcTabOption[] = [
  { id: 'list', label: 'List', route: '/tasks', exact: true },
  { id: 'board', label: 'Board', route: '/tasks/board', exact: true },
];

/** The top of the task list and of the task board: the figures, the buttons, and the switch between the two. */
@Component({
  selector: 'pc-tasks-header',
  imports: [CanWriteDirective, Icon, PageTitle, RouterLink, TabBar],
  host: { class: 'flex flex-col gap-3' },
  template: `
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <h1 pcPageTitle>{{ heading() }}</h1>
        <p class="min-h-4 text-xs tabular-nums text-muted">{{ counts() }}</p>
        <ng-content />
      </div>
      <div *pcCanWrite class="flex items-center gap-2">
        <button type="button" class="btn btn-outline btn-primary btn-sm gap-1.5" (click)="openImportWizard()">
          <pc-icon name="arrow-up-tray" [size]="4"></pc-icon>
          Import
        </button>
        <a routerLink="/tasks/add" class="btn btn-primary btn-sm gap-1.5">
          <pc-icon name="plus" [size]="4"></pc-icon>
          New task
        </a>
      </div>
    </div>
    <pc-tab-bar [tabs]="views" variant="underline" label="List or board" />
  `,
})
export class TasksHeader {
  private readonly router = inject(Router);

  public readonly heading = input.required<string>();
  /** "12 open tasks · 3 overdue", or '' until the figures are there. */
  public readonly counts = input.required<string>();

  protected readonly views = VIEWS;

  protected openImportWizard(): void {
    void this.router.navigate(['/imports/new'], { queryParams: { ...keepSetup(this.router), type: 'tasks' } });
  }
}
