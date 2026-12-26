import type { ReceiptIssuerField } from '@common';
import type { Selectable, Transaction } from 'kysely';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';
import { ConflictError } from '../../../../errors/app-errors';
import type { ReceiptIssuerSnapshot } from '../../../../lib/pdf/receipt-pdf';
import { publicOrgName } from '../../../../lib/public-tenant';
import { logger } from '../../../../logger';
import {
  type ReceiptWorkspaceSettings,
  type DonorSnapshot,
  type ReceiptCampaignFacts,
  NO_CAMPAIGN,
  SERIAL_PAD,
} from './receipt-service.base';

import { ReceiptsService, type ReceiptsDeps } from './receipt-service.base';
import type { ReceiptSettingsService } from './receipt-settings.service';

/** What a document that is not an official receipt prints for a donor without a name. */
interface DonorNameOptions {
  emailAsName?: boolean;
  /** An email address the donor gave with a gift, for a record without one. */
  giftEmail?: string | null;
}

export class ReceiptLookupsService extends ReceiptsService {
  constructor(
    deps: ReceiptsDeps,
    private readonly settings: ReceiptSettingsService,
  ) {
    super(deps);
  }

  // ── Donor snapshot ──────────────────────────────────────────────────────────

  /**
   * Donor identity + mailing address frozen onto the receipt. Address priority: the donation
   * row's own snapshot (collected at gift time — required since 2026-08), then the person's
   * household. Null address → the caller blocks with "needs donor address" (legacy gifts only).
   *
   * `emailAsName` is for documents that are not official receipts: a donor without a name is then
   * named by their email address, or by `giftEmail` when their record has none.
   */
  public async resolveDonor(
    tenantId: string,
    // Nullable since fk_donation_receipts_person went SET NULL: a receipt can outlive its donor,
    // and reissue paths hand this the receipt's person_id. A null falls through to the donation's
    // own name/address snapshot, same as a person row that no longer exists.
    personId: string | null,
    donation?: Selectable<Models['donations']> | null,
    opts: DonorNameOptions = {},
  ): Promise<{ donor: DonorSnapshot | null; hasAddress: boolean }> {
    const person =
      personId == null ? undefined : await this.relatedRepo.findPersonWithHouseholdAddress(tenantId, personId);

    const email = person?.email ?? donation?.email ?? null;
    const fullName = [person?.first_name, person?.middle_names, person?.last_name]
      .concat(!person ? [donation?.first_name, donation?.last_name] : [])
      .filter((part): part is string => Boolean(part && part.trim()))
      .join(' ')
      .trim();
    const name = fullName || (opts.emailAsName ? (email ?? opts.giftEmail) : null);
    if (!name) return { donor: null, hasAddress: false };

    let line1: string | null = null;
    let line2: string | null = null;
    let city: string | null = null;
    let province: string | null = null;
    let postalCode: string | null = null;
    let country: string | null = null;

    if (donation?.street && donation.city) {
      line1 = donation.street;
      line2 = donation.apt;
      city = donation.city;
      province = donation.state;
      postalCode = donation.zip;
      country = donation.country;
    } else if (person && (person.street1 || person.street_num) && person.city) {
      line1 = [person.street_num, person.street1].filter(Boolean).join(' ') || null;
      line2 = [person.apt, person.street2].filter(Boolean).join(', ') || null;
      city = person.city;
      province = person.state ?? null;
      postalCode = person.zip ?? null;
      country = person.country ?? null;
    }

    return {
      donor: {
        name,
        email,
        line1,
        line2,
        city,
        province,
        postalCode,
        country,
      },
      hasAddress: Boolean(line1 && city),
    };
  }

  /**
   * Donor identity + mailing address for a receipt that covers several gifts. The household comes
   * first here, so correcting it corrects a reissued receipt. When it has no address, the newest of
   * `gifts` that has one supplies it: a gift never fills in the household of an existing contact.
   */
  public async resolveDonorForGifts(
    tenantId: string,
    personId: string | null,
    gifts: () => Promise<Selectable<Models['donations']>[]>,
    opts: DonorNameOptions = {},
  ): Promise<{ donor: DonorSnapshot | null; hasAddress: boolean }> {
    const fromHousehold = await this.resolveDonor(tenantId, personId, null, opts);
    if (fromHousehold.hasAddress) return fromHousehold;
    const newestAddressed = (await gifts())
      .filter((gift) => gift.street && gift.city)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
    return newestAddressed ? this.resolveDonor(tenantId, personId, newestAddressed, opts) : fromHousehold;
  }

  /**
   * Donor identity + mailing address for a new document about one gift after an earlier one was
   * cancelled. The household comes first here too: the gift keeps the address it was given with, so
   * reading that first would print a wrong address again.
   */
  public async resolveDonorForReplacement(
    tenantId: string,
    personId: string | null,
    gift: Selectable<Models['donations']>,
    opts: DonorNameOptions = {},
  ): Promise<{ donor: DonorSnapshot | null; hasAddress: boolean }> {
    const { donor, hasAddress } = await this.resolveDonorForGifts(tenantId, personId, () => Promise.resolve([gift]), {
      ...opts,
      giftEmail: gift.email,
    });
    return { donor: donor && { ...donor, email: donor.email ?? gift.email }, hasAddress };
  }

  /**
   * The issuer details frozen onto the receipt row (and printed), taken at issue time.
   *
   * Every value comes from the workspace `receipts.*` settings except the electoral district, which
   * the gift's campaign answers first — see {@link resolvedIssuerValue} for why that one field and
   * no other.
   *
   * Receipts already issued are untouched by any of this. The values are frozen into
   * `issuer_snapshot` here and re-read from the row when the PDF renders, so changing what the
   * resolution reads changes future receipts only. Nothing backfills or rewrites a stored snapshot.
   */
  public issuerSnapshot(
    settings: ReceiptWorkspaceSettings,
    campaign: ReceiptCampaignFacts = NO_CAMPAIGN,
  ): ReceiptIssuerSnapshot {
    const value = (field: ReceiptIssuerField): string | undefined =>
      this.settings.resolvedIssuerValue(settings, campaign, field) || undefined;
    return {
      org_legal_name: value('org_legal_name'),
      org_address: value('org_address'),
      registration_number: value('registration_number'),
      place_of_issue: value('place_of_issue'),
      signatory_name: value('signatory_name'),
      signatory_title: value('signatory_title'),
      agent_name: value('agent_name'),
      electoral_district: value('electoral_district'),
      polling_day: value('polling_day'),
    };
  }

  public formatNumber(prefix: string, year: number, serial: number): string {
    return `${prefix}-${year}-${String(serial).padStart(SERIAL_PAD, '0')}`;
  }

  /**
   * Load the gift's campaign once, for both the issuance rule and the electoral district.
   *
   * One query on purpose: the candidate-issuance check already had to read this row, so reading the
   * seat costs nothing extra. A gift with no campaign, or a campaign row that has since been
   * deleted, falls back to the workspace settings via {@link NO_CAMPAIGN}.
   */
  public async loadCampaignFacts(tenantId: string, campaignId: string | null): Promise<ReceiptCampaignFacts> {
    if (!campaignId) return NO_CAMPAIGN;
    const campaign = await this.relatedRepo.findCampaignKindAndSeat(tenantId, campaignId);
    if (!campaign) return NO_CAMPAIGN;
    const seat = campaign.seat_name?.trim();
    return { isElection: campaign.kind === 'election', electoralDistrict: seat ? seat : null };
  }

  /**
   * Campaign facts for a SET of covered gifts — the cumulative counterpart of
   * {@link loadCampaignFacts}.
   *
   * `isElection` is true when ANY covered gift belongs to an election-kind campaign: one candidate
   * gift on the document makes the regime's candidate rules apply to the whole document. Under a
   * regime whose candidate receipts are issued externally, a first issue never has one here (the
   * gather query excluded those gifts), and a reissue that has one is refused by `assertIssuable`.
   *
   * `electoralDistrict` is the covered election campaigns' seat only when they all agree on ONE
   * name — two different seats cannot both be printed on a single receipt, so disagreement falls
   * back to the workspace setting via `resolvedIssuerValue`, and to the missing-fields guard when
   * that setting is blank, keeping the guard and the printed receipt in agreement. A campaign row
   * that no longer exists contributes nothing, matching loadCampaignFacts' fallback.
   */
  public async cumulativeCampaignFacts(
    tenantId: string,
    donations: Selectable<Models['donations']>[],
    trx?: Transaction<Models>,
  ): Promise<ReceiptCampaignFacts> {
    const campaignIds = [...new Set(donations.map((d) => d.campaign_id).filter((id): id is string => id != null))];
    if (campaignIds.length === 0) return NO_CAMPAIGN;
    const campaigns = await this.relatedRepo.listCampaignKindsAndSeats(tenantId, campaignIds, trx);
    const election = campaigns.filter((c) => c.kind === 'election');
    if (election.length === 0) return NO_CAMPAIGN;
    const seats = new Set(election.map((c) => c.seat_name?.trim()).filter((s): s is string => Boolean(s)));
    return { isElection: true, electoralDistrict: seats.size === 1 ? ([...seats][0] ?? null) : null };
  }

  /**
   * The organization name an acknowledgement or statement prints: the receipting legal name when the
   * workspace has set one, otherwise the plain organization name every workspace has from signup.
   * The fallback is what lets an unconfigured workspace produce a usable document on day one.
   */
  public async resolveOrgName(tenantId: string, settings: ReceiptWorkspaceSettings): Promise<string> {
    if (settings.values.org_legal_name) return settings.values.org_legal_name;
    // Signup never writes the organization.name setting, so reading only that printed a blank org
    // name on a new workspace's first document. publicOrgName adds the tenant's own signup name as
    // the last resort — the same source the public /f/:slug pages use.
    return publicOrgName(tenantId);
  }

  /**
   * Lock the gifts a receipt is about to cover and refuse if a refund changed one since it was read.
   * A refund that arrives after the lock waits for this transaction, then cancels the new receipt.
   */
  public async assertGiftsUnchanged(
    trx: Transaction<Models>,
    tenantId: string,
    gifts: Selectable<Models['donations']>[],
  ): Promise<void> {
    const current = await this.donationsRepo.lockStatusAndKeptAmount(
      trx,
      tenantId,
      gifts.map((gift) => gift.id),
    );
    const unchanged = gifts.every((gift) => {
      const now = current.find((row) => row.id === gift.id);
      return now?.status === gift.status && now.kept_amount === gift.kept_amount;
    });
    if (!unchanged) {
      throw new ConflictError('This gift was refunded a moment ago. Reload the page and try again.');
    }
  }

  // ── Shared ──────────────────────────────────────────────────────────────────

  public async logActivity(
    // Undefined writes on the shared connection, outside any transaction.
    trx: Transaction<Models> | undefined,
    tenantId: string,
    userId: string,
    // NULL when the receipt's donor was deleted — the activity still records the receipt event.
    personId: string | null,
    // The gifts the receipt covers: the entry is on the page of each of them too.
    donationIds: readonly string[],
    activity: string,
  ): Promise<void> {
    const entry = {
      tenant_id: tenantId,
      user_id: userId,
      person_id: personId,
      donation_ids: donationIds,
      activity,
    };
    if (trx) return this.relatedRepo.insertGiftActivityBestEffort(entry, trx);
    try {
      await this.relatedRepo.insertGiftActivity(entry);
    } catch (err) {
      logger.error({ err }, 'Failed to write receipt activity log');
    }
  }
}
