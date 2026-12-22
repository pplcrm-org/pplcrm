import { CompiledQuery } from 'kysely';
import { Client } from 'pg';
import { vi } from 'vitest';

import { BaseRepository } from '../base.repo';
import { runWithTenant } from '../tenant-context';

/** One node of a Postgres plan, as `EXPLAIN (ANALYZE, FORMAT JSON)` returns it. */
interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  'Rows Removed by Join Filter'?: number;
  Plans?: PlanNode[];
}

export interface RowsRead {
  /**
   * Rows every scan produced or discarded, plus the pairs every join compared and discarded.
   * Includes rows of specs running at the same time: Postgres may read a small table whole, once
   * per row of a page, whenever autovacuum has just analyzed it. Compare two totals with a wide
   * margin; for a fixed limit use `rowsFrom` the table the case is about.
   */
  total: number;
  /** Rows the scans of one table produced or discarded. */
  rowsFrom: (table: string) => number;
  /** How many times the plan started a scan of each table. */
  scansOf: (table: string) => number;
}

interface Statement {
  text: string;
  values: unknown[];
}

/** The SELECT statements `run` sends to Postgres, with their parameters. */
async function captureReads(run: () => Promise<unknown>): Promise<Statement[]> {
  const reads: Statement[] = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the client as `this`
  const original = Client.prototype.query as (this: Client, ...args: unknown[]) => unknown;
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    const [text, values] = args;
    if (typeof text === 'string' && /^\s*(select|with)\b/i.test(text) && !text.includes('set_config(')) {
      reads.push({ text, values: Array.isArray(values) ? values : [] });
    }
    return original.apply(this, args);
  } as never);
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return reads;
}

/**
 * How many rows Postgres reads for `run`, measured on the plans of its SELECT statements. Unlike a
 * query count this shows one statement that reads a whole workspace, or reads it once per row.
 * Unlike a duration it does not depend on the machine.
 *
 * Everything runs as the application's database role inside one workspace, so row-level security is
 * applied. That matters: its policies stop Postgres from using an index on `lower(email)` or for
 * ILIKE, and the same statement run by the table owner uses that index.
 */
export async function countRowsRead(tenantId: string, run: () => Promise<unknown>): Promise<RowsRead> {
  return runWithTenant(tenantId, async () => {
    const reads = await captureReads(run);
    if (reads.length === 0) throw new Error('countRowsRead: no SELECT statement was sent');
    let total = 0;
    const scans = new Map<string, number>();
    const rows = new Map<string, number>();
    const visit = (node: PlanNode): void => {
      const loops = node['Actual Loops'];
      if (node['Node Type'].endsWith('Scan') && node['Node Type'] !== 'Bitmap Index Scan') {
        const scanned =
          loops *
          (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Index Recheck'] ?? 0));
        total += scanned;
        const table = node['Relation Name'];
        if (table) {
          scans.set(table, (scans.get(table) ?? 0) + loops);
          rows.set(table, (rows.get(table) ?? 0) + scanned);
        }
      }
      total += loops * (node['Rows Removed by Join Filter'] ?? 0);
      node.Plans?.forEach(visit);
    };
    for (const read of reads) {
      const result = await BaseRepository.dbInstance.executeQuery<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(
        CompiledQuery.raw(`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${read.text}`, read.values),
      );
      const plan = result.rows[0]?.['QUERY PLAN'][0]?.Plan;
      if (!plan) throw new Error('countRowsRead: Postgres returned no plan');
      visit(plan);
    }
    return { total, rowsFrom: (table) => rows.get(table) ?? 0, scansOf: (table) => scans.get(table) ?? 0 };
  });
}
