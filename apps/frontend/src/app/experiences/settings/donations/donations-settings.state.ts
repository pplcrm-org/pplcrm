import { Injectable, effect, inject, signal, untracked, type WritableSignal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import {
  DEFAULT_DONATION_LIMIT_DOLLARS,
  RECEIPT_REGIME_IDS,
  STRIPE_CONNECT_COUNTRIES,
  type ReceiptRegimeId,
  type SettingsEntryType,
  type StripeConnectCountry,
} from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { DonationsService } from '../../../services/api/donations-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { SettingsService } from '../services/settings-service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import type { DonationPeriod, ResidencyContext, StripeConnectStatus, TaxCreditTier } from './donations-settings.model';

const ALLOWED_COUNTRIES_KEY = 'donations.allowed_countries';
const ALLOWED_REGIONS_KEY = 'donations.allowed_regions';
const DEFAULT_RECEIPT_NUMBER_PREFIX = 'R';

/** One setting that the page's Save writes. */
interface PageSetting {
  readonly key: string;
  /** The value on the page, in the form Save sends. */
  shown(): unknown;
  /** The stored value in that same form, or the default the page shows when nothing is stored. */
  stored(): unknown;
  /** Puts the stored value, or that default, on the page. */
  show(): void;
}

/**
 * The state of one open donations settings page that the page and its cards share, and the
 * page-level actions on it: the first load, reset and save.
 *
 * Provided by `DonationsSettingsComponent` (not at the root), so each open page gets its own
 * instance and the card components under it (`parts/`) inject that same one.
 *
 * Three kinds of thing are held here rather than in a card:
 *
 * - The settings values that the page's one `save()` writes (the changed ones only) and its one
 *   `reset()` reloads: the fallback limit, the residency restriction with its countries and regions,
 *   the tax credit tiers and the receipts configuration. Each card edits its own values in place; nothing is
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
  /** Null until it has been read. That is not "not connected": see `stripeLoad.failed()`. */
  public readonly stripeStatus = signal<StripeConnectStatus | null>(null);
  public readonly stripeLoad = createLoadingGate();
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
  public readonly receiptNumberPrefix = signal(DEFAULT_RECEIPT_NUMBER_PREFIX);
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

  /** The settings that Save writes and Reset puts back: which signal shows each one, and its two forms. */
  private readonly pageSettings: readonly PageSetting[] = [
    this.pageSetting('donations.limit', this.donationLimit, parseLimit, Number),
    this.pageSetting('donations.restrict_residency', this.restrictResidency, (raw) => raw === true, Boolean),
    this.pageSetting(ALLOWED_COUNTRIES_KEY, this.selectedCountries, codesOr('CA'), joinCodes),
    this.pageSetting(ALLOWED_REGIONS_KEY, this.selectedRegions, codesOr('ON'), joinCodes),
    this.pageSetting('donations.tax_credit_tiers', this.taxCreditTiers, parseTiers, JSON.stringify),
    // Receipts: issuer details are snapshotted onto each receipt at issue time, so editing
    // these never rewrites an already-issued receipt.
    this.pageSetting('receipts.regime', this.receiptRegime, parseRegime, String),
    this.textSetting('receipts.org_legal_name', this.receiptOrgName),
    this.textSetting('receipts.org_address', this.receiptOrgAddress),
    this.textSetting('receipts.registration_number', this.receiptRegNumber),
    this.textSetting('receipts.signatory_name', this.receiptSignatoryName),
    this.textSetting('receipts.signatory_title', this.receiptSignatoryTitle),
    this.textSetting('receipts.signature_file_id', this.receiptSignatureFileId),
    this.textSetting('receipts.number_prefix', this.receiptNumberPrefix, DEFAULT_RECEIPT_NUMBER_PREFIX),
    this.textSetting('receipts.place_of_issue', this.receiptPlaceOfIssue),
    this.textSetting('receipts.agent_name', this.receiptAgentName),
    this.textSetting('receipts.electoral_district', this.receiptElectoralDistrict),
    this.textSetting('receipts.polling_day', this.receiptPollingDay),
  ];

  /** Per key, the stored value as it was when the page last took it over. An edit is a difference from it. */
  private readonly storedValues = signal<ReadonlyMap<string, unknown>>(new Map());

  constructor() {
    // The settings page reads the settings again when this section opens, and every save answers with
    // all of them, so values can arrive while the page is in use.
    effect(() => {
      this.settingsSvc.snapshotSignal();
      untracked(() => this.showStoredValues());
    });
  }

  /** Loads everything the page shows. Called once, by the page, when it is created. */
  public async loadOnInit(): Promise<void> {
    // Handle the Stripe-hosted onboarding return redirect (same pattern as the mailbox connects).
    const params = this.route.snapshot.queryParamMap;
    if (params.has('stripe_connected')) {
      this.alerts.showSuccess('Stripe onboarding complete. Verifying your account status…');
    } else if (params.has('stripe_refresh')) {
      this.alerts.showError('Stripe setup was interrupted. You can continue it below.');
    }

    // The receipting hint reads the active campaign's declared office, so the context has to be
    // loaded. A failure here costs the hint only; every setting on the page still works.
    try {
      await this.campaignCtx.ensureLoaded();
    } catch (err) {
      console.error('Failed to load campaign context for the receipting hint', err);
    }

    await this.settingsSvc.load();
    this.showStoredValues();
    await this.loadStripeStatus();
    await this.loadPeriods();
    await this.loadResidencyContext();
  }

  /** Reads the Stripe connection status. Also called by the Stripe card after a disconnect and for its Try again. */
  public async loadStripeStatus(): Promise<void> {
    const end = this.stripeLoad.begin();
    try {
      // With nothing on screen the card itself says that the status could not be read.
      const status = await this.donationsSvc.getStripeConnectStatus({ skipErrorHandler: !this.stripeStatus() });
      this.stripeStatus.set(status);
    } catch (err) {
      console.error('Failed to load the Stripe connection status', err);
      this.stripeLoad.fail(loadFailureReason(err));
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
      this.donationPeriods.set(periods);
      this.periodsLoadFailed.set(false);
    } catch {
      // Could not load — leave any previously-loaded periods in place, but flag it so the empty
      // state (if the list is in fact empty) doesn't claim "no periods exist" when the truth is
      // "we don't know".
      this.periodsLoadFailed.set(true);
    }
  }

  /** True while a value on the page differs from the stored one. */
  public hasUnsavedChanges(): boolean {
    return this.pageSettings.some((setting) => this.isEdited(setting));
  }

  private isEdited(setting: PageSetting): boolean {
    const stored = this.storedValues();
    return stored.has(setting.key) && !Object.is(setting.shown(), stored.get(setting.key));
  }

  /** Shows the stored values. A setting the user has edited keeps the edit, unless edits are discarded. */
  private showStoredValues(discardEdits = false): void {
    const outdated = this.pageSettings.filter((setting) => discardEdits || !this.isEdited(setting));
    for (const setting of outdated) setting.show();
    this.storedValues.set(new Map(this.pageSettings.map((setting) => [setting.key, setting.stored()])));
    this.residencyAcknowledged.set(this.settingsSvc.getValue('donations.residency_acknowledged') === true);
  }

  private pageSetting<T>(
    key: string,
    value: WritableSignal<T>,
    parse: (raw: unknown) => T,
    serialize: (value: T) => unknown,
  ): PageSetting {
    const read = (): T => parse(this.settingsSvc.getValue(key));
    return {
      key,
      shown: () => serialize(value()),
      stored: () => serialize(read()),
      show: () => value.set(read()),
    };
  }

  private textSetting(key: string, value: WritableSignal<string>, fallback = ''): PageSetting {
    const parse = (raw: unknown): string => (typeof raw === 'string' ? raw : fallback);
    return this.pageSetting(key, value, parse, (text) => text.trim() || fallback);
  }

  /** Puts every setting on the page back to its saved value. */
  public reset(): void {
    this.discardChanges();
    this.alerts.showSuccess('Settings reset to saved values');
  }

  /** The same without a message, for leaving the page after "Discard changes". */
  public discardChanges(): void {
    this.showStoredValues(true);
  }

  /**
   * True for an allowed country or region that the page shows but nobody ever stored, while the
   * residency rule is on. The server reads a missing list as "no restriction", so the rule would
   * refuse nobody although the page names a country and a region.
   */
  private isUnstoredResidencyDefault(setting: PageSetting): boolean {
    return (
      this.restrictResidency() &&
      (setting.key === ALLOWED_COUNTRIES_KEY || setting.key === ALLOWED_REGIONS_KEY) &&
      this.settingsSvc.getValue(setting.key) === undefined
    );
  }

  /**
   * Sends these settings and shows what the server answers. Also used by the residency card's confirm
   * control. The fields stay open meanwhile, so an edit is measured against what was sent: a value the
   * user put back to the old stored one during the save is a new edit too, and stays on the page.
   */
  public async store(entries: SettingsEntryType[]): Promise<void> {
    await this.settingsSvc.upsert(entries);
    this.storedValues.update(
      (stored) => new Map([...stored, ...entries.map((entry) => [entry.key, entry.value] as const)]),
    );
    this.showStoredValues();
  }

  /**
   * Saves the settings changed on this page. The others are not sent, because another admin can have
   * changed them since this page read them.
   *
   * The residency confirmation is NOT written here: it is a deliberate, explicit confirmation made
   * from the residency card's own "Confirm residency settings" control (confirmResidency() in the
   * residency card), not a side effect of saving unrelated fields like the receipts configuration.
   * Stripe holds no keys either; its connection is managed by the Connect onboarding buttons.
   */
  public async save(): Promise<void> {
    const limit = Number(this.donationLimit());
    if (!Number.isFinite(limit) || limit <= 0) {
      this.alerts.showError(
        'The fallback donation limit must be at least 1.00. It can’t be turned off, and a blank or zero value would refuse every donation.',
      );
      return;
    }

    this.isSaving.set(true);
    try {
      const entries = this.pageSettings
        .filter((setting) => this.isEdited(setting) || this.isUnstoredResidencyDefault(setting))
        .map((setting) => ({ key: setting.key, value: setting.shown() }));

      await this.store(entries);
      this.alerts.showSuccess('Donation settings saved.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save the donation settings. Try again.'));
    } finally {
      this.isSaving.set(false);
    }
  }
}

function parseLimit(raw: unknown): number {
  return raw === undefined ? DEFAULT_DONATION_LIMIT_DOLLARS : Number(raw);
}

/** Reads a stored comma-separated list of country or region codes; `unstored` is shown when there is none. */
function codesOr(unstored: string): (raw: unknown) => string[] {
  return (raw) =>
    (typeof raw === 'string' ? raw : unstored)
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean);
}

function joinCodes(codes: string[]): string {
  return codes.join(',');
}

function parseRegime(raw: unknown): '' | ReceiptRegimeId {
  return RECEIPT_REGIME_IDS.find((id) => id === raw) ?? '';
}

/** This page stores the tiers as JSON text. A plain list is read too. */
function parseTiers(raw: unknown): TaxCreditTier[] {
  let tiers: unknown = raw;
  if (typeof raw === 'string') {
    try {
      tiers = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(tiers) ? tiers.filter(isTaxCreditTier).sort((a, b) => a.limit - b.limit) : [];
}

function isTaxCreditTier(value: unknown): value is TaxCreditTier {
  return (
    typeof value === 'object' &&
    value !== null &&
    'limit' in value &&
    typeof value.limit === 'number' &&
    'rate' in value &&
    typeof value.rate === 'number'
  );
}
