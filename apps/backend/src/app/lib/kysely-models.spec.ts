import path from 'node:path';

import { sql } from 'kysely';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { BaseRepository } from './base.repo';

/**
 * `kysely.models.ts` is written by hand, so nothing else notices when it stops matching the database.
 * This reads the types with the TypeScript compiler and compares table names, column names, nullability
 * and column types with the migrated test database.
 */
const MODELS_FILE = path.resolve(__dirname, '../../../../../libs/common/src/lib/kysely.models.ts');
const KYSELY_TABLES = new Set(['kysely_migration', 'kysely_migration_lock']);

interface Column {
  nullable: boolean;
  type: string;
}

interface ModelColumn {
  /** Null where the type (`unknown`, JsonValue) already admits null. */
  nullable: boolean | null;
  /** What a query returns: 'string', 'number', 'boolean', 'Date' or the text of any other type. */
  returns: Set<string>;
}

/**
 * What `pg` returns for a Postgres type. `bigint` and `numeric` come back as text. A type that is not
 * listed (json, arrays) is not compared.
 */
const DRIVER_TYPES = new Map<string, string>([
  ['bigint', 'string'],
  ['numeric', 'string'],
  ['text', 'string'],
  ['character varying', 'string'],
  ['character', 'string'],
  ['uuid', 'string'],
  ['smallint', 'number'],
  ['integer', 'number'],
  ['real', 'number'],
  ['double precision', 'number'],
  ['boolean', 'boolean'],
  ['date', 'Date'],
  ['timestamp with time zone', 'Date'],
  ['timestamp without time zone', 'Date'],
]);

function readModels(): Map<string, Map<string, ModelColumn>> {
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

  const tables = new Map<string, Map<string, ModelColumn>>();
  for (const table of checker.getTypeAtLocation(models).getProperties()) {
    const columns = new Map<string, ModelColumn>();
    for (const column of checker.getTypeOfSymbolAtLocation(table, models).getProperties()) {
      const type = checker.getTypeOfSymbolAtLocation(column, models);
      columns.set(column.name, {
        nullable: isNullable(checker, type, models),
        returns: returnedTypes(checker, type, models),
      });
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

/** The types a query returns for a column, null left out and literals widened. */
function returnedTypes(checker: ts.TypeChecker, type: ts.Type, at: ts.Node): Set<string> {
  const types = new Set<string>();
  for (const member of type.isUnion() ? type.types : [type]) {
    const select = member.getProperty('__select__');
    if (select) {
      for (const name of returnedTypes(checker, checker.getTypeOfSymbolAtLocation(select, at), at)) types.add(name);
    } else if (!(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) {
      types.add(checker.typeToString(checker.getBaseTypeOfLiteralType(member)));
    }
  }
  return types;
}

async function readDatabase(): Promise<Map<string, Map<string, Column>>> {
  const { rows } = await sql<{ table_name: string; column_name: string; nullable: boolean; type: string }>`
    SELECT c.relname AS table_name, a.attname AS column_name, NOT a.attnotnull AS nullable,
      regexp_replace(format_type(a.atttypid, NULL), '\\(.*\\)', '') AS type
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
  `.execute(new BaseRepository('tenants').db);
  const tables = new Map<string, Map<string, Column>>();
  for (const row of rows) {
    if (KYSELY_TABLES.has(row.table_name)) continue;
    const columns = tables.get(row.table_name) ?? new Map<string, Column>();
    columns.set(row.column_name, { nullable: row.nullable, type: row.type });
    tables.set(row.table_name, columns);
  }
  return tables;
}

describe('kysely.models.ts', () => {
  it('lists the same tables and columns as the database, with the same nullability and types', async () => {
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
        const typedColumn = typed.get(column);
        const actualColumn = actual.get(column);
        if (!typedColumn) differences.push(`${table}.${column}: missing from the model`);
        else if (!actualColumn) differences.push(`${table}.${column}: not in the database`);
        else {
          if (typedColumn.nullable !== null && typedColumn.nullable !== actualColumn.nullable) {
            differences.push(
              `${table}.${column}: ${actualColumn.nullable ? 'can be NULL' : 'is NOT NULL'} in the database`,
            );
          }
          const returned = DRIVER_TYPES.get(actualColumn.type);
          if (returned && !typedColumn.returns.has(returned)) {
            differences.push(
              `${table}.${column}: ${actualColumn.type} is read as ${returned}, the model says ${[...typedColumn.returns].join(' | ')}`,
            );
          }
        }
      }
    }
    expect(differences).toEqual([]);
  });
});
