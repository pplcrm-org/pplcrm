import { TRPCError } from '@trpc/server';
import { BaseController } from '../../lib/base.controller';
import { PersonConnectionsRepo, type ConnectionEndpoints } from './repositories/person-connections.repo';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import type { AddConnectionType } from '../../../../../../libs/common/src';
import type { OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';

export class PersonConnectionsController extends BaseController<'person_connections', PersonConnectionsRepo> {
  constructor() {
    super(new PersonConnectionsRepo());
  }

  public getForPerson(person_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getForPerson({ tenant_id: auth.tenant_id, person_id });
  }

  public countForPerson(person_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().countForPerson({ tenant_id: auth.tenant_id, person_id });
  }

  public async addConnection(person_id: string, data: AddConnectionType, auth: IAuthKeyPayload) {
    const existing = await this.getRepo().findExisting({
      tenant_id: auth.tenant_id,
      from_person_id: person_id,
      to_person_id: data.to_person_id,
      relation_type: data.relation_type,
    });

    if (existing) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'A connection of this type already exists between these contacts.',
      });
    }

    const row = {
      tenant_id: auth.tenant_id,
      from_person_id: person_id,
      to_person_id: data.to_person_id,
      relation_type: data.relation_type,
      custom_label: data.custom_label ?? null,
      is_mutual: data.is_mutual ?? false,
      notes: data.notes ?? null,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    } as OperationDataType<'person_connections', 'insert'>;

    const result = await this.add(row);

    await this.logConnectionActivity('assign', { ...data, from_person_id: person_id }, auth);

    return result;
  }

  public async removeConnection(id: string, auth: IAuthKeyPayload) {
    const connection = await this.getRepo().findEndpoints({ tenant_id: auth.tenant_id, id });

    if (!connection) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'We couldn’t find that connection. It may have been removed already.',
      });
    }

    await this.delete(auth.tenant_id, id, auth.user_id);

    await this.logConnectionActivity('unassign', connection, auth);

    return { success: true };
  }

  /**
   * Write that a connection was added to (`assign`) or removed from (`unassign`) a person to that
   * person's activity log. A failure is logged and not thrown: the connection is saved already.
   */
  private async logConnectionActivity(
    activity: 'assign' | 'unassign',
    connection: ConnectionEndpoints,
    auth: IAuthKeyPayload,
  ): Promise<void> {
    const person_id = String(connection.from_person_id);
    const to_person_id = String(connection.to_person_id);
    try {
      const names = await this.getRepo().findPersonNames({ tenant_id: auth.tenant_id, ids: [person_id, to_person_id] });
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity,
        entity: 'persons',
        entity_id: person_id,
        quantity: 1,
        metadata: {
          entity_label: names.get(person_id) ?? null,
          relation_type: connection.relation_type,
          to_person_id,
          to_person_name: names.get(to_person_id) ?? null,
        },
      });
    } catch (e) {
      logger.error({ err: e, activity }, 'Failed to log connection activity');
    }
  }
}
