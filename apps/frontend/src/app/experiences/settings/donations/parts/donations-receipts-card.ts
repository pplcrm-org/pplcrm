import { Component, computed, inject, signal } from '@angular/core';
import {
  RECEIPT_REGIMES,
  RECEIPT_REGIME_IDS,
  isJurisdictionId,
  receiptRegimeHintForCampaign,
  type CampaignReceiptRegimeHint,
  type ReceiptRegimeId,
} from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { DonationReceiptsService } from '../../../../services/api/donation-receipts-service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { openPendingWindow } from '../../../../shared/pending-window';
import { FilesService } from '../../../files/services/files.service';
import { DonationsSettingsState } from '../donations-settings.state';
import { getUserErrorMessage } from '../../../../services/api/user-message';

/**
 * The "Donation receipts" card of the donations settings page: the receipting regime picker with
 * the hint from the active campaign's office, the issuer fields the chosen regime needs, the
 * signature image, and the receipt preview.
 *
 * The regime, the issuer fields and the signature file id are in `DonationsSettingsState`: this
 * card writes them there, and the page's Save and Reset read and reload them there. Uploading the
 * signature image and opening the preview are this card's own requests.
 *
 * The host element is a block with no styling of its own, so it takes the place of the card as a
 * child of the page's `space-y-8` container and receives the same spacing the card had.
 */
@Component({
  selector: 'pc-donations-receipts-card',
  imports: [Icon],
  templateUrl: './donations-receipts-card.html',
  host: { class: 'block' },
})
export class DonationsReceiptsCardComponent {
  private readonly alerts = inject(AlertService);
  private readonly receiptsSvc = inject(DonationReceiptsService);
  private readonly filesSvc = inject(FilesService);
  /** Supplies the active campaign's declared office, which drives the receipting hint below. */
  private readonly campaignCtx = inject(CampaignContextService);
  private readonly state = inject(DonationsSettingsState);

  // ── Receipts (CRA charitable / Canadian political regimes) ──────────────────
  protected readonly receiptRegimes = RECEIPT_REGIME_IDS.map((id) => RECEIPT_REGIMES[id]);
  protected readonly receiptRegime = this.state.receiptRegime;
  protected readonly receiptOrgName = this.state.receiptOrgName;
  protected readonly receiptOrgAddress = this.state.receiptOrgAddress;
  protected readonly receiptRegNumber = this.state.receiptRegNumber;
  protected readonly receiptSignatoryName = this.state.receiptSignatoryName;
  protected readonly receiptSignatoryTitle = this.state.receiptSignatoryTitle;
  protected readonly receiptSignatureFileId = this.state.receiptSignatureFileId;
  protected readonly receiptNumberPrefix = this.state.receiptNumberPrefix;
  protected readonly receiptPlaceOfIssue = this.state.receiptPlaceOfIssue;
  protected readonly receiptAgentName = this.state.receiptAgentName;
  protected readonly receiptElectoralDistrict = this.state.receiptElectoralDistrict;
  protected readonly receiptPollingDay = this.state.receiptPollingDay;
  protected readonly uploadingSignature = signal(false);
  protected readonly previewingReceipt = signal(false);

  /** The chosen regime's data file — drives which fields show and the counsel caveat. */
  protected readonly regimeSpec = computed(() => {
    const id = this.receiptRegime();
    return id ? RECEIPT_REGIMES[id] : null;
  });
  protected readonly regimeIsExternal = computed(() => this.regimeSpec()?.issuance === 'external');

  /**
   * What the active campaign's declared office can say about receipting. A hint shown beside the
   * picker, never a value put into it.
   *
   * The regime is a statement about how the ORGANIZATION is registered, not about which seat it
   * contests: a Toronto campaign's gifts might be receipted by a registered provincial constituency
   * association, by a federal riding association, or not by this workspace at all. Selecting one on
   * the workspace's behalf would print wrong legal wording on a tax document, and it would do it
   * silently, because a pre-selected field looks answered.
   *
   * Null means the campaign's office says nothing useful (a province with no regime modelled, a
   * municipal race, or no campaign jurisdiction declared), and nothing is shown.
   */
  protected readonly receiptRegimeHint = computed<CampaignReceiptRegimeHint | null>(() => {
    const campaign = this.campaignCtx.activeCampaign();
    const jurisdiction = campaign?.jurisdiction;
    if (!isJurisdictionId(jurisdiction)) return null;
    return receiptRegimeHintForCampaign(jurisdiction, campaign?.office_region ?? null);
  });

  /** The suggested regime's own label, for naming it in the hint. Null unless one is suggested. */
  protected readonly suggestedRegimeLabel = computed<string | null>(() => {
    const hint = this.receiptRegimeHint();
    return hint?.kind === 'suggested' ? RECEIPT_REGIMES[hint.regime].label : null;
  });

  /** Regime select change — narrow the raw DOM string to a known regime id (or none). */
  protected setReceiptRegime(value: string): void {
    this.receiptRegime.set(RECEIPT_REGIME_IDS.includes(value as ReceiptRegimeId) ? (value as ReceiptRegimeId) : '');
  }

  /** Upload the signatory's signature image; the file id is stored as a receipts.* setting. */
  protected async onSignatureSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.alerts.showError('Choose an image file (PNG or JPEG works best).');
      return;
    }
    this.uploadingSignature.set(true);
    try {
      // entityId '0': the signature belongs to workspace settings, not a record — the files
      // service tracks liveness through the receipts.signature_file_id setting itself.
      const registered = await this.filesSvc.uploadFileDirectly(file, {
        entityType: 'receipt_signature',
        entityId: '0',
      });
      this.receiptSignatureFileId.set(String(registered?.id ?? ''));
      this.alerts.showSuccess('Signature uploaded. Save the configuration to apply it.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t upload the signature. Try again.'));
    } finally {
      this.uploadingSignature.set(false);
    }
  }

  protected clearSignature(): void {
    this.receiptSignatureFileId.set('');
  }

  /** Open a SPECIMEN-watermarked sample PDF rendered from the saved settings. */
  protected async previewReceipt(): Promise<void> {
    const tab = openPendingWindow();
    this.previewingReceipt.set(true);
    try {
      const { pdfBase64 } = await this.receiptsSvc.previewReceipt();
      const bytes = Uint8Array.from(atob(pdfBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      tab.go(url);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      tab.close();
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t open the sample receipt. Try again.'));
    } finally {
      this.previewingReceipt.set(false);
    }
  }
}
