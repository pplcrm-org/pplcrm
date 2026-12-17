import type {
  Kysely,
  KyselyPlugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  RootOperationNode,
} from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../base.repo';

export type QueryKind = 'select' | 'insert' | 'update' | 'delete' | 'other';

export interface CountedStatement {
  kind: QueryKind;
  /** Primary table of the statement, when it can be read from the query tree. */
  table: string | undefined;
}

export interface QueryCounts {
  total: number;
  byKind: Record<QueryKind, number>;
  statements: CountedStatement[];
}

const KIND_BY_NODE: Record<string, QueryKind> = {
  SelectQueryNode: 'select',
  InsertQueryNode: 'insert',
  UpdateQueryNode: 'update',
  DeleteQueryNode: 'delete',
};

/** Pulls a table name out of the first FROM / INTO / UPDATE target, ignoring aliases. */
function tableOf(node: RootOperationNode): string | undefined {
  const n = node as unknown as Record<string, unknown>;
  const target = (n['into'] ?? n['table'] ?? (n['from'] as { froms?: unknown[] } | undefined)?.froms?.[0]) as unknown;
  const path = JSON.stringify(target ?? null);
  return /"name":"([a-z_0-9]+)"/.exec(path)?.[1];
}

/** Kysely plugin that records every query tree it is shown; it never changes one. */
class CountingPlugin implements KyselyPlugin {
  public readonly statements: CountedStatement[] = [];

  public transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    this.statements.push({ kind: KIND_BY_NODE[args.node.kind] ?? 'other', table: tableOf(args.node) });
    return args.node;
  }

  public transformResult(args: PluginTransformResultArgs): Promise<PluginTransformResultArgs['result']> {
    return Promise.resolve(args.result);
  }
}

/** Returns `db` with a counting plugin attached, for code that was handed an explicit connection. */
export function withCounter(db: Kysely<Models>): { db: Kysely<Models>; statements: CountedStatement[] } {
  const plugin = new CountingPlugin();
  return { db: db.withPlugin(plugin), statements: plugin.statements };
}

/**
 * Counts the statements sent to Postgres while `run` executes, however the repository reaches the
 * shared connection (`dbInstance`, the instance `db` getter, or the private static `_db` that
 * `getSelect`/`getInsert` use). The shared handle is temporarily swapped for a plugin-wrapped copy
 * and restored in `finally`. Transactions started from the wrapped handle (`db.transaction()`,
 * `startTransaction()`) inherit the plugin, so their queries are counted too; BEGIN/COMMIT are not
 * counted. Code given a transaction that was opened BEFORE this call needs `withCounter(trx)`.
 */
export async function countQueries(run: () => Promise<unknown>): Promise<QueryCounts> {
  const holder = BaseRepository as unknown as { _db: Kysely<Models> };
  const original = holder._db;
  const { db, statements } = withCounter(original);
  holder._db = db;
  try {
    await run();
  } finally {
    holder._db = original;
  }
  const byKind: Record<QueryKind, number> = { select: 0, insert: 0, update: 0, delete: 0, other: 0 };
  for (const s of statements) byKind[s.kind] += 1;
  return { total: statements.length, byKind, statements };
}
