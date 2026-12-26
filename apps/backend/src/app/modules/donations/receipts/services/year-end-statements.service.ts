import { ConflictError, NotFoundError, PreconditionFailedError } from '../../../../errors/app-errors';
import { dateColumnString, torontoDateString } from '../../../../lib/pdf/pdf-common';
import { logger } from '../../../../logger';
import type { ReceiptRow } from '../../repositories/receipts.repo';
import { type ReceiptWorkspaceSettings, sharedCurrency, isUniqueViolation } from './receipt-service.base';

import { ReceiptsService, type ReceiptsDeps } from './receipt-service.base';
import type { ReceiptSettingsService } from './receipt-settings.service';
import type { ReceiptLookupsService } from './receipt-lookups.service';
import type { ReceiptIssuanceService } from './receipt-issuance.service';

/** Tries to write one summary when a refund changes the donor's gifts meanwhile. */
const SUMMARY_ATTEMPTS = 3;

export class YearEndStatementsService extends ReceiptsService {
  constructor(
    deps: ReceiptsDeps,
    private readonly settings: ReceiptSettingsService,
    private readonly lookups: ReceiptLookupsService,
    private readonly issuance: ReceiptIssuanceService,
  ) {
    super(deps);
  }

  /**
   * One donor's year-end document: an official cumulative tax receipt when this workspace and this
   * donor both qualify, otherwise an unnumbered giving summary.
   *
   * The choice is per donor, not per workspace. A charity with its receipting fully configured still
   * has donors with no mailing address on file, and a tax receipt cannot be issued to them — they
   * get the summary rather than nothing.
   *
   * No PDF and no email here; the batch handler renders and delivers, so send-cap handling lives in
   * one place. Returns null when the donor has nothing to send.
   */
  public async generateYearEndDocumentForDonor(
    tenantId: string,
    personId: string,
    year: number,
    userId: string,
    issuanceSettings: ReceiptWorkspaceSettings | null,
  ): Promise<ReceiptRow | null> {
    if (issuanceSettings) {
      try {
        return await this.issuance.insertCumulativeReceipt(tenantId, userId, personId, year, issuanceSettings, {});
      } catch (err) {
        // Nothing left to receipt (every gift covered, or only candidate-campaign gifts the
        // electoral authority receipts), or this donor cannot be receipted (no name, no address, a missing
        // candidate field such as BC's polling day). Fall through to the summary — never leave the
        // donor with nothing because one of them failed a tax-document rule. The summary lists
        // EVERY gift, candidate gifts included: it is not an official receipt, so nothing bars it
        // from stating them.
        if (!(err instanceof PreconditionFailedError || err instanceof ConflictError)) throw err;
        logger.info({ tenantId, personId, year, reason: err.message }, 'Year-end: summary instead of a tax receipt');
      }
    }
    return this.generateStatementForDonor(tenantId, personId, year, userId);
  }

  /**
   * Create one donor's year-end statement row + items. Returns null when the donor has nothing to
   * state or already has a live statement (idempotent rerun). A donor without a name is named by their
   * email address; one with neither is refused, so that the run counts them as failed.
   *
   * A workspace with no receipting regime reaches here for every donor, and the statement row then
   * carries a null regime — the summary asserts no tax treatment, so there is nothing to stamp.
   *
   * When a refund changes one of the gifts while the summary is being written, the gifts are read again.
   */
  public async generateStatementForDonor(
    tenantId: string,
    personId: string,
    year: number,
    userId: string,
  ): Promise<ReceiptRow | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.writeStatement(tenantId, personId, year, userId);
      } catch (err) {
        if (!(err instanceof ConflictError) || attempt === SUMMARY_ATTEMPTS) throw err;
      }
    }
  }

  /** One try at {@link generateStatementForDonor}. Throws ConflictError when a gift changed meanwhile. */
  private async writeStatement(
    tenantId: string,
    personId: string,
    year: number,
    userId: string,
  ): Promise<ReceiptRow | null> {
    const settings = await this.settings.loadSettings(tenantId);

    const gifts = await this.getRepo().getSucceededDonationsForPersonYear(tenantId, personId, year);
    if (gifts.length === 0) return null;
    const currency = sharedCurrency(gifts);

    const giftEmail = gifts.find((gift) => gift.email)?.email ?? null;
    const { donor } = await this.lookups.resolveDonorForGifts(tenantId, personId, () => Promise.resolve(gifts), {
      emailAsName: true,
      giftEmail,
    });
    if (!donor) throw new PreconditionFailedError('This donor has no name and no email address on file.');

    const orgName = await this.lookups.resolveOrgName(tenantId, settings);

    try {
      return await this.getRepo()
        .transaction()
        .execute(async (trx) => {
          await this.lookups.assertGiftsUnchanged(trx, tenantId, gifts);
          return this.getRepo().insertReceiptWithItems(
            trx,
            {
              tenant_id: tenantId,
              kind: 'statement',
              regime: settings.regime,
              // A statement is unnumbered, so it takes nothing from a counter and both columns are
              // the covered year. Written explicitly rather than left NULL so the year-end batch's
              // coverage-year queries and the one-live-statement-per-donor-year unique index read
              // the column directly.
              year,
              coverage_year: year,
              serial: null,
              receipt_number: null,
              status: 'issued',
              person_id: personId,
              campaign_id: null,
              donor_name: donor.name,
              // A record without an email: the address the donor gave with a gift.
              donor_email: donor.email ?? giftEmail,
              donor_address_line1: donor.line1,
              donor_address_line2: donor.line2,
              donor_city: donor.city,
              donor_province: donor.province,
              donor_postal_code: donor.postalCode,
              donor_country: donor.country,
              amount_cents: gifts.reduce((sum, d) => sum + d.kept_amount, 0),
              currency,
              advantage_cents: 0,
              eligible_cents: gifts.reduce((sum, d) => sum + d.kept_amount, 0),
              advantage_description: null,
              gift_date: null,
              issuer_snapshot: JSON.stringify({
                org_legal_name: orgName,
                org_address: settings.values.org_address || undefined,
              }),
              replaces_receipt_id: null,
              createdby_id: userId,
              updatedby_id: userId,
            },
            gifts.map((d) => ({
              donation_id: d.id,
              amount_cents: d.kept_amount,
              gift_date: torontoDateString(new Date(d.created_at)),
            })),
          );
        });
    } catch (err) {
      // The one-live-statement-per-donor-year unique index makes racing/replayed generation a
      // no-op instead of a duplicate statement.
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /** A statement's gift rows with methods, for the statement PDF table. */
  public async getStatementGifts(
    tenantId: string,
    receiptId: string,
  ): Promise<{ gift_date: string; amount_cents: number; method: string }[]> {
    const rows = await this.getRepo().listStatementGiftRows(tenantId, receiptId);
    return rows.map((r) => ({
      gift_date: dateColumnString(new Date(r.gift_date)),
      amount_cents: r.amount_cents,
      method: r.method,
    }));
  }

  // ── Year-end statement runs ─────────────────────────────────────────────────

  public async runYearEndStatements(
    auth: { tenant_id: string; user_id: string },
    year: number,
  ): Promise<{ runId: string }> {
    const tenantId = auth.tenant_id;
    const existing = await this.getRepo().findRunningStatementRun(tenantId, year);
    if (existing) {
      throw new ConflictError(`A ${year} statement run is already in progress.`);
    }

    const donorsTotal = await this.getRepo().countStatementDonors(tenantId, year);
    if (donorsTotal === 0) {
      throw new PreconditionFailedError(`No donors with successful gifts in ${year}.`);
    }

    const runId = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const run = await this.getRepo().insertRunningStatementRun(trx, {
          tenant_id: tenantId,
          year,
          donors_total: donorsTotal,
          user_id: auth.user_id,
        });

        await this.relatedRepo.insertPendingJob(trx, tenantId, {
          type: 'run-year-end-statements',
          tenant_id: tenantId,
          run_id: run.id,
          user_id: auth.user_id,
          year,
        });
        return String(run.id);
      });

    return { runId };
  }

  public async getStatementRun(tenantId: string, runId: string) {
    const run = await this.getRepo().findStatementRun(tenantId, runId);
    if (!run) throw new NotFoundError('We couldn’t find that statement run.');
    return run;
  }

  public async listStatementRuns(tenantId: string) {
    return this.getRepo().listRecentStatementRuns(tenantId);
  }
}
