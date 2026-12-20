import {
  RECEIPT_ISSUER_FIELD_LABELS,
  RECEIPT_REGIMES,
  type ReceiptIssuerField,
  type ReceiptRegimeId,
  type ReceiptRegimeSpec,
} from '@common';
import { PreconditionFailedError } from '../../../../errors/app-errors';
import { StorageService } from '../../../../lib/storage.service';
import { logger } from '../../../../logger';
import { type ReceiptWorkspaceSettings, type ReceiptCampaignFacts, NO_CAMPAIGN } from './receipt-service.base';

import { ReceiptsService } from './receipt-service.base';

export class ReceiptSettingsService extends ReceiptsService {
  // ── Settings ────────────────────────────────────────────────────────────────

  public async loadSettings(tenantId: string): Promise<ReceiptWorkspaceSettings> {
    const rows = await this.settingsRepo.getAllForTenant(tenantId);
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const str = (key: string): string => {
      const value = map.get(`receipts.${key}`);
      return typeof value === 'string' ? value.trim() : '';
    };
    const regime = str('regime');
    return {
      regime: regime && regime in RECEIPT_REGIMES ? (regime as ReceiptRegimeId) : null,
      numberPrefix: str('number_prefix') || 'R',
      values: {
        org_legal_name: str('org_legal_name'),
        org_address: str('org_address'),
        registration_number: str('registration_number'),
        signatory_name: str('signatory_name'),
        signatory_title: str('signatory_title'),
        signature_file_id: str('signature_file_id'),
        place_of_issue: str('place_of_issue'),
        agent_name: str('agent_name'),
        electoral_district: str('electoral_district'),
        polling_day: str('polling_day'),
      },
    };
  }

  /**
   * One issuer field's value at issue time: the gift's campaign if it can answer, else the
   * workspace setting.
   *
   * The electoral district is the only field a campaign answers, and the reasons the other nine
   * stay workspace-level are worth stating so nobody adds a tenth by analogy:
   *
   * - `polling_day` has no campaign column. A campaign's `enddate` is the end of the campaign, not
   *   a declared voting day, and a receipt that prints a guessed polling day is a compliance
   *   problem rather than a small inaccuracy.
   * - `place_of_issue` is where the issuing organization signs the receipt. `office_locality` is
   *   the municipality of the seat being contested — a different fact that happens to look similar.
   * - The remaining seven (legal name, address, registration number, signatory name and title,
   *   signature image, agent name) describe the organization that issues receipts. A campaign
   *   record holds none of them.
   */
  public resolvedIssuerValue(
    settings: ReceiptWorkspaceSettings,
    campaign: ReceiptCampaignFacts,
    field: ReceiptIssuerField,
  ): string {
    if (field === 'electoral_district' && campaign.electoralDistrict) return campaign.electoralDistrict;
    return settings.values[field] ?? '';
  }

  /**
   * Which regime fields are still missing (labels), for the settings banner and issue guards.
   *
   * This checks the RESOLVED value rather than the raw setting, so the guard and the printed
   * receipt can never disagree — a field the campaign answered is a field the receipt carries. It
   * changes nothing for the workspace settings banner: no regime lists `electoral_district` in
   * `requiredIssuerFields`. British Columbia asks for it in `candidateExtraFields` alone, and a
   * candidate gift always arrives with its campaign already loaded.
   */
  public missingFields(
    settings: ReceiptWorkspaceSettings,
    spec: ReceiptRegimeSpec,
    campaign: ReceiptCampaignFacts,
  ): string[] {
    const required = campaign.isElection
      ? [...spec.requiredIssuerFields, ...spec.candidateExtraFields]
      : spec.requiredIssuerFields;
    return required
      .filter((field) => !this.resolvedIssuerValue(settings, campaign, field))
      .map((field) => RECEIPT_ISSUER_FIELD_LABELS[field]);
  }

  /**
   * Prescribed fields that are absent but do NOT stop a receipt going out — currently the
   * signature image. Reported so the workspace knows; never fed to `assertIssuable`.
   */
  private advisoryMissingFields(settings: ReceiptWorkspaceSettings, spec: ReceiptRegimeSpec): string[] {
    return spec.advisoryIssuerFields
      .filter((field) => !settings.values[field])
      .map((field) => RECEIPT_ISSUER_FIELD_LABELS[field]);
  }

  /**
   * Whether this workspace is set up to issue official TAX receipts, and what is missing if not.
   *
   * None of this affects acknowledgements. Every gift is acknowledged the moment it is recorded,
   * in every workspace, whatever this reports — the two documents are independent, and a workspace
   * that never opens this settings page still thanks its donors.
   */
  public async getReceiptSettingsStatus(tenantId: string): Promise<{
    regime: ReceiptRegimeId | null;
    complete: boolean;
    missing: string[];
    advisory: string[];
    advisoryMessage: string | null;
    externalIssuance: boolean;
    message: string | null;
  }> {
    const settings = await this.loadSettings(tenantId);
    if (!settings.regime) {
      return {
        regime: null,
        complete: false,
        missing: ['receipting regime'],
        advisory: [],
        advisoryMessage: null,
        externalIssuance: false,
        message:
          'No receipting regime is chosen, so this workspace issues no official tax receipts. ' +
          'Every gift is still acknowledged by email, and donors receive a year-end giving summary.',
      };
    }
    const spec = RECEIPT_REGIMES[settings.regime];
    if (spec.issuance === 'external') {
      return {
        regime: settings.regime,
        complete: false,
        missing: [],
        advisory: [],
        advisoryMessage: null,
        externalIssuance: true,
        message: spec.externalExplanation ?? null,
      };
    }
    // Workspace-level status: no gift, so no campaign. NO_CAMPAIGN also means the candidate-only
    // extras are not reported here — they are checked per gift, against that gift's campaign.
    const missing = this.missingFields(settings, spec, NO_CAMPAIGN);
    const advisory = this.advisoryMissingFields(settings, spec);
    return {
      regime: settings.regime,
      complete: missing.length === 0,
      missing,
      advisory,
      advisoryMessage: advisory.length
        ? `This regime prescribes a ${advisory.join(', ')} on receipts. Receipts still issue without one — ` +
          'add it if your organization wants it printed.'
        : null,
      externalIssuance: false,
      message: missing.length ? `Missing: ${missing.join(', ')}.` : null,
    };
  }

  // ── Issuance ────────────────────────────────────────────────────────────────

  /**
   * Everything that must be true before this workspace may issue ANY official receipt.
   * Returns the pieces issuance needs; throws PreconditionFailedError with a fix-it message.
   */
  public async assertIssuable(
    tenantId: string,
    campaign: ReceiptCampaignFacts,
  ): Promise<{ settings: ReceiptWorkspaceSettings; spec: ReceiptRegimeSpec }> {
    const settings = await this.loadSettings(tenantId);
    if (!settings.regime) {
      throw new PreconditionFailedError(
        'Choose a receipting regime in Workspace settings → Donations before issuing receipts.',
      );
    }
    const spec = RECEIPT_REGIMES[settings.regime];
    if (spec.issuance === 'external') {
      throw new PreconditionFailedError(
        spec.externalExplanation ??
          'This regime’s receipts are issued by the electoral authority, not by this workspace.',
      );
    }
    if (campaign.isElection && spec.candidateIssuance === 'external') {
      throw new PreconditionFailedError(
        spec.candidateExternalExplanation ??
          'Candidate-campaign contributions are receipted by the electoral authority.',
      );
    }
    const missing = this.missingFields(settings, spec, campaign);
    if (missing.length > 0) {
      throw new PreconditionFailedError(
        `Finish receipt setup in Workspace settings → Donations. Missing: ${missing.join(', ')}.`,
      );
    }
    return { settings, spec };
  }

  /** The signatory's facsimile signature from the files service (tenant-scoped). */
  public async loadSignatureImage(tenantId: string, fileId: string | null): Promise<Buffer | null> {
    if (!fileId) return null;
    const file = await this.relatedRepo.findFileStorageKey(tenantId, fileId);
    if (!file) return null;
    try {
      return await new StorageService().download(file.storage_key);
    } catch (err) {
      logger.warn({ err, tenantId, fileId }, 'Receipt signature image could not be downloaded');
      return null;
    }
  }

  /**
   * Whether this workspace can issue official cumulative TAX receipts at all, evaluated once per
   * year-end batch execution rather than once per donor.
   *
   * Returns the settings when it can, null when it cannot — no regime chosen, the regime hands
   * issuance to the electoral authority, or a required issuer field is blank. Null is not a failure:
   * the batch then sends every donor a giving summary instead, which is the correct document for a
   * workspace that does not issue tax receipts.
   */
  public async cumulativeIssuanceSettings(tenantId: string): Promise<ReceiptWorkspaceSettings | null> {
    try {
      // NO_CAMPAIGN: the workspace-level gate only. Per-donor campaign rules — excluding candidate
      // gifts the electoral authority receipts, requiring the candidate extra fields — are enforced
      // inside insertCumulativeReceipt against each donor's actual covered gifts.
      const { settings } = await this.assertIssuable(tenantId, NO_CAMPAIGN);
      return settings;
    } catch (err) {
      if (err instanceof PreconditionFailedError) return null;
      throw err;
    }
  }
}
