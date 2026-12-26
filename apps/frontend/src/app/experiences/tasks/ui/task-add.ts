import { Component, ElementRef, type OnInit, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TASK_BOARD_STATUSES } from '@common';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';

import { toPickedPerson } from '../../../shared/components/person-picker/person-picker';
import { PersonsService } from '../../persons/services/persons-service';
import { dueDateKey } from '../services/task-due-date';
import { TASK_PRIORITIES } from '../services/task-filters';
import { TaskDraft } from './task-draft';
import { TaskFields } from './task-fields';

/** The New task page. The window of a person's page and of an email is `pc-new-task-dialog`. */
@Component({
  selector: 'pc-task-add',
  imports: [DetailHeader, TaskFields],
  providers: [TaskDraft],
  templateUrl: './task-add.html',
})
export class TaskAddComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alertSvc = inject(AlertService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly persons = inject(PersonsService);

  protected readonly draft = inject(TaskDraft);
  protected readonly payload = this.draft.payload;
  protected readonly form = this.draft.form;
  protected readonly crumbs = [{ label: 'Tasks', route: '/tasks' }, { label: 'New task' }];

  /** Asks before this page, or the tab, is left with a task half written. */
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload, this.draft.changedOutsideForm);

  public ngOnInit(): void {
    this.startFromCopy();
    void this.draft.loadChoices();
    void this.loadPersonInAddress();
  }

  /** `/tasks/add?team_id=…` starts a task for that team, and "Duplicate" on a task starts with its values. */
  private startFromCopy(): void {
    const copied: Record<string, unknown> | undefined = window.history.state?.cloneData;
    const text = (key: string): string => (copied?.[key] == null ? '' : String(copied[key]));
    const due = copied?.['due_at'];
    this.draft.begin({
      name: text('name') && `${text('name')} (copy)`,
      details: text('details'),
      status: TASK_BOARD_STATUSES.find((status) => status === copied?.['status']) ?? 'todo',
      priority: TASK_PRIORITIES.find((priority) => priority === copied?.['priority']) ?? 'medium',
      due_at: typeof due === 'string' || due instanceof Date ? dueDateKey(due) : '',
      assigned_to: text('assigned_to'),
      team_id: text('team_id') || (this.route.snapshot.queryParamMap.get('team_id') ?? ''),
    });
  }

  /** `/tasks/add?person_id=…` starts a task about that person. */
  private async loadPersonInAddress(): Promise<void> {
    const id = this.route.snapshot.queryParamMap.get('person_id');
    if (!id) return;
    try {
      const row = await this.persons.getById(id, { skipErrorHandler: true });
      if (row) this.draft.startWithPerson(toPickedPerson({ ...row, id }));
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t load the person this task is about. Search for them below.'),
      );
    }
  }

  public canDeactivate(): Promise<boolean> {
    return this.unsavedChanges.confirmDiscardIfDirty(this.payload().name || 'this new task', () =>
      // A no-op `done`: the router is already leaving, so the save must not navigate as well.
      this.submit(() => undefined),
    );
  }

  /** @returns whether the task was created. */
  protected async submit(done?: (() => void) | Event): Promise<boolean> {
    if (done instanceof Event) done.preventDefault();
    const created = await this.draft.save();
    if (!created) {
      if (this.form().invalid()) focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    if (typeof done === 'function') done();
    // The list flashes the new task.
    else await this.router.navigate(['../'], { relativeTo: this.route, state: { flashId: created.id } });
    return true;
  }
}
