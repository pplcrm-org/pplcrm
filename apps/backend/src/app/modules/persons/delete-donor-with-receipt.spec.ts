import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { PersonsController } from './controller';

/** Allowed by decision of the owner: the receipt has its own copy of the name and address of the donor. */
describe('deleting a donor who holds an issued tax receipt', () => {
  // Untyped on purpose: the fixtures leave out columns with a database default.
  const db = BaseRepository.dbInstance as any;
  let w: MergeWorkspace;
  let donor: string;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    donor = await addRecord(w, 'persons', { first_name: 'Dana', last_name: 'Donor' });
    const inCampaign = { tenant_id: w.tenantId, campaign_id: w.campaignId, person_id: donor };
    await db
      .insertInto('donations')
      .values({ ...inCampaign, amount: 5000, status: 'succeeded', first_name: 'Dana', last_name: 'Donor' })
      .execute();
    await db
      .insertInto('donation_receipts')
      .values({
        ...inCampaign,
        kind: 'per_gift',
        regime: 'cra_charity',
        year: 2026,
        serial: 1,
        receipt_number: 'S-2026-00001',
        status: 'issued',
        donor_name: 'Dana Donor',
        donor_address_line1: '12 Elm St',
        amount_cents: 5000,
        advantage_cents: 0,
        eligible_cents: 5000,
        issuer_snapshot: JSON.stringify({}),
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
  });
  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  const rows = (table: string, columns: string[]) =>
    db.selectFrom(table).select(columns).where('tenant_id', '=', w.tenantId).execute();

  it('deletes the person, and keeps the receipt with the name and address, and the gift', async () => {
    expect(await new PersonsController().deleteMany(w.tenantId, [donor])).toBe(true);

    expect(await rows('persons', ['id'])).toEqual([]);
    expect(
      await rows('donation_receipts', ['receipt_number', 'status', 'person_id', 'donor_name', 'donor_address_line1']),
    ).toEqual([
      {
        receipt_number: 'S-2026-00001',
        status: 'issued',
        person_id: null,
        donor_name: 'Dana Donor',
        donor_address_line1: '12 Elm St',
      },
    ]);
    expect(await rows('donations', ['amount', 'status', 'person_id'])).toEqual([
      { amount: 5000, status: 'succeeded', person_id: null },
    ]);
  });
});
