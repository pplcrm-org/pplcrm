import { RECEIPT_REGIMES, countryDisplayName, toWorkspaceCurrency, type ReceiptRegimeId } from '@common';
import { BadRequestError, PreconditionFailedError } from '../../../../errors/app-errors';
import { buildAcknowledgementPdf } from '../../../../lib/pdf/acknowledgement-pdf';
import { buildReceiptPdf, type ReceiptIssuerSnapshot } from '../../../../lib/pdf/receipt-pdf';
import { dateColumnString, torontoDateString } from '../../../../lib/pdf/pdf-common';
import { torontoYear } from '../../donation-time';
import type { ReceiptsRepo } from '../../repositories/receipts.repo';
import type { ReceiptRow } from '../../repositories/receipts.repo';

import { ReceiptsService, type ReceiptsDeps } from './receipt-service.base';
import type { ReceiptSettingsService } from './receipt-settings.service';
import type { ReceiptLookupsService } from './receipt-lookups.service';

/** The donor's address as every donation document prints it. */
export function donorAddressLines(receipt: ReceiptRow): string[] {
  return [
    [receipt.donor_address_line1, receipt.donor_address_line2].filter(Boolean).join(', '),
    [receipt.donor_city, receipt.donor_province, receipt.donor_postal_code].filter(Boolean).join(', '),
    // Stored country may be a printed name, free text, or (for rows saved since the "Record
    // donation" dialog switched to ISO codes) a code like 'CA' — render the printed name when
    // recognized; anything else prints exactly as stored.
    countryDisplayName(receipt.donor_country),
  ].filter((line) => line.trim().length > 0);
}

export class ReceiptPdfService extends ReceiptsService {
  constructor(
    deps: ReceiptsDeps,
    private readonly settings: ReceiptSettingsService,
    private readonly lookups: ReceiptLookupsService,
  ) {
    super(deps);
  }

  private async workspaceCurrency(tenantId: string): Promise<string> {
    const row = await this.settingsRepo.getByKey({ tenant_id: tenantId, key: 'organization.currency' });
    return toWorkspaceCurrency(typeof row?.value === 'string' ? row.value : undefined);
  }

  // ── Queries ─────────────────────────────────────────────────────────────────

  public async listReceipts(
    tenantId: string,
    filters: Parameters<ReceiptsRepo['listReceipts']>[1],
  ): Promise<ReceiptRow[]> {
    return this.getRepo().listReceipts(tenantId, filters);
  }

  // ── Preview (SPECIMEN) ──────────────────────────────────────────────────────

  /** A watermarked sample PDF from the current settings — no rows written. */
  public async previewReceipt(tenantId: string): Promise<{ pdfBase64: string }> {
    const settings = await this.settings.loadSettings(tenantId);
    if (!settings.regime) {
      throw new PreconditionFailedError('Choose a receipting regime first.');
    }
    const spec = RECEIPT_REGIMES[settings.regime];
    if (spec.issuance === 'external') {
      throw new PreconditionFailedError(spec.externalExplanation ?? 'This regime does not print receipts here.');
    }

    const signatureImage = await this.settings.loadSignatureImage(tenantId, settings.values.signature_file_id || null);
    const now = new Date();
    const pdf = await buildReceiptPdf({
      regime: spec,
      receiptNumber: this.lookups.formatNumber(settings.numberPrefix, torontoYear(now), 1),
      kind: 'per_gift',
      issuedAt: now,
      giftDate: torontoDateString(now),
      items: [],
      amountCents: 10000,
      advantageCents: 0,
      eligibleCents: 10000,
      advantageDescription: null,
      donorName: 'Sample Donor',
      donorAddressLines: ['123 Example Street', 'Sampletown, ON, A1A 1A1', 'Canada'],
      // A specimen has no gift and therefore no campaign: it previews the workspace settings alone.
      issuer: this.lookups.issuerSnapshot(settings),
      specimen: true,
      signatureImage,
      currency: await this.workspaceCurrency(tenantId),
    });
    return { pdfBase64: pdf.toString('base64') };
  }

  /** Everything the render job needs to draw an acknowledgement from a stored row. */
  public async buildPdfForAcknowledgement(tenantId: string, receipt: ReceiptRow): Promise<Buffer> {
    const issuer = (
      receipt.issuer_snapshot && typeof receipt.issuer_snapshot === 'object' ? receipt.issuer_snapshot : {}
    ) as ReceiptIssuerSnapshot;
    const items = await this.getRepo().getItems(tenantId, receipt.id);
    const method = await this.getRepo().findGiftMethodForReceipt(tenantId, receipt.id);

    // gift_date columns are Postgres `date` (read with dateColumnString); issued_at is a real
    // timestamp, so the last-resort fallback still converts to Toronto.
    const giftDateColumn = receipt.gift_date ?? items[0]?.gift_date ?? null;
    const giftDate = giftDateColumn
      ? dateColumnString(new Date(giftDateColumn))
      : torontoDateString(new Date(receipt.issued_at));
    const settings = await this.settings.loadSettings(tenantId);
    const spec = settings.regime ? RECEIPT_REGIMES[settings.regime] : null;
    const campaign = await this.lookups.loadCampaignFacts(tenantId, receipt.campaign_id);

    return buildAcknowledgementPdf({
      number: receipt.receipt_number ?? String(receipt.id),
      orgName: issuer.org_legal_name ?? '',
      orgAddress: issuer.org_address,
      donorName: receipt.donor_name,
      donorAddressLines: donorAddressLines(receipt),
      giftDate,
      issuedAt: new Date(receipt.issued_at),
      amountCents: receipt.amount_cents,
      method: method?.method ?? 'card',
      currency: receipt.currency,
      // Read live rather than frozen: a workspace that configures receipting in March should stop
      // promising tax receipts on gifts it will never receipt, and start promising on ones it will.
      // Under Ontario's regime the electoral authority receipts gifts to a candidate's campaign.
      taxReceiptExpected:
        spec?.issuance === 'internal' && !(campaign.isElection && spec.candidateIssuance === 'external'),
      cancelled:
        receipt.status === 'cancelled' && receipt.cancelled_at
          ? { reason: receipt.cancelled_reason ?? '', at: new Date(receipt.cancelled_at) }
          : null,
    });
  }

  /**
   * Everything the render job needs to draw an official TAX receipt from a stored row.
   *
   * Only for `per_gift` and `cumulative` rows. Acknowledgements go to buildAcknowledgementPdf and
   * statements to buildStatementPdf; neither has a regime, and this layout is regime-driven
   * throughout.
   */
  public async buildPdfForReceipt(tenantId: string, receipt: ReceiptRow): Promise<Buffer> {
    const spec = receipt.regime ? RECEIPT_REGIMES[receipt.regime as ReceiptRegimeId] : undefined;
    if (!spec) {
      throw new BadRequestError(`Receipt ${receipt.id} has no receipting regime and cannot be drawn as a tax receipt.`);
    }
    const settings = await this.settings.loadSettings(tenantId);
    const issuer = (
      receipt.issuer_snapshot && typeof receipt.issuer_snapshot === 'object' ? receipt.issuer_snapshot : {}
    ) as ReceiptIssuerSnapshot;
    const items = await this.getRepo().getItems(tenantId, receipt.id);
    const replaces = receipt.replaces_receipt_id
      ? await this.getRepo().getReceiptById(tenantId, receipt.replaces_receipt_id)
      : null;
    const signatureImage = await this.settings.loadSignatureImage(tenantId, settings.values.signature_file_id || null);

    return buildReceiptPdf({
      regime: spec,
      receiptNumber: receipt.receipt_number ?? String(receipt.id),
      kind: receipt.kind === 'cumulative' ? 'cumulative' : 'per_gift',
      issuedAt: new Date(receipt.issued_at),
      giftDate: receipt.gift_date ? dateColumnString(new Date(receipt.gift_date)) : null,
      items: items.map((i) => ({ gift_date: dateColumnString(new Date(i.gift_date)), amount_cents: i.amount_cents })),
      amountCents: receipt.amount_cents,
      advantageCents: receipt.advantage_cents,
      eligibleCents: receipt.eligible_cents,
      advantageDescription: receipt.advantage_description,
      donorName: receipt.donor_name,
      donorAddressLines: donorAddressLines(receipt),
      issuer,
      replacesReceiptNumber: replaces?.receipt_number ?? null,
      cancelled:
        receipt.status === 'cancelled' && receipt.cancelled_at
          ? { reason: receipt.cancelled_reason ?? '', at: new Date(receipt.cancelled_at) }
          : null,
      signatureImage,
      currency: receipt.currency,
    });
  }
}
