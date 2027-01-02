/**
 * Loads the official address files into `address_points` (see lib/gis/address-data).
 *
 *   npx tsx apps/backend/src/app/address-data-cli.ts                 what is stored, and since when
 *   npx tsx apps/backend/src/app/address-data-cli.ts cities          every city and county
 *   npx tsx apps/backend/src/app/address-data-cli.ts toronto york    only these
 *   npx tsx apps/backend/src/app/address-data-cli.ts statcan-on --folder=<the unpacked download>
 *
 * For production: the "Address data" workflow on GitHub. Reads the same `DB_*` variables as
 * `migrate-cli.ts`, and like it must not import `env.ts`.
 */
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';

import type { Models } from '../../../../libs/common/src/lib/kysely.models';
import { replaceSource } from './lib/gis/address-data/load-source';
import { readSource } from './lib/gis/address-data/read-source';
import { ADDRESS_SOURCES } from './lib/gis/address-data/sources';

const FOLDER_OPTION = '--folder=';
const MS_PER_SECOND = 1000;

async function main(args: string[]): Promise<void> {
  const folder = args.find((arg) => arg.startsWith(FOLDER_OPTION))?.slice(FOLDER_OPTION.length);
  const names = args.filter((arg) => !arg.startsWith('--'));
  const unknown = names.filter((name) => name !== 'cities' && !ADDRESS_SOURCES.some((s) => s.slug === name));
  if (unknown.length > 0) throw new Error(`Unknown: ${unknown.join(', ')}`);
  const chosen = ADDRESS_SOURCES.filter(
    (source) => names.includes(source.slug) || (names.includes('cities') && source.kind !== 'folder'),
  );

  const db = new Kysely<Models>({
    dialect: new PostgresDialect({
      pool: new Pool({
        application_name: 'pplcrm-address-data',
        database: process.env['DB_NAME'],
        host: process.env['DB_HOST'] ?? 'localhost',
        max: 1,
        password: process.env['DB_MIGRATION_PASSWORD'] ?? process.env['DB_PASSWORD'],
        port: Number(process.env['DB_PORT'] ?? 5432),
        ssl: process.env['DB_SSL'] === 'true',
        user: process.env['DB_MIGRATION_USER'] ?? process.env['DB_USER'],
      }),
    }),
  });
  const failed: string[] = [];
  try {
    for (const source of chosen) {
      const start = Date.now();
      try {
        const count = await replaceSource(db, source, readSource(source, folder));
        console.log(`${source.slug}: ${count} addresses in ${Math.round((Date.now() - start) / MS_PER_SECOND)} s`);
      } catch (err) {
        // One server that is down must not stop the others. Its old addresses stay.
        failed.push(source.slug);
        console.error(`${source.slug}: kept as it was.`, err);
      }
    }
    const stored = await db.selectFrom('address_sources').selectAll().orderBy('slug').execute();
    console.table(
      stored.map(({ slug, point_count, approximate, loaded_at }) => ({ slug, point_count, approximate, loaded_at })),
    );
  } finally {
    await db.destroy();
  }
  if (failed.length > 0) throw new Error(`Not loaded: ${failed.join(', ')}`);
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
