import type { DatabaseConnection } from 'kysely';
import { CompiledQuery } from 'kysely';

/**
 * `onReserveConnection` for connections that work on every workspace's rows by purpose: migrations
 * and operator commands. The row-level security policies apply to the owner role too, so without this
 * a data migration would read and change no rows. Kept free of `env`, because the migrate CLI uses it.
 */
export async function allowAllTenants(connection: DatabaseConnection): Promise<void> {
  await connection.executeQuery(CompiledQuery.raw(`select set_config('app.all_tenants', 'on', false)`));
}
