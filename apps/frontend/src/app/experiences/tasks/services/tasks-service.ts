import { Service } from '@angular/core';
import {
  AddTaskType,
  ExportCsvInputType,
  ExportCsvResponseType,
  BulkUpdateTasksType,
  TASK_OPEN_FIRST_SORT,
  TaskBoardStatus,
  UpdateTaskType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import type { RouterInputs, RouterOutputs } from '../../../services/api/trpc-types';
import { localDateKey } from './task-due-date';

/** Every page that uses these requests shows the failure itself. */
const CALLER_SHOWS_FAILURE = { context: { skipErrorHandler: true } };

/** One change to a task. The date picker gives the due date as text (YYYY-MM-DD); the server reads it. */
export type TaskPatch = Omit<UpdateTaskType, 'due_at'> & { due_at?: Date | string | null };

/** The most tasks a person's page lists. */
const PERSON_TASKS_LIMIT = 200;

export interface TaskSummaryCounts {
  assignedToMe: number;
  openTotal: number;
  /** Open tasks whose due date has passed. */
  overdue: number;
  /** Open tasks past the workspace's target for finishing a task. */
  slaBreaches: number;
  unassigned: number;
}

@Service()
export class TasksService extends AbstractAPIService<'tasks', UpdateTaskType> {
  protected override readonly endpointName = 'tasks';

  public add(row: AddTaskType) {
    return this.api.tasks.add.mutate(row);
  }

  public addMany(_rows: AddTaskType[]) {
    return Promise.resolve([]);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return this.api.tasks.count.query();
  }

  /** Live count of open tasks past the working-hours SLA target — sidebar badge + count sentences (spec §4). */
  public countSlaBreaches(): Promise<number> {
    return this.api.tasks.countSlaBreaches.query();
  }

  /** The count-sentence numbers in one call. Overdue is counted from the user's own calendar date, as the list does. */
  public getSummaryCounts(): Promise<TaskSummaryCounts> {
    return this.api.tasks.getSummaryCounts.query({ today: localDateKey() }, CALLER_SHOWS_FAILURE);
  }

  public override async delete(id: string): Promise<boolean> {
    return (await this.api.tasks.delete.mutate(id, CALLER_SHOWS_FAILURE)) !== null;
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }

  public getAll(options?: getAllOptionsType, context?: { skipErrorHandler: boolean }) {
    return this.api.tasks.getAll.query(options, { signal: this.ac.signal, ...(context && { context }) }) as Promise<{
      rows: { [x: string]: unknown }[];
      count: number;
    }>;
  }

  public getAllArchived(options?: getAllOptionsType) {
    return this.api.tasks.getArchived.query(options, { signal: this.ac.signal }) as Promise<{
      rows: { [x: string]: unknown }[];
      count: number;
    }>;
  }

  /** The task page, the only caller, reports a failure itself, and only while the task is wanted. */
  public getById(id: string) {
    return this.api.tasks.getById.query(id, { context: { skipErrorHandler: true } });
  }

  /** The tasks about one person, open ones first and then by due date. Archived tasks are left out. */
  public getForPerson(personId: string, context?: { skipErrorHandler: boolean }) {
    const options = {
      limit: PERSON_TASKS_LIMIT,
      columns: ['id', 'name', 'status', 'priority', 'assigned_to', 'due_at'],
      filterModel: { person_id: { value: personId } },
      sortModel: [
        { colId: TASK_OPEN_FIRST_SORT, sort: 'asc' },
        { colId: 'due_at', sort: 'asc' },
        { colId: 'created_at', sort: 'desc' },
      ],
    } satisfies getAllOptionsType;
    return this.getAll(options, context);
  }

  public async getTags(_id: string) {
    return [];
  }

  public update(id: string, data: TaskPatch) {
    return this.api.tasks.update.mutate({ id, data }, CALLER_SHOWS_FAILURE);
  }

  /** Make one change to several tasks. `updated` leaves out those that were archived or deleted meanwhile. */
  public updateMany(ids: string[], data: BulkUpdateTasksType['data']): Promise<{ updated: number }> {
    return this.api.tasks.updateMany.mutate({ ids, data }, CALLER_SHOWS_FAILURE);
  }

  /**
   * Persist a board drag: the new per-column order (1 column same-column, 2 columns cross-column).
   * `movedId` is the card that changed column, the only one whose status is written.
   */
  public reorder(columns: Array<{ status: TaskBoardStatus; ids: string[] }>, movedId?: string) {
    return this.api.tasks.reorder.mutate({ columns, moved_id: movedId }, CALLER_SHOWS_FAILURE);
  }

  /** Persist a subtask drag: the full new top-to-bottom order of one task's subtasks. */
  public reorderSubtasks(task_id: string, ids: string[]) {
    return this.api.tasks.reorderSubtasks.mutate({ task_id, ids }, CALLER_SHOWS_FAILURE);
  }

  public import(input: RouterInputs['tasks']['import']): Promise<RouterOutputs['tasks']['import']> {
    return this.api.tasks.import.mutate(input);
  }

  public exportCsv(input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return this.api.tasks.exportCsv.mutate(input);
  }
}
