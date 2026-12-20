import { RECEIPT_REGIMES, type ReceiptRegimeId } from '@common';
import type { Selectable, Transaction } from 'kysely';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';
import { BadRequestError, ConflictError, NotFoundError, PreconditionFailedError } from '../../../../errors/app-errors';
import type { ReceiptIssuerSnapshot } from '../../../../lib/pdf/receipt-pdf';
import { torontoDateString } from '../../../../lib/pdf/pdf-common';
import { torontoYear } from '../../donation-time';
import type { ReceiptItemInput, ReceiptRow } from '../../repositories/receipts.repo';
import {
  type ReceiptWorkspaceSettings,
  type DonorSnapshot,
  type IssueOptions,
  type ReceiptCampaignFacts,
  NO_CAMPAIGN,
  SERIAL_PAD,
  sharedCurrency,
} from './receipt-service.base';

import { ReceiptsService, type ReceiptsDeps } from './receipt-service.base';
import type { ReceiptSettingsService } from './receipt-settings.service';
import type { ReceiptLookupsService } from './receipt-lookups.service';

export class ReceiptIssuanceService extends ReceiptsService {
  constructor(
    deps: ReceiptsDeps,
    private readonly settings: ReceiptSettingsService,
    private readonly lookups: ReceiptLookupsService,
  ) {
    super(deps);
  }

  private validateAdvantage(amountCents: number, advantageCents: number): void {
    if (advantageCents < 0 || advantageCents >= amountCents) {
      throw new BadRequestError('The advantage must be smaller than the gift amount.');
    }
  }

  /**
   * Campaign facts for a SET of covered gifts — the cumulative counterpart of
   * {@link loadCampaignFacts}.
   *
   * `isElection` is true when ANY covered gift belongs to an election-kind campaign: one candidate
   * gift on the document makes the regime's candidate rules apply to the whole document. Regimes
   * whose candidate receipts are issued externally never reach here with one, because the gather
   * query excluded those gifts.
   *
   * `electoralDistrict` is the covered election campaigns' seat only when they all agree on ONE
   * name — two different seats cannot both be printed on a single receipt, so disagreement falls
   * back to the workspace setting via {@link resolvedIssuerValue}, and to the missing-fields guard
   * when that setting is blank, keeping the guard and the printed receipt in agreement. A campaign
   * row that no longer exists contributes nothing, matching loadCampaignFacts' fallback.
   */
  private async cumulativeCampaignFacts(
    trx: Transaction<Models>,
    tenantId: string,
    donations: Selectable<Models['donations']>[],
  ): Promise<ReceiptCampaignFacts> {
    const campaignIds = [...new Set(donations.map((d) => d.campaign_id).filter((id): id is string => id != null))];
    if (campaignIds.length === 0) return NO_CAMPAIGN;
    const campaigns = await this.relatedRepo.listCampaignKindsAndSeats(trx, tenantId, campaignIds);
    const election = campaigns.filter((c) => c.kind === 'election');
    if (election.length === 0) return NO_CAMPAIGN;
    const seats = new Set(election.map((c) => c.seat_name?.trim()).filter((s): s is string => Boolean(s)));
    return { isElection: true, electoralDistrict: seats.size === 1 ? ([...seats][0] ?? null) : null };
  }

  /**
   * Issue one official per-gift TAX receipt for a single gift, on request.
   *
   * Nothing calls this automatically. Official receipting is a year-end activity
   * ({@link generateYearEndDocumentForDonor}); this exists for the donor who asks for their receipt
   * in March, and it is reached only from the button on the gift detail page.
   */
  public async issueReceipt(
    auth: { tenant_id: string; user_id: string },
    donationId: string,
    opts: { advantageCents?: number; advantageDescription?: string },
  ): Promise<ReceiptRow> {
    return this.issueOfficialForDonation(auth.tenant_id, auth.user_id, donationId, opts);
  }

  private async issueOfficialForDonation(
    tenantId: string,
    userId: string,
    donationId: string,
    opts: IssueOptions,
  ): Promise<ReceiptRow> {
    const donation = await this.donationsRepo.findDonationById(tenantId, donationId);
    if (!donation) throw new NotFoundError('Donation not found');
    if (donation.status !== 'succeeded') {
      throw new ConflictError('Only successful gifts can be receipted — this one was refunded or disputed.');
    }
    if (!donation.person_id) {
      throw new PreconditionFailedError('This gift has no donor on file — link it to a person first.');
    }

    const campaign = await this.lookups.loadCampaignFacts(tenantId, donation.campaign_id);
    const { settings } = await this.settings.assertIssuable(tenantId, campaign);

    const { donor, hasAddress } = await this.lookups.resolveDonor(tenantId, donation.person_id, donation);
    if (!donor) throw new PreconditionFailedError('This gift has no donor name on file.');
    if (!hasAddress) {
      throw new PreconditionFailedError(
        'This donor has no mailing address on file. Add one to their household, then issue the receipt.',
      );
    }

    const advantageCents = opts.advantageCents ?? 0;
    this.validateAdvantage(donation.kept_amount, advantageCents);

    const now = new Date();
    const year = torontoYear(now);
    const giftDate = torontoDateString(new Date(donation.created_at));
    // Numbering year (`year`) is today's — the serial comes from today's counter. Coverage year is
    // the gift's own year, which is what a donor and the year-end batch mean by "this receipt's
    // year". A gift from December receipted in January differs in the two.
    const coverageYear = torontoYear(new Date(donation.created_at));

    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        // The counter row lock serializes issuers per tenant-year, so this coverage re-check
        // inside the transaction is race-free: two racing issues for one gift cannot both pass.
        const serial = await this.getRepo().nextSerial(trx, tenantId, year);
        const existing = await this.getRepo().getOfficialReceiptsForDonation(tenantId, donationId, trx);
        if (existing.some((r) => r.status === 'issued')) {
          throw new ConflictError('This gift already has a receipt. Cancel it first to reissue.');
        }
        await this.lookups.assertGiftsUnchanged(trx, tenantId, [donation]);

        const receipt = await this.insertOfficialReceipt(trx, {
          tenantId,
          userId,
          kind: 'per_gift',
          regime: settings.regime as ReceiptRegimeId,
          year,
          coverageYear,
          serial,
          numberPrefix: settings.numberPrefix,
          personId: String(donation.person_id),
          campaignId: donation.campaign_id,
          donor,
          amountCents: donation.kept_amount,
          currency: donation.currency,
          advantageCents,
          advantageDescription: opts.advantageDescription ?? null,
          giftDate,
          issuerSnapshot: this.lookups.issuerSnapshot(settings, campaign),
          replacesReceiptId: null,
          items: [{ donation_id: donationId, amount_cents: donation.kept_amount, gift_date: giftDate }],
        });

        await this.lookups.logActivity(
          trx,
          tenantId,
          userId,
          String(donation.person_id),
          `Issued receipt ${receipt.receipt_number}`,
        );
        return receipt;
      });
  }

  // ── Acknowledgement (every gift, no configuration) ──────────────────────────

  /**
   * The plain acknowledgement, issued the moment a gift is recorded.
   *
   * This is the one document with NO preconditions beyond a successful gift and a donor to address
   * it to. It asserts no tax treatment, so it needs no regime, no registration number, no
   * authorized signatory and — unlike every tax receipt — no mailing address. That is deliberate:
   * a donor who gives and hears nothing back assumes the payment failed, and the workspaces most
   * likely to be unconfigured (a municipal campaign, any United States workspace) are exactly the
   * ones that can never satisfy a tax regime.
   *
   * Returns null instead of throwing when the gift cannot be acknowledged at all, because the caller
   * is a background job and none of these conditions is fixed by a retry.
   */
  public async issueAcknowledgement(
    tenantId: string,
    donationId: string,
    userId: string,
    /**
     * `email: false` stores the PDF and sends nothing. Used by the backfill over gifts recorded
     * before acknowledgements existed: mailing a donor a receipt for a gift from four months ago
     * is worse than the gap it fills.
     */
    opts: { email?: boolean; replacesReceiptId?: string } = {},
  ): Promise<{ receipt: ReceiptRow | null; skipped?: string }> {
    const donation = await this.donationsRepo.findDonationById(tenantId, donationId);
    if (!donation) return { receipt: null, skipped: 'Donation not found' };
    if (donation.status !== 'succeeded') return { receipt: null, skipped: `Gift is ${donation.status}` };
    if (!donation.person_id) return { receipt: null, skipped: 'Gift has no donor on file' };

    const existing = await this.getRepo().getLiveAcknowledgementForDonation(tenantId, donationId);
    if (existing) return { receipt: existing };

    const { donor } = await this.lookups.resolveDonor(tenantId, donation.person_id, donation);
    if (!donor) return { receipt: null, skipped: 'Gift has no donor name on file' };

    const settings = await this.settings.loadSettings(tenantId);
    const orgName = await this.lookups.resolveOrgName(tenantId, settings);
    const now = new Date();
    const year = torontoYear(now);
    const giftDate = torontoDateString(new Date(donation.created_at));
    const personId = String(donation.person_id);

    const receipt = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        // Own counter sequence: acknowledging a gift must never advance the official tax-receipt
        // serials, which are audited for gaps. The counter row lock also serializes racing
        // acknowledgements for one gift, which is why the coverage re-check sits after it.
        const serial = await this.getRepo().nextSerial(trx, tenantId, year, 'acknowledgement');
        const raced = await this.getRepo().getLiveAcknowledgementForDonation(tenantId, donationId, trx);
        if (raced) return raced;
        await this.lookups.assertGiftsUnchanged(trx, tenantId, [donation]);

        const row = await this.getRepo().insertReceiptWithItems(
          trx,
          {
            tenant_id: tenantId,
            kind: 'acknowledgement',
            regime: null,
            year,
            // The gift's year, not the numbering year: a gift from December acknowledged on
            // January 2nd belongs to December's giving year.
            coverage_year: torontoYear(new Date(donation.created_at)),
            serial,
            receipt_number: `A-${year}-${String(serial).padStart(SERIAL_PAD, '0')}`,
            status: 'issued',
            person_id: personId,
            campaign_id: donation.campaign_id,
            donor_name: donor.name,
            donor_email: donor.email,
            donor_address_line1: donor.line1,
            donor_address_line2: donor.line2,
            donor_city: donor.city,
            donor_province: donor.province,
            donor_postal_code: donor.postalCode,
            donor_country: donor.country,
            amount_cents: donation.kept_amount,
            currency: donation.currency,
            advantage_cents: 0,
            eligible_cents: donation.kept_amount,
            advantage_description: null,
            gift_date: giftDate,
            // Only the two fields an acknowledgement prints. No registration number, no signatory:
            // printing them would dress a non-tax document up as a tax document.
            issuer_snapshot: JSON.stringify({
              org_legal_name: orgName,
              org_address: settings.values.org_address || undefined,
            }),
            replaces_receipt_id: opts.replacesReceiptId ?? null,
            createdby_id: userId,
            updatedby_id: userId,
          },
          [{ donation_id: donationId, amount_cents: donation.kept_amount, gift_date: giftDate }],
        );

        await this.enqueueRenderJob(trx, tenantId, row.id, userId, opts.email ?? true);
        return row;
      });

    return { receipt };
  }

  // ── Cumulative tax receipt ──────────────────────────────────────────────────

  /** One official receipt covering a donor's un-receipted gifts in a year. */
  public async issueCumulativeReceipt(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    year: number,
    opts: { advantageCents?: number; advantageDescription?: string },
  ): Promise<ReceiptRow> {
    const tenantId = auth.tenant_id;
    // NO_CAMPAIGN: the workspace-level gate only. Which gifts this receipt may cover, and what the
    // covered campaigns demand of it, is decided inside insertCumulativeReceipt against the gifts
    // actually gathered.
    const { settings } = await this.settings.assertIssuable(tenantId, NO_CAMPAIGN);
    return this.insertCumulativeReceipt(tenantId, auth.user_id, personId, year, settings, opts);
  }

  /**
   * The cumulative-receipt write, with the workspace-level checks already done by the caller.
   *
   * Split out for the year-end batch: `assertIssuable` reads every workspace setting, and running it
   * once per donor would repeat that read for every donor in the workspace. The batch evaluates it
   * once per execution and calls this directly.
   */
  public async insertCumulativeReceipt(
    tenantId: string,
    userId: string,
    personId: string,
    year: number,
    settings: ReceiptWorkspaceSettings,
    opts: { advantageCents?: number; advantageDescription?: string },
  ): Promise<ReceiptRow> {
    const auth = { tenant_id: tenantId, user_id: userId };
    // Both callers ran assertIssuable, which rejects a missing regime; the type still allows null,
    // and the candidate-issuance rules below are read off the spec. Captured as a const so the
    // narrowing survives into the transaction callback.
    const regime = settings.regime;
    if (!regime) {
      throw new PreconditionFailedError(
        'Choose a receipting regime in Workspace settings → Donations before issuing receipts.',
      );
    }
    const spec = RECEIPT_REGIMES[regime];
    const { donor, hasAddress } = await this.lookups.resolveDonor(tenantId, personId);
    if (!donor) throw new NotFoundError('Person not found');
    if (!hasAddress) {
      throw new PreconditionFailedError(
        'This donor has no mailing address on file. Add one to their household, then issue the receipt.',
      );
    }

    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const serial = await this.getRepo().nextSerial(trx, tenantId, torontoYear(new Date()));
        // After the counter lock: gather what is STILL un-receipted (racing issues serialized).
        // Candidate-campaign gifts are excluded when the regime hands candidate receipting to the
        // electoral authority (Ontario): a cumulative receipt covering them would put a second
        // official receipt on money the authority receipts itself. Any throw below rolls the
        // transaction back, which returns the serial taken above.
        const excludeElectionGifts = spec.candidateIssuance === 'external';
        const donations = await this.getRepo().getUnreceiptedSucceededDonations(tenantId, personId, year, trx, {
          excludeElectionCampaignGifts: excludeElectionGifts,
        });
        if (donations.length === 0) {
          throw new ConflictError(
            excludeElectionGifts
              ? `No receiptable gifts for ${year} — every gift is already covered, or is a candidate-campaign ` +
                  'contribution receipted by the electoral authority.'
              : `No un-receipted gifts for ${year} — every gift is already covered.`,
          );
        }

        // What the covered gifts' campaigns demand of THIS receipt — the cumulative counterpart of
        // the per-gift path's assertIssuable(campaign): one covered candidate gift makes the
        // regime's candidate extra fields required (British Columbia: electoral district and
        // polling day; federal: polling day), and the campaign's own seat answers the district
        // before the workspace setting does.
        const campaign = await this.cumulativeCampaignFacts(trx, tenantId, donations);
        const missing = this.settings.missingFields(settings, spec, campaign);
        if (missing.length > 0) {
          throw new PreconditionFailedError(
            `Finish receipt setup in Workspace settings → Donations. Missing: ${missing.join(', ')}.`,
          );
        }

        const currency = sharedCurrency(donations);
        const amountCents = donations.reduce((sum, d) => sum + d.kept_amount, 0);
        const advantageCents = opts.advantageCents ?? 0;
        this.validateAdvantage(amountCents, advantageCents);

        const receipt = await this.insertOfficialReceipt(trx, {
          tenantId,
          userId: auth.user_id,
          kind: 'cumulative',
          regime,
          // Numbering year = the year this receipt is issued in, matching the counter the serial
          // came from. Coverage year = the gift year this receipt was asked for, which is what the
          // year-end batch's "already done" and "still to email" checks compare against. The
          // year-end run for 2025 executes in 2026, so these two are routinely different.
          year: torontoYear(new Date()),
          coverageYear: year,
          serial,
          numberPrefix: settings.numberPrefix,
          personId,
          campaignId: null,
          donor,
          amountCents,
          currency,
          advantageCents,
          advantageDescription: opts.advantageDescription ?? null,
          giftDate: null,
          issuerSnapshot: this.lookups.issuerSnapshot(settings, campaign),
          replacesReceiptId: null,
          items: donations.map((d) => ({
            donation_id: d.id,
            amount_cents: d.kept_amount,
            gift_date: torontoDateString(new Date(d.created_at)),
          })),
        });

        await this.lookups.logActivity(
          trx,
          tenantId,
          auth.user_id,
          personId,
          `Issued cumulative receipt ${receipt.receipt_number} covering ${donations.length} gifts`,
        );
        return receipt;
      });
  }

  public async insertOfficialReceipt(
    trx: Transaction<Models>,
    input: {
      tenantId: string;
      userId: string;
      kind: 'per_gift' | 'cumulative';
      regime: ReceiptRegimeId;
      /** Numbering year — the `receipt_counters` year `serial` was taken from (the issue year). */
      year: number;
      /** Calendar year of the gifts this receipt covers; what "the 2025 receipt" means to a donor. */
      coverageYear: number;
      serial: number;
      numberPrefix: string;
      /** Nullable: a reissue of a receipt whose donor was since deleted keeps person_id NULL. */
      personId: string | null;
      campaignId: string | null;
      donor: DonorSnapshot;
      amountCents: number;
      /** ISO code of every amount on the receipt. */
      currency: string;
      advantageCents: number;
      advantageDescription: string | null;
      giftDate: string | null;
      issuerSnapshot: ReceiptIssuerSnapshot;
      replacesReceiptId: string | null;
      items: ReceiptItemInput[];
    },
  ): Promise<ReceiptRow> {
    const receipt = await this.getRepo().insertReceiptWithItems(
      trx,
      {
        tenant_id: input.tenantId,
        kind: input.kind,
        regime: input.regime,
        year: input.year,
        coverage_year: input.coverageYear,
        serial: input.serial,
        receipt_number: this.lookups.formatNumber(input.numberPrefix, input.year, input.serial),
        status: 'issued',
        person_id: input.personId,
        campaign_id: input.campaignId,
        donor_name: input.donor.name,
        donor_email: input.donor.email,
        donor_address_line1: input.donor.line1,
        donor_address_line2: input.donor.line2,
        donor_city: input.donor.city,
        donor_province: input.donor.province,
        donor_postal_code: input.donor.postalCode,
        donor_country: input.donor.country,
        amount_cents: input.amountCents,
        currency: input.currency,
        advantage_cents: input.advantageCents,
        eligible_cents: input.amountCents - input.advantageCents,
        advantage_description: input.advantageDescription,
        gift_date: input.giftDate,
        issuer_snapshot: JSON.stringify(input.issuerSnapshot),
        replaces_receipt_id: input.replacesReceiptId,
        createdby_id: input.userId,
        updatedby_id: input.userId,
      },
      input.items,
    );

    await this.enqueueRenderJob(trx, input.tenantId, receipt.id, input.userId, true);
    return receipt;
  }

  /**
   * Transactional outbox: the PDF render and the donor email happen in the worker, and the job
   * exists only if the issuance it belongs to commits. Shared by acknowledgements and tax receipts.
   */
  private async enqueueRenderJob(
    trx: Transaction<Models>,
    tenantId: string,
    receiptId: string,
    userId: string,
    email: boolean,
  ): Promise<void> {
    await this.relatedRepo.insertPendingJob(trx, tenantId, {
      type: 'render-receipt-pdf',
      tenant_id: tenantId,
      receipt_id: receiptId,
      email,
      user_id: userId,
    });
  }

  /**
   * Queue a fresh render for a receipt whose PDF never got produced.
   *
   * The usual cause is nothing to do with the receipt — blob storage unreachable, a transient
   * failure that outlasted the job's three attempts — so the fix is to ask again rather than to
   * cancel and reissue the document, which would burn a serial and change what the donor holds.
   *
   * Deliberately does NOT email the donor. A retry happens after a human noticed, which can be
   * long after the gift; mailing a donor a receipt for a months-old gift unprompted is a decision
   * staff should make themselves, and once the PDF exists they can download and send it. This
   * matches what already happens when a send is blocked: store the document, leave the sending to
   * a person.
   */
  public async retryReceiptPdf(auth: { tenant_id: string; user_id: string }, receiptId: string): Promise<ReceiptRow> {
    const repo = this.getRepo();
    const receipt = await repo.getReceiptById(auth.tenant_id, receiptId);
    if (!receipt) throw new NotFoundError('Receipt not found');
    if (receipt.file_id) throw new ConflictError('This receipt already has a PDF — reload the page to download it.');

    await repo.db.transaction().execute(async (trx) => {
      await repo.clearRenderFailure(auth.tenant_id, receiptId, trx);
      await this.enqueueRenderJob(trx, auth.tenant_id, receiptId, auth.user_id, false);
    });

    await this.lookups.logActivity(
      undefined,
      auth.tenant_id,
      auth.user_id,
      receipt.person_id,
      `Retried the PDF for receipt ${receipt.receipt_number ?? receipt.id}`,
    );

    const updated = await repo.getReceiptById(auth.tenant_id, receiptId);
    if (!updated) throw new NotFoundError('Receipt not found');
    return updated;
  }
}
