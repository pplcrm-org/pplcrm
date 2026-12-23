import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../../lib/test-utils/merge-workspace';
import { PersonsRepo } from '../../persons/repositories/persons.repo';
import { ReceiptsRepo } from '../repositories/receipts.repo';
import { DonationReceiptsController } from './controller';

/** S2:MONEY-3, D3:money-2: running a year's summaries again after a merge covers both donors' gifts. */
const db = BaseRepository.dbInstance as any;
const YEAR = 2025;
const IN_YEAR = new Date('2025-06-01T15:00:00Z');

describe('year-end summaries after two donors are merged', () => {
  let w: MergeWorkspace;
  let kept: string;
  let removed: string;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    kept = await addRecord(w, 'persons');
    removed = await addRecord(w, 'persons');
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  const addGift = (person_id: string, amount: number, created_at = IN_YEAR, status = 'succeeded') =>
    db
      .insertInto('donations')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        person_id,
        amount,
        status,
        method: 'cash',
        created_at,
      })
      .execute();

  const writeSummary = (person: string, year = YEAR) =>
    new DonationReceiptsController().generateStatementForDonor(w.tenantId, person, year, w.userId);

  /** What the year-end run does: lists the donors who need a summary, then writes each one. */
  async function runYear(year = YEAR): Promise<number> {
    const due = await new ReceiptsRepo().listStatementDonors(w.tenantId, year, null, 100);
    for (const donor of due) await writeSummary(String(donor.person_id), year);
    return due.length;
  }

  const merge = () =>
    new PersonsRepo().mergePersons({
      tenant_id: w.tenantId,
      target_id: kept,
      source_id: removed,
      user_id: w.userId,
    });

  const issued = async (): Promise<{ kind: string; coverage_year: number; amount: number; person: string }[]> => {
    const rows = await db
      .selectFrom('donation_receipts')
      .select(['kind', 'coverage_year', 'amount_cents', 'person_id'])
      .where('tenant_id', '=', w.tenantId)
      .where('status', '=', 'issued')
      .orderBy('coverage_year')
      .orderBy('kind')
      .execute();
    return rows.map((r: { kind: string; coverage_year: number; amount_cents: unknown; person_id: unknown }) => ({
      kind: r.kind,
      coverage_year: r.coverage_year,
      amount: Number(r.amount_cents),
      person: String(r.person_id),
    }));
  };
  const summary = (amount: number, coverage_year = YEAR) => ({
    kind: 'statement',
    coverage_year,
    amount,
    person: kept,
  });

  async function addNumberedReceipt(person_id: string, amount_cents: number): Promise<void> {
    await db
      .insertInto('donation_receipts')
      .values({
        tenant_id: w.tenantId,
        kind: 'cumulative',
        regime: 'cra_charity',
        year: YEAR,
        coverage_year: YEAR,
        serial: 1,
        receipt_number: `M-${YEAR}-00001`,
        status: 'issued',
        person_id,
        donor_name: 'Ann',
        amount_cents,
        advantage_cents: 0,
        eligible_cents: amount_cents,
        issuer_snapshot: JSON.stringify({}),
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
  }

  it.each([
    ['neither donor has a summary', [] as const],
    ['only the removed donor has one', ['removed'] as const],
    ['only the kept donor has one', ['kept'] as const],
    ['both have one', ['kept', 'removed'] as const],
  ])('cover every gift once when %s', async (_name, withSummary) => {
    await addGift(kept, 10000);
    await addGift(removed, 5000);
    for (const who of withSummary) await writeSummary(who === 'kept' ? kept : removed);
    await merge();
    expect(await runYear()).toBe(1);
    expect(await issued()).toEqual([summary(15000)]);
  });

  it('stay as they are for a year in which the removed donor gave nothing', async () => {
    await addGift(kept, 10000);
    await addGift(removed, 5000, new Date('2024-06-01T15:00:00Z'));
    await addGift(removed, 7000, IN_YEAR, 'refunded');
    await writeSummary(kept);
    await merge();
    expect(await issued()).toEqual([summary(10000)]);
  });

  it('read the year of a gift in Toronto time', async () => {
    await addGift(kept, 10000);
    await addGift(removed, 5000, new Date('2026-01-01T03:00:00Z')); // 10 p.m. on December 31 in Toronto
    await writeSummary(kept);
    await merge();
    await runYear();
    expect(await issued()).toEqual([summary(15000)]);
  });

  it('never cancel a numbered tax receipt, nor the summary that a rerun could not replace', async () => {
    await addGift(kept, 10000);
    await addGift(removed, 5000);
    await addNumberedReceipt(removed, 5000);
    await writeSummary(kept);
    await merge();
    // The kept donor's own gifts stay on a document: the rerun skips a donor who has a yearly receipt.
    expect(await runYear()).toBe(0);
    expect(await issued()).toEqual([
      { kind: 'cumulative', coverage_year: YEAR, amount: 5000, person: kept },
      summary(10000),
    ]);
  });
});
