import type { ReceiptIssuerField, ReceiptRegimeId } from '@common';

import type { DonationRelatedRepo } from '../../repositories/donation-related.repo';
import type { DonationsRepo } from '../../repositories/donations.repo';
import type { ReceiptsRepo } from '../../repositories/receipts.repo';
import type { SettingsRepo } from '../../../settings/repositories/settings.repo';
import { PreconditionFailedError } from '../../../../errors/app-errors';

/** The receipts.* workspace settings, loaded in one pass. Client-readable — nothing secret. */
export interface ReceiptWorkspaceSettings {
  regime: ReceiptRegimeId | null;
  numberPrefix: string;
  values: Partial<Record<ReceiptIssuerField, string>>;
}

export interface DonorSnapshot {
  name: string;
  email: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  province: string | null;
  postalCode: string | null;
  country: string | null;
}

export type IssueOptions = {
  advantageCents?: number;
  advantageDescription?: string;
};

/**
 * What the gift's own campaign contributes to a receipt.
 *
 * Two unrelated questions are answered from one row, which is why this is a single fetch:
 *
 * - `isElection` picks the issuance rule. Some regimes hand candidate receipting to the electoral
 *   authority (Ontario) and some require extra fields for candidates (British Columbia).
 * - `electoralDistrict` is the seat this campaign is contesting (`campaigns.seat_name`). It beats
 *   the workspace `receipts.electoral_district` setting, because that setting is ONE value for the
 *   whole workspace: a workspace running two campaigns in two seats can only store one of them, so
 *   for at least one of those campaigns the workspace value is simply wrong.
 */
export interface ReceiptCampaignFacts {
  isElection: boolean;
  /** `campaigns.seat_name`, trimmed. Null when the seat is at large, unnamed, or there is no campaign. */
  electoralDistrict: string | null;
}

/** The answer for a gift with no campaign, and the default everywhere a campaign cannot apply. */
export const NO_CAMPAIGN: ReceiptCampaignFacts = { isElection: false, electoralDistrict: null };

export const SERIAL_PAD = 5;

/** The one currency these gifts share. Amounts in different currencies cannot be added up. */
export function sharedCurrency(gifts: readonly { currency: string }[]): string {
  const currencies = [...new Set(gifts.map((gift) => gift.currency))];
  const [currency] = currencies;
  if (!currency || currencies.length > 1) {
    throw new PreconditionFailedError(
      `These gifts are in more than one currency (${currencies.join(', ')}), so they cannot share one document. Issue a receipt for each gift instead.`,
    );
  }
  return currency;
}

/** Postgres unique-violation (SQLSTATE 23505) — same probe as settings/controller.ts. */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === '23505';
}

/** The repositories every receipt service works with; the controller builds one set. */
export interface ReceiptsDeps {
  repo: ReceiptsRepo;
  settingsRepo: SettingsRepo;
  donationsRepo: DonationsRepo;
  relatedRepo: DonationRelatedRepo;
}

/** Base of the receipt services: holds the shared repositories under the names the code uses. */
export abstract class ReceiptsService {
  protected readonly settingsRepo: SettingsRepo;
  protected readonly donationsRepo: DonationsRepo;
  protected readonly relatedRepo: DonationRelatedRepo;
  private readonly repo: ReceiptsRepo;

  constructor(deps: ReceiptsDeps) {
    this.repo = deps.repo;
    this.settingsRepo = deps.settingsRepo;
    this.donationsRepo = deps.donationsRepo;
    this.relatedRepo = deps.relatedRepo;
  }

  protected getRepo(): ReceiptsRepo {
    return this.repo;
  }
}
