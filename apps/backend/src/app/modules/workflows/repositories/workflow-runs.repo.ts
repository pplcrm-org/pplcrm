import type { Selectable } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

type WorkflowRunRow = Selectable<Models['workflow_runs']>;
type PersonRow = Selectable<Models['persons']>;

/** One executed step of an automation, with the name of the person it ran for. */
export type WorkflowRunWithPerson = Pick<
  WorkflowRunRow,
  | 'id'
  | 'workflow_id'
  | 'person_id'
  | 'step_number'
  | 'step_kind'
  | 'status'
  | 'error'
  | 'opened_at'
  | 'clicked_at'
  | 'created_at'
> & {
  person_first_name: PersonRow['first_name'] | null;
  person_last_name: PersonRow['last_name'] | null;
};

/** The record of executed automation steps (`workflow_runs`). */
export class WorkflowRunsRepo extends BaseRepository<'workflow_runs'> {
  constructor() {
    super('workflow_runs');
  }

  /** The newest runs of one workflow, newest first, with the person's name. */
  public findRecentRunsWithPerson(input: {
    tenant_id: string;
    workflow_id: string;
    limit: number;
  }): Promise<WorkflowRunWithPerson[]> {
    return (
      this.db
        .selectFrom('workflow_runs')
        .leftJoin('persons', 'persons.id', 'workflow_runs.person_id')
        .select([
          'workflow_runs.id',
          'workflow_runs.workflow_id',
          'workflow_runs.person_id',
          'workflow_runs.step_number',
          'workflow_runs.step_kind',
          'workflow_runs.status',
          'workflow_runs.error',
          'workflow_runs.opened_at',
          'workflow_runs.clicked_at',
          'workflow_runs.created_at',
          'persons.first_name as person_first_name',
          'persons.last_name as person_last_name',
        ])
        .where('workflow_runs.tenant_id', '=', input.tenant_id)
        .where('workflow_runs.workflow_id', '=', input.workflow_id)
        .orderBy('workflow_runs.created_at', 'desc')
        // Steps that run in one go share one time.
        .orderBy('workflow_runs.id', 'desc')
        .limit(input.limit)
        .execute()
    );
  }

  /** The number of runs each of the given workflows has had since a point in time. */
  public countRunsPerWorkflowSince(input: {
    tenant_id: string;
    workflow_ids: string[];
    since: Date;
  }): Promise<(Pick<WorkflowRunRow, 'workflow_id'> & { runs: string })[]> {
    return this.db
      .selectFrom('workflow_runs')
      .select((eb) => ['workflow_id', eb.fn.countAll<string>().as('runs')])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', 'in', input.workflow_ids)
      .where('created_at', '>=', input.since)
      .groupBy('workflow_id')
      .execute();
  }

  /** The newest run of each of the given workflows, looking no further back than `since`. */
  public findLatestRunPerWorkflowSince(input: {
    tenant_id: string;
    workflow_ids: string[];
    since: Date;
  }): Promise<Pick<WorkflowRunRow, 'workflow_id' | 'status' | 'step_number' | 'step_kind' | 'error' | 'created_at'>[]> {
    return this.db
      .selectFrom('workflow_runs')
      .distinctOn('workflow_id')
      .select(['workflow_id', 'status', 'step_number', 'step_kind', 'error', 'created_at'])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', 'in', input.workflow_ids)
      .where('created_at', '>=', input.since)
      .orderBy('workflow_id')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
  }
}
