import path from 'node:path';

import { sql } from 'kysely';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { BaseRepository } from './base.repo';

/**
 * `kysely.models.ts` is written by hand, so nothing else notices when it stops matching the database.
 * This reads the types with the TypeScript compiler and compares table names, column names and
 * nullability with the migrated test database.
 */
const MODELS_FILE = path.resolve(__dirname, '../../../../../libs/common/src/lib/kysely.models.ts');
const KYSELY_TABLES = new Set(['kysely_migration', 'kysely_migration_lock']);

interface Column {
  nullable: boolean;
}

/** Table → column → nullable, or null where the type (`unknown`, JsonValue) already admits null. */
function readModels(): Map<string, Map<string, boolean | null>> {
  const program = ts.createProgram([MODELS_FILE], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(MODELS_FILE);
  const models = source?.statements.find(
    (node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === 'Models',
  );
  if (!models) throw new Error('The Models interface was not found');

  const tables = new Map<string, Map<string, boolean | null>>();
  for (const table of checker.getTypeAtLocation(models).getProperties()) {
    const columns = new Map<string, boolean | null>();
    for (const column of checker.getTypeOfSymbolAtLocation(table, models).getProperties()) {
      columns.set(column.name, isNullable(checker, checker.getTypeOfSymbolAtLocation(column, models), models));
    }
    tables.set(table.name, columns);
  }
  return tables;
}

function isNullable(checker: ts.TypeChecker, type: ts.Type, at: ts.Node): boolean | null {
  if (type.flags & ts.TypeFlags.Unknown) return null;
  const members = type.isUnion() ? type.types : [type];
  if (members.some((m) => m.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) {
    return checker.typeToString(type).includes('JsonValue') ? null : true;
  }
  for (const member of members) {
    // ColumnType<Select, Insert, Update>: what a query returns is the `__select__` part.
    const select = member.getProperty('__select__');
    if (select) return isNullable(checker, checker.getTypeOfSymbolAtLocation(select, at), at);
  }
  return false;
}

async function readDatabase(): Promise<Map<string, Map<string, Column>>> {
  const { rows } = await sql<{ table_name: string; column_name: string; nullable: boolean }>`
    SELECT c.relname AS table_name, a.attname AS column_name, NOT a.attnotnull AS nullable
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
  `.execute(new BaseRepository('tenants').db);
  const tables = new Map<string, Map<string, Column>>();
  for (const row of rows) {
    if (KYSELY_TABLES.has(row.table_name)) continue;
    const columns = tables.get(row.table_name) ?? new Map<string, Column>();
    columns.set(row.column_name, { nullable: row.nullable });
    tables.set(row.table_name, columns);
  }
  return tables;
}

describe('kysely.models.ts', () => {
  it('lists the same tables and columns as the database, with the same nullability', async () => {
    const models = readModels();
    const database = await readDatabase();
    // An empty side would make the comparison below meaningless.
    expect(models.size).toBeGreaterThan(50);
    expect(database.size).toBeGreaterThan(50);

    const differences: string[] = [];
    for (const table of new Set([...models.keys(), ...database.keys()])) {
      const typed = models.get(table);
      const actual = database.get(table);
      if (!typed || !actual) {
        differences.push(`${table}: ${typed ? 'not in the database' : 'missing from Models'}`);
        continue;
      }
      for (const column of new Set([...typed.keys(), ...actual.keys()])) {
        const typedNullable = typed.get(column);
        const actualColumn = actual.get(column);
        if (typedNullable === undefined) differences.push(`${table}.${column}: missing from the model`);
        else if (!actualColumn) differences.push(`${table}.${column}: not in the database`);
        else if (typedNullable !== null && typedNullable !== actualColumn.nullable) {
          differences.push(
            `${table}.${column}: ${actualColumn.nullable ? 'can be NULL' : 'is NOT NULL'} in the database`,
          );
        }
      }
    }
    expect(differences).toEqual([]);
  });
});
