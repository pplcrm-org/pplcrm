import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DONATION_FILTER_FIELDS,
  DONATION_RECEIPT_STATES,
  GRID_FILTER_OPERATORS,
} from '../../../../../../../libs/common/src';
import { BaseRepository } from '../../../lib/base.repo';
import { DonationsRepo } from './donations.repo';

const REISSUE_REQUIRED = 'reissue_required';

/**
 * The Receipt column of the Donations page and its filter, for every combination of documents that
 * can cover one gift. The expected state is worked out here, so neither can drift from the rule.
 */

const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const DOCUMENTS = [
  { kind: 'per_gift', regime: 'cra_charity', status: 'issued' },
  { kind: 'cumulative', regime: 'cra_charity', status: 'cancelled' },
  { kind: 'acknowledgement', regime: null, status: 'issued' },
  { kind: 'acknowledgement', regime: null, status: 'cancelled' },
  { kind: 'statement', regime: null, status: 'issued' },
] as const;
/** Every subset of the documents, as one yes/no per document. */
const COMBINATIONS = Array.from({ length: 2 ** DOCUMENTS.length }, (_, i) =>
  DOCUMENTS.map((_document, n) => (i & (1 << n)) !== 0),
);

function expectedState([taxIssued, taxCancelled, acknowledged]: readonly boolean[]): string {
  if (taxIssued) return 'receipted';
  if (taxCancelled) return 'cancelled';
  return acknowledged ? 'acknowledged' : 'none';
}

describe('the receipt status of a gift', () => {
  const [tenantId, otherTenantId, userId, campaignId, otherCampaignId] = [rand(), rand(), rand(), rand(), rand()];
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  const repo = new DonationsRepo();
  /** The expected state of each gift in the ledger, by donation id. */
  const gifts = new Map<string, string>();
  let serial = 0;

  const addGift = async (tenant_id: string, status = 'succeeded'): Promise<string> => {
    const campaign_id = tenant_id === tenantId ? campaignId : otherCampaignId;
    const row = await db
      .insertInto('donations')
      .values({ tenant_id, campaign_id, amount: 5000, status, method: 'cash' })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const cover = async (
    donation_id: string,
    { kind, regime, status }: (typeof DOCUMENTS)[number],
    issued_at = new Date('2001-01-01T10:00:00Z'),
  ): Promise<string> => {
    serial++;
    const cancelled = status === 'cancelled';
    const numbered = kind !== 'statement';
    const receipt = await db
      .insertInto('donation_receipts')
      .values({
        ...audit,
        kind,
        regime,
        status,
        year: 2001,
        serial: numbered ? serial : null,
        receipt_number: numbered ? `T-${serial}` : null,
        donor_name: 'Ada',
        amount_cents: 5000,
        eligible_cents: 5000,
        issuer_snapshot: JSON.stringify({}),
        cancelled_reason: cancelled ? 'test' : null,
        cancelled_at: cancelled ? issued_at : null,
        issued_at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('donation_receipt_items')
      .values({
        tenant_id: tenantId,
        receipt_id: receipt.id,
        donation_id,
        amount_cents: 5000,
        gift_date: '2001-01-01',
      })
      .execute();
    return String(receipt.id);
  };

  beforeAll(async () => {
    for (const id of [tenantId, otherTenantId]) {
      await db.insertInto('tenants').values({ id, name: 'Receipt status' }).execute();
    }
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `receipt-status-${userId}@example.com`,
        password: 'x',
        first_name: 'Receipt',
        verified: true,
      })
      .execute();
    for (const [id, tenant_id] of [
      [campaignId, tenantId],
      [otherCampaignId, otherTenantId],
    ]) {
      await db
        .insertInto('campaigns')
        .values({ ...audit, id, tenant_id, admin_id: userId, name: 'office', kind: 'office' })
        .execute();
    }
    for (const combination of COMBINATIONS) {
      const id = await addGift(tenantId);
      for (const [n, document] of DOCUMENTS.entries()) {
        if (combination[n]) await cover(id, document);
      }
      gifts.set(id, expectedState(combination));
    }
    // A partial refund cancels the receipt and flags it. A live tax receipt settles the flag's question.
    for (const [taxIssued, state] of [
      [false, REISSUE_REQUIRED],
      [true, 'receipted'],
    ] as const) {
      const id = await addGift(tenantId);
      const flagged = await cover(id, DOCUMENTS[1]);
      await db
        .updateTable('donation_receipts')
        .set({ reissue_required: true })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', flagged)
        .execute();
      if (taxIssued) await cover(id, DOCUMENTS[0]);
      gifts.set(id, state);
    }
    // Never in this ledger: a refunded gift, and a gift of another workspace.
    await addGift(tenantId, 'refunded');
    await addGift(otherTenantId);
  });

  afterAll(async () => {
    const tenantIds = [tenantId, otherTenantId];
    for (const table of ['donation_receipt_items', 'donation_receipts', 'donations', 'campaigns', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  const list = (options: Record<string, unknown>) => repo.getAllWithCounts({ tenant_id: tenantId, options });

  it('is shown in the column', async () => {
    const { rows } = await list({});
    expect(new Map(rows.map((row) => [String(row['id']), row['receipt_status']]))).toEqual(gifts);
    expect(new Set(gifts.values())).toEqual(new Set(DONATION_RECEIPT_STATES));
  });

  it.each(DONATION_RECEIPT_STATES.flatMap((value) => GRID_FILTER_OPERATORS.status.map((op) => [op.value, value])))(
    'filters the rows and the count: %s %s',
    async (op, value) => {
      const expected = [...gifts].filter(([, state]) => (state === value) === (op === 'equals')).map(([id]) => id);
      const filterModel = { receipt_status: { op, value } };
      const all = await list({ filterModel });
      expect(all.rows.map((row) => String(row['id'])).sort()).toEqual(expected.sort());
      expect(all.count).toBe(expected.length);
      const page = await list({ filterModel, startRow: 0, endRow: 1 });
      expect([page.rows.length, page.count]).toEqual([1, expected.length]);
    },
  );

  it('combines with the One-time tab and another column filter', async () => {
    const receipt_status = { op: 'equals', value: 'none' };
    const oneTime = { receipt_status, donation_scope: { value: 'one-time' } };
    const unsent = [...gifts.values()].filter((state) => state === 'none').length;
    expect((await list({ filterModel: oneTime })).count).toBe(unsent);
    expect((await list({ filterModel: { ...oneTime, method: { op: 'equals', value: 'card' } } })).count).toBe(0);
  });

  it.each([
    ['equals', '50', true],
    ['equals', '50.00', true],
    ['equals', '$50', true],
    ['equals', '5', false],
    ['equals', '5000', false],
    ['equals', 'fifty', false],
    ['notEquals', '50', false],
    ['notEquals', '51', true],
    ['startsWith', '5', true],
    ['contains', '0.0', true],
  ])('finds a gift of $50.00 by its amount: %s %s', async (op, value, found) => {
    expect((await list({ filterModel: { amount: { op, value } } })).count).toBe(found ? gifts.size : 0);
  });

  it('filters by every payment method the menu offers', async () => {
    const counts: Record<string, number> = {};
    for (const { value } of DONATION_FILTER_FIELDS.fields['method']?.choices ?? []) {
      counts[value] = (await list({ filterModel: { method: { op: 'equals', value } } })).count;
    }
    expect(counts).toEqual({ card: 0, check: 0, cash: gifts.size, bank_transfer: 0 });
    expect((await list({ filterModel: { method: { op: 'notEquals', value: 'cash' } } })).count).toBe(0);
  });

  it('names the first issued of two documents that give the same state', async () => {
    const id = await addGift(tenantId, 'refunded');
    await cover(id, DOCUMENTS[0], new Date('2003-01-01T10:00:00Z'));
    const first = await cover(id, DOCUMENTS[0], new Date('2002-01-01T10:00:00Z'));
    const state = await repo.getReceiptStateForDonations(tenantId, [id]);
    expect(state.get(id)).toMatchObject({ receipt_status: 'receipted', receipt_id: first });
  });
});
