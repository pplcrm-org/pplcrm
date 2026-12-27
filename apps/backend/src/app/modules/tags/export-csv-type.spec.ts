import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TagsController } from './controller';

/**
 * Tags and issues are stored in the same table. The file that the tags export returns at once (not the
 * queued one, which `export.handlers.filters.spec.ts` covers) must hold one kind, as the Tags and Issues
 * pages do.
 */
describe('the direct CSV export of tags', () => {
  // Untyped on purpose: the fixtures leave out columns with a database default.
  const db = BaseRepository.dbInstance as any;
  const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
  const tags = new TagsController();
  let tenantId: string;

  beforeEach(async () => {
    tenantId = rand();
    const userId = rand();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Tag export' }).execute();
    await db
      .insertInto('authusers')
      .values({ ...by, id: userId, email: `tags-${userId}@example.com`, password: 'x', first_name: 'Sam' })
      .execute();
    await db
      .insertInto('tags')
      .values([
        { ...by, name: 'donor', type: 'tag' },
        { ...by, name: 'housing', type: 'issue' },
      ])
      .execute();
  });

  afterEach(async () => {
    for (const table of ['tags', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const exported = async (options: { type?: 'tag' | 'issue' }): Promise<string[]> => {
    const file = await tags.exportCsv({ tenant_id: tenantId, columns: ['name'], options });
    return 'csv' in file ? file.csv.split('\n').slice(1).filter(Boolean) : [];
  };

  it('holds the tag only', async () => {
    expect(await exported({})).toEqual(['donor']);
  });

  it('holds the issue only when issues are asked for', async () => {
    expect(await exported({ type: 'issue' })).toEqual(['housing']);
  });
});
