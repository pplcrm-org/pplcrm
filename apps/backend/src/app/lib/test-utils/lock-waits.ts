import { type Transaction, sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../base.repo';

const LOCK_POLL_MS = 25;
const LOCK_POLLS = 400;

/**
 * Resolves once `count` connections wait, directly or behind one another, for the transaction `holder`.
 * Spec files run at the same time on one database, so a lock that another file waits for must not count.
 */
export async function waitForBlockedConnections(count: number, holder: Transaction<Models>): Promise<void> {
  const own = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(holder);
  const holderPid = own.rows[0]?.pid ?? 0;
  for (let poll = 0; poll < LOCK_POLLS; poll += 1) {
    const { rows } = await sql<{ blocked: number }>`
      WITH RECURSIVE waiting(pid) AS (
        SELECT ${holderPid}::int
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN waiting ON waiting.pid = ANY (pg_blocking_pids(a.pid))
      )
      SELECT count(*)::int - 1 AS blocked FROM waiting`.execute(BaseRepository.dbInstance);
    if ((rows[0]?.blocked ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error(`Fewer than ${count} connections waited for the transaction`);
}
