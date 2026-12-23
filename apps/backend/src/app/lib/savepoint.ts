import { sql, type Transaction } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Run `work` inside a savepoint of an open transaction. When it fails, only its own writes are undone
 * and the transaction stays usable; the error is thrown on to the caller. `name` must be a constant.
 */
export async function inSavepoint(trx: Transaction<Models>, name: string, work: () => Promise<void>): Promise<void> {
  await sql`SAVEPOINT ${sql.raw(name)}`.execute(trx);
  try {
    await work();
  } catch (err: unknown) {
    await sql`ROLLBACK TO SAVEPOINT ${sql.raw(name)}`.execute(trx);
    await sql`RELEASE SAVEPOINT ${sql.raw(name)}`.execute(trx);
    throw err;
  }
  await sql`RELEASE SAVEPOINT ${sql.raw(name)}`.execute(trx);
}
