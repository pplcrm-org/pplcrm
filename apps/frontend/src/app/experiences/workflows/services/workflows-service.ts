import { Service } from '@angular/core';
import {
  AddWorkflowType,
  UpdateWorkflowType,
  WorkflowTestEmailType,
  getAllOptionsType,
  ExportCsvInputType,
  ExportCsvResponseType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import type { SequenceStepPayload } from '../models/automations.model';

type RequestContext = {
  skipErrorHandler: boolean;
};

@Service()
export class WorkflowsService extends AbstractAPIService<'workflows', UpdateWorkflowType> {
  protected override readonly endpointName = 'workflows';

  public exportCsv(_input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return Promise.reject(new Error('Export CSV is not supported for workflows.'));
  }

  public add(row: AddWorkflowType) {
    return this.api.workflows.create.mutate(row);
  }

  public addMany(_rows: AddWorkflowType[]) {
    return Promise.resolve([]);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return this.api.workflows.count.query();
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }

  public async getAll(options?: getAllOptionsType) {
    const result = await this.api.workflows.getAllWithCounts.query(options, { signal: this.ac.signal });
    const rows = (result?.rows ?? []).map((row) => this.normalize(row));
    const count = result?.count != null ? Number(result.count) : rows.length;
    return { rows, count };
  }

  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }

  /** `context` here and below: `{ skipErrorHandler: true }` for a page that shows a failure itself. */
  public async getById(id: string, context?: RequestContext) {
    const record = context
      ? await this.api.workflows.getById.query(id, { context })
      : await this.api.workflows.getById.query(id);
    return record && this.normalize(record);
  }

  // Spec §16 list (/automations) — enriched rows (recipe data + RUNS 30D + LAST RUN) + summary.
  public async list(context?: RequestContext) {
    return this.api.workflows.list.query(undefined, { signal: this.ac.signal, context });
  }

  // Spec §16 STATUS toggle — pause/resume an automation.
  public async setStatus(id: string, status: 'active' | 'paused') {
    return this.api.workflows.setStatus.mutate({ id, status });
  }

  // Spec §16 RECENT RUNS — the last executed steps for one automation.
  public async getRuns(workflowId: string, limit?: number, context?: RequestContext) {
    return this.api.workflows.getRuns.query({ workflowId, limit }, context && { context });
  }

  public async getSteps(id: string, context?: RequestContext) {
    return this.api.workflows.getSteps.query(id, context && { context });
  }

  /**
   * Replaces the automation's step list. The server refuses an empty list for an automation that
   * has steps unless `confirmRemoveAll` is set, so set it only when the caller read the stored
   * steps and the user removed every one of them.
   */
  public async saveSteps(workflowId: string, steps: SequenceStepPayload[], options?: { confirmRemoveAll?: boolean }) {
    return this.api.workflows.saveSteps.mutate(
      options?.confirmRemoveAll === true ? { workflowId, steps, confirm_remove_all: true } : { workflowId, steps },
    );
  }

  /** Creates an automation and its steps together: if either is refused, nothing is created. */
  public async addWithSteps(workflow: AddWorkflowType, steps: SequenceStepPayload[]) {
    return this.api.workflows.addWithSteps.mutate({ workflow, steps });
  }

  /** Saves the settings and the step list together. `confirmRemoveAll` is as for `saveSteps`. */
  public async updateWithSteps(
    workflowId: string,
    workflow: UpdateWorkflowType,
    steps: SequenceStepPayload[],
    options?: { confirmRemoveAll?: boolean },
  ) {
    return this.api.workflows.updateWithSteps.mutate({
      workflowId,
      workflow,
      steps,
      ...(options?.confirmRemoveAll === true ? { confirm_remove_all: true } : {}),
    });
  }

  /** One page of the contacts in an automation, newest first. The server answers at most one page. */
  public async getEnrollments(workflowId: string, options?: getAllOptionsType, context?: RequestContext) {
    return this.api.workflows.getEnrollments.query({ workflowId, options }, context && { context });
  }

  /** How many contacts an automation has in all, and how many of them are active. */
  public getEnrollmentCounts(workflowId: string, context?: RequestContext): Promise<{ total: number; active: number }> {
    return this.api.workflows.getEnrollmentCounts.query(workflowId, context && { context });
  }

  public async enrollPerson(workflowId: string, personId: string) {
    return this.api.workflows.enrollPerson.mutate({ workflowId, personId });
  }

  public async cancelEnrollment(enrollmentId: string) {
    return this.api.workflows.cancelEnrollment.mutate({ enrollmentId });
  }

  /** Sends the email of one step to the signed-in user. The page shows a failure itself. */
  public sendTestEmail(email: WorkflowTestEmailType) {
    return this.api.newsletters.sendAutomationTest.mutate(email, { context: { skipErrorHandler: true } });
  }

  public async getTags(_id: string) {
    return [];
  }

  public update(id: string, data: UpdateWorkflowType) {
    return this.api.workflows.update.mutate({ id, data });
  }

  private normalize<R extends object>(record: R) {
    const row = { ...record } as Record<string, unknown>;
    return {
      ...record,
      id: String(row['id']),
      created_at: row['created_at'] ? new Date(row['created_at'] as string | Date) : new Date(),
      updated_at: row['updated_at'] ? new Date(row['updated_at'] as string | Date) : new Date(),
    };
  }
}
