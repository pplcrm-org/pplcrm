import { BaseRepository } from '../../../lib/base.repo';

export class TaskAttachmentsRepo extends BaseRepository<'task_attachments'> {
  constructor() {
    super('task_attachments');
  }

  public getByTaskId(tenant_id: string, task_id: string) {
    return this.getManyBy('task_id', { tenant_id, value: task_id });
  }
}
