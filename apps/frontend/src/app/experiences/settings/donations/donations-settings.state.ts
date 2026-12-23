import { Injectable, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import {
  DEFAULT_DONATION_LIMIT_DOLLARS,
  RECEIPT_REGIME_IDS,
  STRIPE_CONNECT_COUNTRIES,
  type ReceiptRegimeId,
  type StripeConnectCountry,
} from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { DonationsService } from '../../../services/api/donations-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { SettingsService } from '../services/settings-service';
import type { DonationPeriod, ResidencyContext, StripeConnectStatus, TaxCreditTier } from './donations-settings.model';

/**
 * The state of one open donations settings page that the page and its cards share, and the
 * page-level actions on it: the first load, reset and save.
 *
 * Provided by `DonationsSettingsComponent` (not at the root), so each open page gets its own
 * instance and the card components under it (`parts/`) inject that same one.
 *
 * Three kinds of thing are held here rather than in a card:
 *
 * - The settings values that the page's one `save()` writes and its one `reset()` reloads: the
 *   fallback limit, the residency restriction with its countries and regions, the tax credit
 *   tiers and the receipts configuration. Each card edits its own values in place; nothing is
 *   copied into a card and copied back.
 * - What the first load fetches in a fixed order: the Stripe connection status, the donation
 *   periods and the residency context. The cards that show them call the same loaders again after
 *   their own changes.
 * - The residency confirmation, which the page's "Donations are paused" banner and the residency
 *   card both show.
 *
 * A signal that only one card reads (a spinner flag, a draft of a new period or tier) is in that
 * card's component, not here.
 */
@Injectable()
export class DonationsSettingsState {
  private readonly settingsSvc = inject(SettingsService);
  private readonly alerts = inject(AlertService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly route = inject(ActivatedRoute);
  /** The receipts card's hint reads the active campaign's declared office; the first load fetches it. */
  private readonly campaignCtx = inject(CampaignContextService);

  private readonly _loading = createLoadingGate();

  // Stripe Connect: no tenant-held keys — the tenant onboards on Stripe and we track status only.
  public readonly stripeStatus = signal<StripeConnectStatus | null>(null);
  public readonly stripeConnectCountries = STRIPE_CONNECT_COUNTRIES;
  public readonly stripeCountry = signal<StripeConnectCountry>('US');

  // Residency gate: donations stay paused until the tenant confirms residency restrictions once.
  public readonly residencyAcknowledged = signal(false);
  public readonly residencyContext = signal<ResidencyContext | null>(null);

  public readonly donationLimit = signal(DEFAULT_DONATION_LIMIT_DOLLARS);
  public readonly restrictResidency = signal(false);
  public readonly taxCreditTiers = signal<TaxCreditTier[]>([]);

  // ── Receipts (CRA charitable / Canadian political regimes) ──────────────────
  public readonly receiptRegime = signal<'' | ReceiptRegimeId>('');
  public readonly receiptOrgName = signal('');
  public readonly receiptOrgAddress = signal('');
  public readonly receiptRegNumber = signal('');
  public readonly receiptSignatoryName = signal('');
  public readonly receiptSignatoryTitle = signal('');
  public readonly receiptSignatureFileId = signal('');
  public readonly receiptNumberPrefix = signal('R');
  public readonly receiptPlaceOfIssue = signal('');
  public readonly receiptAgentName = signal('');
  public readonly receiptElectoralDistrict = signal('');
  public readonly receiptPollingDay = signal('');

  // Donation periods
  public readonly donationPeriods = signal<DonationPeriod[]>([]);
  /** True when the last load attempt failed, so the empty state can say "couldn't load" instead
   * of the confident (and possibly false) "no periods exist". */
  public readonly periodsLoadFailed = signal(false);

  // New multi-country autocomplete & states checkboxes
  public readonly selectedCountries = signal<string[]>([]);
  public readonly selectedRegions = signal<string[]>([]);

  public readonly isSaving = signal(false);

  /** Loads everything the page shows. Called once, by the page, when it is created. */
  public async loadOnInit(): Promise<void> {
    // Handle the Stripe-hosted onboarding return redirect (same pattern as the mailbox connects).
    const params = this.route.snapshot.queryParamMap;
    if (params.has('stripe_connected')) {
      this.alerts.showSuccess('Stripe onboarding complete. Verifying your account status…');
    } else if (params.has('stripe_refresh')) {
      this.alerts.showError('Stripe onboarding was interrupted — resume it below when you are ready.');
    }

    // The receipting hint reads the active campaign's declared office, so the context has to be
    // loaded. A failure here costs the hint only; every setting on the page still works.
    try {
      await this.campaignCtx.ensureLoaded();
    } catch (err) {
      console.error('Failed to load campaign context for the receipting hint', err);
    }

    await this.settingsSvc.load();
    this.loadValues();
    await this.loadStripeStatus();
    await this.loadPeriods();
    await this.loadResidencyContext();
  }

  /** Reads the Stripe connection status. Also called by the Stripe card after a disconnect. */
  public async loadStripeStatus(): Promise<void> {
    const end = this._loading.begin();
    try {
      const status = await this.donationsSvc.getStripeConnectStatus();
      this.stripeStatus.set(status);
    } catch {
      // non-fatal — the card falls back to its "not connected" state
    } finally {
      end();
    }
  }

  private async loadResidencyContext(): Promise<void> {
    const end = this._loading.begin();
    try {
      const ctx = await this.donationsSvc.getResidencyContext();
      this.residencyContext.set(ctx);
      // Default the Connect country select to the org's country when it's one Stripe supports.
      const match = this.stripeConnectCountries.find((c) => c.code === ctx.country);
      if (match) {
        this.stripeCountry.set(match.code);
      }
    } catch {
      // non-fatal — the disclaimers simply stay in their fail-safe (shown) state
    } finally {
      end();
    }
  }

  /** Reads the donation periods. Also called by the periods card after each of its changes. */
  public async loadPeriods(): Promise<void> {
    try {
      const periods = await this.donationsSvc.getDonationPeriods();
      this.donationPeriods.set(periods as any);
      this.periodsLoadFailed.set(false);
    } catch {
      // Could not load — leave any previously-loaded periods in place, but flag it so the empty
      // state (if the list is in fact empty) doesn't claim "no periods exist" when the truth is
      // "we don't know".
      this.periodsLoadFailed.set(true);
    }
  }

  private loadValues() {
    this.donationLimit.set(this.settingsSvc.getValue<number>('donations.limit', DEFAULT_DONATION_LIMIT_DOLLARS));
    this.restrictResidency.set(this.settingsSvc.getValue<boolean>('donations.restrict_residency', false));
    this.residencyAcknowledged.set(this.settingsSvc.getValue<boolean>('donations.residency_acknowledged', false));

    // Load countries
    const countriesStr = this.settingsSvc.getValue<string>('donations.allowed_countries', 'CA');
    const parsedCountries = countriesStr
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    this.selectedCountries.set(parsedCountries);

    // Load regions (provinces / states)
    const regionsStr = this.settingsSvc.getValue<string>('donations.allowed_regions', 'ON');
    const parsedRegions = regionsStr
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
    this.selectedRegions.set(parsedRegions);

    // Receipts
    const regime = this.settingsSvc.getValue<string>('receipts.regime', '');
    this.receiptRegime.set(RECEIPT_REGIME_IDS.includes(regime as ReceiptRegimeId) ? (regime as ReceiptRegimeId) : '');
    this.receiptOrgName.set(this.settingsSvc.getValue<string>('receipts.org_legal_name', ''));
    this.receiptOrgAddress.set(this.settingsSvc.getValue<string>('receipts.org_address', ''));
    this.receiptRegNumber.set(this.settingsSvc.getValue<string>('receipts.registration_number', ''));
    this.receiptSignatoryName.set(this.settingsSvc.getValue<string>('receipts.signatory_name', ''));
    this.receiptSignatoryTitle.set(this.settingsSvc.getValue<string>('receipts.signatory_title', ''));
    this.receiptSignatureFileId.set(this.settingsSvc.getValue<string>('receipts.signature_file_id', ''));
    this.receiptNumberPrefix.set(this.settingsSvc.getValue<string>('receipts.number_prefix', 'R'));
    this.receiptPlaceOfIssue.set(this.settingsSvc.getValue<string>('receipts.place_of_issue', ''));
    this.receiptAgentName.set(this.settingsSvc.getValue<string>('receipts.agent_name', ''));
    this.receiptElectoralDistrict.set(this.settingsSvc.getValue<string>('receipts.electoral_district', ''));
    this.receiptPollingDay.set(this.settingsSvc.getValue<string>('receipts.polling_day', ''));

    // Load tax tiers
    const tiersRaw = this.settingsSvc.getValue<any>('donations.tax_credit_tiers', []);
    let parsedTiers: TaxCreditTier[] = [];
    if (typeof tiersRaw === 'string') {
      try {
        parsedTiers = JSON.parse(tiersRaw);
      } catch {
        parsedTiers = [];
      }
    } else if (Array.isArray(tiersRaw)) {
      parsedTiers = tiersRaw;
    }
    this.taxCreditTiers.set(parsedTiers.sort((a, b) => a.limit - b.limit));
  }

  /** Puts every setting on the page back to its saved value. */
  public reset(): void {
    this.loadValues();
    this.alerts.showSuccess('Settings reset to saved values');
  }

  /** Saves every setting on the page except the residency confirmation. */
  public async save(): Promise<void> {
    const limit = Number(this.donationLimit());
    if (!Number.isFinite(limit) || limit <= 0) {
      this.alerts.showError(
        'The fallback donation limit must be at least 1.00 — it has no "no limit" option, so a cleared or zero value would refuse every donation.',
      );
      return;
    }

    this.isSaving.set(true);
    try {
      // Stripe holds no keys — its connection is managed by the Connect onboarding buttons, not
      // this save. The residency acknowledgment is NOT written here: it is a deliberate,
      // explicit confirmation made from the residency card's own "Confirm residency settings"
      // control (confirmResidency() in the residency card), not a side effect of saving unrelated fields like
      // the receipts configuration.
      const entries = [
        { key: 'donations.limit', value: limit },
        { key: 'donations.restrict_residency', value: this.restrictResidency() },
        { key: 'donations.allowed_countries', value: this.selectedCountries().join(',') },
        { key: 'donations.allowed_regions', value: this.selectedRegions().join(',') },
        { key: 'donations.tax_credit_tiers', value: JSON.stringify(this.taxCreditTiers()) },
        // Receipts: issuer details are snapshotted onto each receipt at issue time, so editing
        // these never rewrites an already-issued receipt.
        { key: 'receipts.regime', value: this.receiptRegime() },
        { key: 'receipts.org_legal_name', value: this.receiptOrgName().trim() },
        { key: 'receipts.org_address', value: this.receiptOrgAddress().trim() },
        { key: 'receipts.registration_number', value: this.receiptRegNumber().trim() },
        { key: 'receipts.signatory_name', value: this.receiptSignatoryName().trim() },
        { key: 'receipts.signatory_title', value: this.receiptSignatoryTitle().trim() },
        { key: 'receipts.signature_file_id', value: this.receiptSignatureFileId() },
        { key: 'receipts.number_prefix', value: this.receiptNumberPrefix().trim() || 'R' },
        { key: 'receipts.place_of_issue', value: this.receiptPlaceOfIssue().trim() },
        { key: 'receipts.agent_name', value: this.receiptAgentName().trim() },
        { key: 'receipts.electoral_district', value: this.receiptElectoralDistrict().trim() },
        { key: 'receipts.polling_day', value: this.receiptPollingDay().trim() },
      ];

      await this.settingsSvc.upsert(entries);
      this.alerts.showSuccess('Donation settings saved.');
    } catch (err) {
      this.alerts.showError(
        err instanceof Error && err.message ? err.message : 'Failed to save donations configuration',
      );
    } finally {
      this.isSaving.set(false);
    }
  }
}
