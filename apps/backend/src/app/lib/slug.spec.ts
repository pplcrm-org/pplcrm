import { slugifyRecordName } from '@common';
import { beforeEach, describe, expect, it } from 'vitest';

import { backfillMissingSlugs } from './slug';
import { useTestTransaction } from './test-utils/db-test-isolation';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('backfillMissingSlugs', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Slugs' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `slugs-${userId}@example.com`,
        password: 'password',
        first_name: 'Staff',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  it.each([
    ['accents', 'Épicerie Élite', 'epicerie-elite'],
    ['digits only', '2026', 'company-2026'],
    ['letters of another alphabet only', 'Ερμής', 'company'],
    ['a hyphen at the length limit', `${'a'.repeat(79)} b`, 'a'.repeat(79)],
  ])('gives an imported company the same page address as one added by hand: %s', async (_what, name, slug) => {
    const company = await ctx.trx
      .insertInto('companies')
      .values({ tenant_id: tenantId, name, createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();

    await backfillMissingSlugs(ctx.trx, 'companies', tenantId);

    const saved = await ctx.trx
      .selectFrom('companies')
      .select('slug')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', company.id)
      .executeTakeFirstOrThrow();
    expect(saved.slug).toBe(slug);
    // What the company form stores.
    expect(slugifyRecordName(name, 'company')).toBe(slug);
  });
});
