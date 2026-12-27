import type { Kysely, KyselyPlugin, RootOperationNode } from 'kysely';
import { sql, TableNode, WhereNode } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/** The tables from which the recurring jobs read the workspaces to visit, and the column with the workspace. */
const WORKSPACE_COLUMN: Readonly<Record<string, string>> = {
  boundary_sets: 'tenant_id',
  tenants: 'id',
};

/**
 * The database as a recurring job would see it if only these workspaces existed.
 *
 * Such a job visits every workspace. Spec files share one database and run at the same time, so an unlimited
 * run would also work on the workspaces of the other files. This limits the queries that choose which
 * workspaces to visit; every other statement is passed on unchanged.
 */
export function onlyWorkspaces(db: Kysely<Models>, tenantIds: readonly string[]): Kysely<Models> {
  const limit = (node: RootOperationNode): RootOperationNode => {
    if (node.kind !== 'SelectQueryNode') return node;
    const from = node.from?.froms[0];
    const table = from && TableNode.is(from) ? from.table.identifier.name : '';
    const column = WORKSPACE_COLUMN[table];
    if (column === undefined) return node;
    const chosen = sql`${sql.ref(`${table}.${column}`)} in (${sql.join(tenantIds)})`.toOperationNode();
    const where = node.where ? WhereNode.cloneWithOperation(node.where, 'And', chosen) : WhereNode.create(chosen);
    return { ...node, where };
  };
  const plugin: KyselyPlugin = {
    transformQuery: ({ node }) => limit(node),
    transformResult: ({ result }) => Promise.resolve(result),
  };
  return db.withPlugin(plugin);
}
