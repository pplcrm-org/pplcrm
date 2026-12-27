import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { type MergeWorkspace, removeMergeWorkspace, seedMergeWorkspace } from '../../lib/test-utils/merge-workspace';
import { CompaniesController } from './controller';

// Untyped on purpose: the fixtures leave out columns with a database default.
const db = BaseRepository.dbInstance as any;

describe('adding, changing and finding a company', () => {
  const companies = new CompaniesController();
  let w: MergeWorkspace;
  let other: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    other = await seedMergeWorkspace();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
    await removeMergeWorkspace(other);
  });

  async function add(name: string, rest: object = {}, auth = w.auth): Promise<{ id: string; slug: string }> {
    const added = (await companies.addCompany({ name, ...rest }, auth)) as { id: unknown; slug: unknown };
    return { id: String(added.id), slug: String(added.slug) };
  }

  it('stores what was entered and who entered it, and an edit changes only the fields it names', async () => {
    const entered = {
      description: 'Makes anvils',
      website: 'https://acme.example',
      email: 'info@acme.example',
      phone: '4165550100',
      industry: 'Manufacturing',
      notes: 'Ask for Wile',
    };
    const { id } = await add('Acme', entered);
    const colleague = String(Number(w.userId) + 1);
    await db
      .insertInto('authusers')
      .values({
        id: colleague,
        tenant_id: w.tenantId,
        email: `colleague-${colleague}@example.com`,
        password: 'x',
        first_name: 'Cole',
        last_name: 'League',
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
    await companies.updateCompany(id, { phone: null, notes: 'Ask for Sam' }, { ...w.auth, user_id: colleague });

    const stored = await db.selectFrom('companies').selectAll().where('tenant_id', '=', w.tenantId).execute();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      ...entered,
      id,
      name: 'Acme',
      phone: null,
      notes: 'Ask for Sam',
      createdby_id: w.userId,
      updatedby_id: colleague,
    });
  });

  it('gives two companies of one name an address each, and a renamed company a new one', async () => {
    const first = await add('Acme Corp');
    const second = await add('Acme Corp');
    // Another workspace can use the same address: it is looked up in one workspace.
    const foreign = await add('Acme Corp', {}, other.auth);
    expect(first.slug).toBe('acme-corp');
    expect(second.slug).not.toBe(first.slug);
    expect(foreign.slug).toBe(first.slug);

    await companies.updateCompany(second.id, { name: 'Bolt' }, w.auth);
    const idAt = async (slug: string): Promise<string | undefined> => {
      const found = await companies.getOneBySlug(slug, w.auth);
      return found && String(found.id);
    };
    expect(await idAt('acme-corp')).toBe(first.id);
    expect(await idAt('bolt')).toBe(second.id);
    expect(await idAt(second.slug)).toBeUndefined();

    // Saving a company under the name it has keeps its address.
    await companies.updateCompany(first.id, { name: 'Acme Corp' }, w.auth);
    expect(await idAt('acme-corp')).toBe(first.id);
  });

  it('says that a name is in use, in any capitals, but not because of the company itself or another workspace', async () => {
    const acme = await add('Acme');
    await add('Bolt', {}, other.auth);

    expect(await companies.nameExists('ACME', w.auth)).toBe(true);
    expect(await companies.nameExists('ACME', w.auth, acme.id)).toBe(false);
    expect(await companies.nameExists('Bolt', w.auth)).toBe(false);
  });
});
