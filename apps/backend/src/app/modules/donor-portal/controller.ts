import type { Selectable, Transaction } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { BadRequestError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { getConnectedAccountId } from '../donations/stripe-connect';
import { isAlreadyCancelledInStripe } from '../donations/controller';
import { DonationsService } from '../donations/services/donations.service';
import { HouseholdsService } from '../households/services/households.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { formatPledgeAmount, pledgeChangeMail, type PledgeChange } from './pledge-change-mail';
import { EmailOptOutsRepo } from '../../lib/email-opt-outs.repo';
import { DonorPortalRepo } from './repositories/donor-portal.repo';
import { PortalLinksRepo, type MintedPortalLink, type ResolvedPortalLink } from './repositories/portal-links.repo';
import { publicOrgName } from '../../lib/public-tenant';
import { inSavepoint } from '../../lib/savepoint';
import { signedFileDownloadUrl } from '../../lib/signed-download';
import { assertPlanFeature } from '../../lib/plan-gate';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import { dateColumnString } from '../../lib/pdf/pdf-common';
import { donorPortalUrl, withParam } from './portal-url';
import {
  isWithinOnlineDonationLimits,
  onlineDonationAmountMessage,
  toWorkspaceCurrency,
  type IAuthKeyPayload,
} from '@common';

/** How long an email about a changed gift keeps waiting when the workspace may not send right now. */
const CHANGE_EMAIL_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

const SUBSCRIPTION_SAVEPOINT = 'portal_subscription';

const MS_PER_SECOND = 1000;

/**
 * What confirming a card page did: `ok` when the gift uses the card of that page, `superseded` when
 * the page is older than the last one confirmed for the gift, so that its card was not used.
 */
export type CardUpdateStatus = 'ok' | 'superseded';

/** What the /g/:token page renders. Everything in here is the donor's OWN data only. */
export interface DonorPortalSummary {
  org_name: string;
  first_name: string | null;
  donations: Array<{
    id: string;
    amount_cents: number;
    /** Part of `amount_cents` that was given back; 0 unless the gift was partly refunded. */
    refunded_amount_cents: number;
    currency: string;
    date: string;
    method: string;
    status: string;
    refunded_at: string | null;
  }>;
  pledges: Array<{
    id: string;
    monthly_amount_cents: number;
    currency: string;
    status: string;
    started_at: string;
    next_billing_date: string | null;
    cancelled_at: string | null;
    can_manage_card: boolean;
  }>;
  receipts: Array<{ id: string; kind: string; number: string | null; year: number | null; pdf_ready: boolean }>;
  address: { street: string; apt: string; city: string; state: string; zip: string; country: string } | null;
  address_shared: boolean;
  subscriptions: Array<{ campaign_id: string; campaign_name: string; status: string }>;
  email_suppressed: boolean;
  volunteer_interest: boolean;
  yard_sign: { status: string } | null;
}

/** Only a gift that is still being charged has an amount to change. */
function assertAmountCanChange(status: string): void {
  if (status !== 'active' && status !== 'past_due') {
    throw new PreconditionFailedError('This monthly gift is no longer active, so its amount cannot change.');
  }
}

/**
 * The donor self-service portal: everything behind /g/:token. The bearer token resolves the
 * tenant AND the person (PortalLinksRepo.resolveByToken); every query below is then scoped by
 * that resolved tenant_id. Donor-initiated writes are attributed to the workspace's admin user
 * (tenants.admin_id — the same fallback actor the Stripe webhook worker uses), with activity
 * strings that name the portal so the history stays honest about who really acted.
 */
export class DonorPortalController {
  private readonly linksRepo = new PortalLinksRepo();
  private readonly repo = new DonorPortalRepo();
  private readonly optOuts = new EmailOptOutsRepo();
  private readonly donations = new DonationsService();

  public resolveToken(token: string): Promise<ResolvedPortalLink | null> {
    return this.linksRepo.resolveByToken(token);
  }

  /** The system actor for donor-initiated writes. */
  private async adminUserId(tenantId: string): Promise<string> {
    const row = await this.repo.findTenantAdminId(tenantId);
    if (!row?.admin_id) throw new NotFoundError('Workspace not found.');
    return String(row.admin_id);
  }

  private async logDonorActivity(tenantId: string, personId: string, text: string): Promise<void> {
    try {
      const actor = await this.adminUserId(tenantId);
      await this.repo.insertPersonActivity({
        tenant_id: tenantId,
        user_id: actor,
        person_id: personId,
        activity: text,
      });
    } catch (err) {
      logger.error({ err, tenantId, personId }, '[donor-portal] Failed to write activity log entry');
    }
  }

  // ── The summary read ────────────────────────────────────────────────────────

  public async getSummary(link: ResolvedPortalLink): Promise<DonorPortalSummary> {
    const { tenant_id, person_id } = link;

    const person = await this.repo.findPersonForSummary(tenant_id, person_id);
    if (!person) throw new NotFoundError('Not found.');

    const [orgName, donations, pledges, receipts] = await Promise.all([
      publicOrgName(tenant_id),
      this.repo.listDonationsForPerson(tenant_id, person_id),
      this.repo.listPledgesForPerson(tenant_id, person_id),
      // Donors see current documents only — a cancelled receipt is a staff-ledger fact.
      this.repo.listIssuedReceiptsForPerson(tenant_id, person_id),
    ]);

    // Address: the person's household, unless it is the workspace's placeholder ("no real
    // address"). address_shared tells the page the address belongs to more than one person,
    // so the form can say an edit moves only this donor to a new household.
    const tenantRow = await this.repo.findTenantPlaceholderHousehold(tenant_id);
    const placeholderId = tenantRow?.placeholder_household_id ? String(tenantRow.placeholder_household_id) : null;
    let address: DonorPortalSummary['address'] = null;
    let addressShared = false;
    const householdId = person.household_id ? String(person.household_id) : null;
    if (householdId && householdId !== placeholderId) {
      const hh = await this.repo.findHouseholdAddress(tenant_id, householdId);
      if (hh) {
        address = {
          street: [hh.street_num, hh.street1].filter(Boolean).join(' '),
          apt: hh.apt ?? '',
          city: hh.city ?? '',
          state: hh.state ?? '',
          zip: hh.zip ?? '',
          country: hh.country ?? '',
        };
        const members = await this.repo.countHouseholdMembers(tenant_id, householdId);
        addressShared = Number(members?.n ?? 0) > 1;
      }
    }

    const subscriptions = await this.repo.listCampaignSubscriptionsForPerson(tenant_id, person_id);

    const suppressed = person.email
      ? await this.repo.findEmailSuppression(tenant_id, String(person.email).trim().toLowerCase())
      : undefined;
    // Overrides every campaign's own status, as it does when an email is sent.
    const optedOut = await this.optOuts.findActive({ tenant_id, person_id, email: person.email });

    const yardSign =
      householdId && householdId !== placeholderId
        ? await this.repo.findLatestYardSignRequest(tenant_id, householdId)
        : undefined;

    return {
      org_name: orgName,
      first_name: person.first_name ?? null,
      donations: donations.map((d) => ({
        id: String(d.id),
        amount_cents: Number(d.amount),
        refunded_amount_cents: d.refunded_amount,
        currency: d.currency,
        date: new Date(d.created_at as unknown as string).toISOString(),
        method: String(d.method),
        status: String(d.status),
        refunded_at: d.refunded_at ? new Date(d.refunded_at as unknown as string).toISOString() : null,
      })),
      pledges: pledges.map((p) => ({
        id: String(p.id),
        monthly_amount_cents: Number(p.monthly_amount),
        currency: p.currency,
        status: String(p.status),
        started_at: new Date(p.started_at as unknown as string).toISOString(),
        next_billing_date: p.next_billing_date ? dateColumnString(p.next_billing_date) : null,
        cancelled_at: p.cancelled_at ? new Date(p.cancelled_at as unknown as string).toISOString() : null,
        can_manage_card:
          !!p.stripe_customer_id &&
          !!p.stripe_subscription_id &&
          !String(p.stripe_subscription_id).startsWith('sub_mock_'),
      })),
      receipts: receipts.map((r) => ({
        id: String(r.id),
        kind: String(r.kind),
        number: r.receipt_number ? String(r.receipt_number) : null,
        year: r.coverage_year != null ? Number(r.coverage_year) : r.year != null ? Number(r.year) : null,
        pdf_ready: r.file_id != null,
      })),
      address,
      address_shared: addressShared,
      subscriptions: subscriptions.map((s) => ({
        campaign_id: String(s.campaign_id),
        campaign_name: String(s.campaign_name),
        status: optedOut ? 'unsubscribed' : String(s.status),
      })),
      email_suppressed: !!suppressed,
      volunteer_interest: person.volunteer_status != null,
      yard_sign: yardSign ? { status: String(yardSign.status) } : null,
    };
  }

  /** Fire-and-forget usage stamp — telemetry for the staff panel, never on the request path. */
  public touchLastUsed(link: ResolvedPortalLink): void {
    void this.linksRepo.touchLastUsed({ id: link.id, tenant_id: link.tenant_id }).catch((err) => {
      logger.warn({ err }, '[donor-portal] touchLastUsed failed');
    });
  }

  // ── Receipt download ────────────────────────────────────────────────────────

  public async receiptDownload(
    link: ResolvedPortalLink,
    receiptId: string,
  ): Promise<{ url: string } | { status: 'not_ready' } | null> {
    const receipt = await this.repo.findReceiptForDownload(link.tenant_id, receiptId);
    // Another person's receipt id is indistinguishable from a missing one — uniform null → 404.
    if (!receipt || String(receipt.person_id) !== link.person_id || receipt.status !== 'issued') return null;
    if (!receipt.file_id) return { status: 'not_ready' };
    return { url: signedFileDownloadUrl(String(receipt.file_id), link.tenant_id) };
  }

  // ── Pledge management ───────────────────────────────────────────────────────

  /**
   * Tell the donor what changed on their monthly gift, so that they notice a change they did not
   * make. Queued in the caller's transaction: the email exists only if the change was saved.
   */
  private async emailPledgeChange(
    trx: Transaction<Models>,
    link: ResolvedPortalLink,
    pledge: Selectable<Models['donation_pledges']>,
    change: PledgeChange,
  ): Promise<void> {
    const person = await this.repo.findPersonNameAndEmail(link.tenant_id, link.person_id, trx);
    const to = (person?.email || pledge.email || '').trim();
    if (!to) return;
    const contactRows = await this.repo.listOrganizationContactSettings(link.tenant_id, trx);
    const contact = (key: string): string => {
      const value = contactRows.find((row) => row.key === key)?.value;
      return typeof value === 'string' ? value.trim() : '';
    };
    await new TransactionalEmailService().enqueueMail(
      {
        to,
        ...pledgeChangeMail({
          orgName: await publicOrgName(link.tenant_id, trx),
          firstName: person?.first_name ?? pledge.first_name,
          contacts: [contact('organization.contact_email'), contact('organization.phone')].filter(Boolean),
          currency: pledge.currency,
          change,
        }),
        tenant_id: link.tenant_id,
        audience: 'contact',
        fromOrganization: true,
        // The donor must hear of a change they may not have made, even if later.
        retryBlockedUntil: new Date(Date.now() + CHANGE_EMAIL_RETRY_MS),
      },
      trx,
    );
  }

  private async ownedPledge(link: ResolvedPortalLink, pledgeId: string) {
    const pledge = await this.repo.findPledgeById(link.tenant_id, pledgeId);
    if (!pledge || String(pledge.person_id ?? '') !== link.person_id) return null;
    return pledge;
  }

  /**
   * Donor-initiated cancel. Same ordering rule as the staff cancel (DonationsController.
   * cancelPledge): Stripe stops charging FIRST, the row is marked cancelled second — saying
   * "cancelled" while the card is still billed monthly is the worst outcome. Deliberately
   * ungated by plan: a downgraded workspace must never trap a donor in a subscription.
   */
  public async cancelPledge(link: ResolvedPortalLink, pledgeId: string): Promise<{ status: 'cancelled' } | null> {
    const pledge = await this.ownedPledge(link, pledgeId);
    if (!pledge) return null;
    if (pledge.status === 'cancelled') return { status: 'cancelled' }; // idempotent on refresh

    const actor = await this.adminUserId(link.tenant_id);
    const cancelled = await this.repo.transaction().execute(async (trx) => {
      // The row stays locked while Stripe cancels. A second request, and Stripe's own "subscription
      // deleted" event, wait here and then see a cancelled gift, so each notice goes out once.
      const current = await this.repo.lockPledgeStatus(link.tenant_id, pledgeId, trx);
      if (current?.status === 'cancelled') return false;
      await this.cancelInStripe(link.tenant_id, pledge);

      await this.repo.markPledgeCancelled({ tenant_id: link.tenant_id, pledge_id: pledgeId, actor_id: actor }, trx);
      // Transactional outbox: the notifications exist only if the cancel committed.
      await this.repo.insertPendingJob(
        link.tenant_id,
        {
          type: 'notify-donor-pledge-cancelled',
          tenant_id: link.tenant_id,
          pledge_id: pledgeId,
          source: 'portal',
        },
        trx,
      );
      await this.emailPledgeChange(trx, link, pledge, { kind: 'cancelled', amountCents: pledge.monthly_amount });
      return true;
    });
    if (cancelled) {
      await this.logDonorActivity(
        link.tenant_id,
        link.person_id,
        `Donor cancelled their ${formatPledgeAmount(pledge.monthly_amount, pledge.currency)} per month gift via the donor portal`,
      );
    }
    return { status: 'cancelled' };
  }

  /** Stop the Stripe subscription, or throw a message for the donor when Stripe did not confirm it. */
  private async cancelInStripe(tenantId: string, pledge: Selectable<Models['donation_pledges']>): Promise<void> {
    if (!pledge.stripe_subscription_id || pledge.stripe_subscription_id.startsWith('sub_mock_') || isMockMode) return;
    const accountId = await getConnectedAccountId(tenantId);
    if (!accountId) {
      throw new PreconditionFailedError(
        'We couldn’t stop this monthly gift automatically. Contact the organization directly.',
      );
    }
    try {
      await getStripe().subscriptions.cancel(pledge.stripe_subscription_id, {}, { stripeAccount: accountId });
    } catch (err) {
      if (isAlreadyCancelledInStripe(err)) return;
      logger.error({ err }, '[donor-portal] Stripe subscription cancel failed');
      throw new PreconditionFailedError(
        'The payment provider did not confirm the cancellation. Try again in a minute.',
        undefined,
        { cause: err },
      );
    }
  }

  /** Change the monthly amount on the live Stripe subscription; DB write only after Stripe. */
  public async changePledgeAmount(
    link: ResolvedPortalLink,
    pledgeId: string,
    monthlyAmountCents: number,
  ): Promise<{ status: 'ok'; monthly_amount_cents: number } | null> {
    const pledge = await this.ownedPledge(link, pledgeId);
    if (!pledge) return null;
    if (!isWithinOnlineDonationLimits(monthlyAmountCents)) {
      throw new BadRequestError(onlineDonationAmountMessage(toWorkspaceCurrency(pledge.currency)));
    }
    assertAmountCanChange(pledge.status);

    // Contribution-limit + residency gate: the new amount for each payment still to come, from the
    // next one on, with the donor's other monthly gifts. What was already paid counts through the
    // donor's recorded gifts.
    if (monthlyAmountCents > Number(pledge.monthly_amount)) {
      const accepted = await this.donations.getWorkspaceCurrency(link.tenant_id);
      if (pledge.currency !== accepted) {
        throw new BadRequestError(
          `This monthly gift is in ${pledge.currency}, and this organization now accepts gifts in ${accepted}. You can cancel it here and start a new monthly gift.`,
        );
      }
      const eligibility = await this.donations.checkEligibility(
        link.tenant_id,
        link.person_id,
        monthlyAmountCents,
        { state: pledge.state ?? undefined, country: pledge.country ?? undefined },
        { isRecurring: true, campaignId: String(pledge.campaign_id), changedPledgeId: pledgeId },
      );
      if (!eligibility.eligible) throw new BadRequestError(eligibility.publicReason);
    }

    const changeInStripe = await this.prepareStripeAmountChange(link.tenant_id, pledge, monthlyAmountCents);
    const actor = await this.adminUserId(link.tenant_id);
    const oldAmountCents = await this.repo.transaction().execute(async (trx) => {
      // The row stays locked while Stripe changes the amount. A second change waits here, so the
      // amount stored last is the one that Stripe received last.
      const current = await this.repo.lockPledgeStatusAndAmount(link.tenant_id, pledgeId, trx);
      assertAmountCanChange(current.status);
      if (monthlyAmountCents > current.monthly_amount && monthlyAmountCents <= pledge.monthly_amount) {
        // Another request lowered the amount since it was read, so this one is a raise that skipped
        // the limit check above.
        throw new PreconditionFailedError(
          'The amount of this monthly gift was changed a moment ago. Reload the page and try again.',
        );
      }
      await changeInStripe?.();
      if (current.monthly_amount === monthlyAmountCents) return null;
      await this.repo.updatePledgeMonthlyAmount(
        { tenant_id: link.tenant_id, pledge_id: pledgeId, monthly_amount_cents: monthlyAmountCents, actor_id: actor },
        trx,
      );
      await this.emailPledgeChange(trx, link, pledge, {
        kind: 'amount',
        oldAmountCents: current.monthly_amount,
        newAmountCents: monthlyAmountCents,
      });
      return current.monthly_amount;
    });
    if (oldAmountCents !== null) {
      await this.logDonorActivity(
        link.tenant_id,
        link.person_id,
        `Donor changed their monthly gift from ${formatPledgeAmount(oldAmountCents, pledge.currency)} to ${formatPledgeAmount(monthlyAmountCents, pledge.currency)} via the donor portal`,
      );
    }
    return { status: 'ok', monthly_amount_cents: monthlyAmountCents };
  }

  /**
   * Read what the amount change needs from Stripe and return the call that makes it, or null when no
   * live subscription is behind the gift. Split so that only that one call runs under the row lock.
   */
  private async prepareStripeAmountChange(
    tenantId: string,
    pledge: Selectable<Models['donation_pledges']>,
    monthlyAmountCents: number,
  ): Promise<(() => Promise<unknown>) | null> {
    const subscriptionId = pledge.stripe_subscription_id;
    if (!subscriptionId || subscriptionId.startsWith('sub_mock_') || isMockMode) return null;
    const accountId = await getConnectedAccountId(tenantId);
    if (!accountId) {
      throw new PreconditionFailedError('The payment provider is not connected; the amount cannot change right now.');
    }
    const stripe = getStripe();
    const sub = await stripe.subscriptions.retrieve(subscriptionId, {}, { stripeAccount: accountId });
    const item = sub.items?.data?.[0];
    const currency = item?.price?.currency ?? 'cad';
    if (!item)
      throw new PreconditionFailedError(
        'We couldn’t load the monthly gift from the payment provider. Try again in a minute.',
      );
    // Subscription-item price_data requires the existing product id; checkout's inline
    // price_data created one, so a live pledge always has it.
    const productId = typeof item.price?.product === 'string' ? item.price.product : item.price?.product?.id;
    if (!productId) {
      throw new PreconditionFailedError(
        'We couldn’t load the monthly gift from the payment provider. Try again in a minute.',
      );
    }
    return () =>
      stripe.subscriptions.update(
        subscriptionId,
        {
          items: [
            {
              id: item.id,
              price_data: {
                currency,
                product: productId,
                unit_amount: monthlyAmountCents,
                recurring: { interval: 'month' },
              },
              quantity: 1,
            },
          ],
          proration_behavior: 'none',
          // Subscription-level fee survives an items update, but re-sending it keeps the
          // platform fee explicit and immune to drift — same value checkout set.
          ...(env.donationsPlatformFeePercent > 0 ? { application_fee_percent: env.donationsPlatformFeePercent } : {}),
        },
        { stripeAccount: accountId },
      );
  }

  /** Stripe-hosted card update: Checkout in setup mode on the connected account. `rawToken` is
   *  the donor's own bearer token, needed to build the return URL back to their page. */
  public async startCardUpdate(
    link: ResolvedPortalLink,
    pledgeId: string,
    rawToken: string,
  ): Promise<{ url: string } | null> {
    const pledge = await this.ownedPledge(link, pledgeId);
    if (!pledge) return null;
    if (!pledge.stripe_customer_id || !pledge.stripe_subscription_id) {
      throw new PreconditionFailedError('This monthly gift is not billed by card, so there is no card to update.');
    }
    const tenant = await this.repo.findTenantSlug(link.tenant_id);
    const portalUrl = donorPortalUrl(String(tenant?.slug ?? ''), rawToken);

    if (isMockMode || pledge.stripe_subscription_id.startsWith('sub_mock_')) {
      return { url: withParam(portalUrl, 'card_session_id', `cs_mock_setup_${pledgeId}`) };
    }
    const accountId = await getConnectedAccountId(link.tenant_id);
    if (!accountId) {
      throw new PreconditionFailedError('The payment provider is not connected; the card cannot be updated right now.');
    }
    const session = await getStripe().checkout.sessions.create(
      {
        mode: 'setup',
        customer: pledge.stripe_customer_id,
        payment_method_types: ['card'],
        metadata: { tenantId: link.tenant_id, pledgeId, purpose: 'donor_portal_card_update' },
        success_url: withParam(portalUrl, 'card_session_id', '{CHECKOUT_SESSION_ID}'),
        cancel_url: portalUrl,
      },
      { stripeAccount: accountId },
    );
    if (!session.url)
      throw new PreconditionFailedError('The payment provider did not return a page to open. Try again.');
    return { url: session.url };
  }

  /**
   * Confirm the setup session and point the subscription (and future invoices) at the new card.
   * The return URL carries only the session id, so the pledge is derived from the session's own
   * metadata — and then verified to belong to the token's person before anything is written.
   *
   * The return URL stays valid, so it can be opened again. Only a card page newer than the last one
   * confirmed for the gift changes the card: the same page again, or an older one, changes nothing.
   */
  public async confirmCardUpdate(
    link: ResolvedPortalLink,
    sessionId: string,
  ): Promise<{ status: CardUpdateStatus } | null> {
    if (isMockMode || sessionId.startsWith('cs_mock_setup_')) {
      const mockPledgeId = sessionId.replace(/^cs_mock_setup_/, '');
      const mockPledge = mockPledgeId ? await this.ownedPledge(link, mockPledgeId) : null;
      return mockPledge || isMockMode ? { status: 'ok' } : null;
    }

    const accountId = await getConnectedAccountId(link.tenant_id);
    if (!accountId) throw new PreconditionFailedError('The payment provider is not connected.');
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId, {}, { stripeAccount: accountId });
    const pledgeId = session.metadata?.['pledgeId'];
    if (
      session.mode !== 'setup' ||
      session.status !== 'complete' ||
      session.metadata?.['tenantId'] !== link.tenant_id ||
      !pledgeId
    ) {
      throw new BadRequestError('We couldn’t confirm this card update.');
    }
    const pledge = await this.ownedPledge(link, pledgeId);
    if (!pledge) return null;
    const { stripe_customer_id: customerId, stripe_subscription_id: subscriptionId } = pledge;
    if (!customerId || !subscriptionId) return null;
    const setupIntentId = typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id;
    if (!setupIntentId) throw new BadRequestError('We couldn’t confirm this card update.');
    const setupIntent = await stripe.setupIntents.retrieve(setupIntentId, {}, { stripeAccount: accountId });
    const paymentMethod =
      typeof setupIntent.payment_method === 'string' ? setupIntent.payment_method : setupIntent.payment_method?.id;
    if (!paymentMethod) throw new BadRequestError('We couldn’t confirm this card update.');
    // Stripe sends the time with every session. A page without one cannot be put in order, and counts as new.
    const sessionCreatedAt = Number.isFinite(session.created) ? new Date(session.created * MS_PER_SECOND) : null;

    const status = await this.repo.transaction().execute(async (trx): Promise<CardUpdateStatus | 'changed'> => {
      // The row stays locked while Stripe gets the card. A second confirmation waits here and then
      // sees which card page was confirmed last, so an older page never replaces a newer card.
      const last = await this.repo.lockPledgeCardSession(link.tenant_id, pledgeId, trx);
      // Refreshing the page confirms the same session again. Only the first time is a change.
      if (last.last_card_session_id === sessionId) return 'ok';
      if (
        sessionCreatedAt &&
        last.last_card_session_created_at &&
        sessionCreatedAt.getTime() < last.last_card_session_created_at.getTime()
      ) {
        return 'superseded';
      }
      // Stripe gives the time in whole seconds. Two pages of the same second cannot be put in order,
      // so the one confirmed first stays and this one is refused with a reason the donor can act on.
      if (
        sessionCreatedAt &&
        last.last_card_session_created_at &&
        sessionCreatedAt.getTime() === last.last_card_session_created_at.getTime()
      ) {
        throw new PreconditionFailedError(
          'Two card updates for this gift were started at the same moment, so this one was not applied. ' +
            'Choose Update card and add the card again.',
        );
      }
      await stripe.subscriptions.update(
        subscriptionId,
        { default_payment_method: paymentMethod },
        { stripeAccount: accountId },
      );
      await stripe.customers.update(
        customerId,
        { invoice_settings: { default_payment_method: paymentMethod } },
        { stripeAccount: accountId },
      );
      await this.repo.recordPledgeCardSession(
        {
          tenant_id: link.tenant_id,
          pledge_id: pledgeId,
          session_id: sessionId,
          session_created_at: sessionCreatedAt,
        },
        trx,
      );
      await this.emailPledgeChange(trx, link, pledge, {
        kind: 'card',
        amountCents: pledge.monthly_amount,
        paymentsStopped: pledge.status === 'unpaid',
      });
      return 'changed';
    });
    if (status !== 'changed') return { status };
    await this.logDonorActivity(
      link.tenant_id,
      link.person_id,
      'Donor updated the card behind their monthly gift via the donor portal',
    );
    return { status: 'ok' };
  }

  // ── Mailing address ─────────────────────────────────────────────────────────

  /**
   * Three-branch address write (the safest shape the house rules imply):
   *  - placeholder household → create a real household and move the person onto it;
   *  - household shared with other people → create a new household, move ONLY this person
   *    (a donor must never rewrite an address other contacts share);
   *  - sole member of a real household → update it in place (the households controller
   *    re-fingerprints and enqueues geocoding itself).
   */
  public async updateAddress(
    link: ResolvedPortalLink,
    input: { street: string; apt?: string; city: string; state: string; zip: string; country: string },
  ): Promise<{ status: 'ok' }> {
    const street = input.street.trim();
    const city = input.city.trim();
    const state = input.state.trim();
    const zip = input.zip.trim();
    const country = input.country.trim();
    const apt = (input.apt ?? '').trim();
    if (!street || !city || !country) throw new BadRequestError('Street, city and country are required.');

    const person = await this.repo.findPersonWithHousehold(link.tenant_id, link.person_id);
    if (!person) throw new NotFoundError('Not found.');

    const tenantRow = await this.repo.findTenantPlaceholderHousehold(link.tenant_id);
    const placeholderId = tenantRow?.placeholder_household_id ? String(tenantRow.placeholder_household_id) : null;
    const householdId = person.household_id ? String(person.household_id) : null;

    // No-op on an identical payload — safe on refresh, and no geocode job churn.
    if (householdId && householdId !== placeholderId) {
      const current = await this.repo.findHouseholdAddress(link.tenant_id, householdId);
      if (current) {
        const currentStreet = [current.street_num, current.street1].filter(Boolean).join(' ');
        const same =
          currentStreet === street &&
          !current.street2 &&
          (current.apt ?? '') === apt &&
          (current.city ?? '') === city &&
          (current.state ?? '') === state &&
          (current.zip ?? '') === zip &&
          (current.country ?? '') === country;
        if (same) return { status: 'ok' };
      }
    }

    const actor = await this.adminUserId(link.tenant_id);
    const households = new HouseholdsService();
    const auth: IAuthKeyPayload = { tenant_id: link.tenant_id, user_id: actor, session_id: 'donor-portal' };
    // The whole street line lands in street1 — the same shape the public web-form path writes;
    // fingerprintFull normalizes both spellings to one key. The page has no second street line, so an
    // old one is not part of the address the donor entered.
    const payload = { street1: street, street2: null, apt: apt || null, city, state, zip, country };

    let soleMember = false;
    if (householdId && householdId !== placeholderId) {
      const members = await this.repo.countHouseholdMembers(link.tenant_id, householdId);
      soleMember = Number(members?.n ?? 0) === 1;
    }

    if (soleMember && householdId) {
      await households.update({
        tenant_id: link.tenant_id,
        id: householdId,
        row: { ...payload, street_num: null, updatedby_id: actor } as never,
      });
    } else {
      // addHousehold dedupes by address fingerprint, so "moving in with an existing
      // household" naturally reuses that household's row.
      const created = (await households.addHousehold(payload as never, auth)) as { id?: unknown };
      const newId = created?.id ? String(created.id) : null;
      if (!newId) throw new BadRequestError('We couldn’t save the address. Try again.');
      await this.repo.movePersonToHousehold({
        tenant_id: link.tenant_id,
        person_id: link.person_id,
        household_id: newId,
        actor_id: actor,
      });
    }
    await this.logDonorActivity(
      link.tenant_id,
      link.person_id,
      'Donor updated their mailing address via the donor portal',
    );
    return { status: 'ok' };
  }

  // ── Email preferences ───────────────────────────────────────────────────────

  /**
   * The donor turns one newsletter on or off. Turning one on is their own action, so it also ends an
   * unsubscribe from all email; the other newsletters then stay off. Turning one off changes that one only.
   */
  public async setSubscription(
    link: ResolvedPortalLink,
    campaignId: string,
    status: 'subscribed' | 'unsubscribed',
  ): Promise<{ status: string } | null> {
    const subscription = { tenant_id: link.tenant_id, campaign_id: campaignId, person_id: link.person_id };
    const existing = await this.repo.findCampaignSubscription(subscription);
    // The portal only toggles rows that exist — it never creates a first-time subscription
    // (consent to a campaign the donor never opted into is not the portal's to give).
    if (!existing) return null;

    await this.repo.transaction().execute(async (trx) => {
      if (status === 'subscribed') {
        const person = await this.repo.findPersonEmail(link.tenant_id, link.person_id, trx);
        await this.optOuts.end(
          { tenant_id: link.tenant_id, person_id: link.person_id, email: person?.email ?? '' },
          trx,
        );
      }
      const changedRows =
        status === 'unsubscribed'
          ? await this.repo.markSubscriptionUnsubscribed(subscription, trx)
          : await this.repo.markSubscriptionSubscribedFromPortal(subscription, trx);
      if (changedRows > 0) await this.announceSubscriptionChange(trx, link, status);
    });
    await this.logDonorActivity(
      link.tenant_id,
      link.person_id,
      status === 'subscribed'
        ? 'Donor resubscribed to a newsletter via the donor portal'
        : 'Donor unsubscribed from a newsletter via the donor portal',
    );
    return { status };
  }

  /** Tell the automations. A fault in one must not lose the donor's choice, so its writes are undone alone. */
  private async announceSubscriptionChange(
    trx: Transaction<Models>,
    link: ResolvedPortalLink,
    status: 'subscribed' | 'unsubscribed',
  ): Promise<void> {
    try {
      await inSavepoint(trx, SUBSCRIPTION_SAVEPOINT, () =>
        emitDomainEvent(
          { type: 'person.subscription_changed', tenantId: link.tenant_id, personId: link.person_id, status },
          trx,
        ),
      );
    } catch (err) {
      logger.error({ err, status }, '[donor-portal] Could not trigger subscription_changed automations');
    }
  }

  // ── Cross-sell ──────────────────────────────────────────────────────────────

  /** Never downgrades an existing volunteer status — only fills an empty one. */
  public async expressVolunteerInterest(link: ResolvedPortalLink): Promise<{ volunteer_interest: true }> {
    const updatedRows = await this.repo.markPersonProspectiveVolunteer(link.tenant_id, link.person_id);
    if (updatedRows > 0) {
      await this.logDonorActivity(link.tenant_id, link.person_id, 'Donor volunteered via the donor portal');
    }
    return { volunteer_interest: true };
  }

  /** Mirror of the web-form yard-sign intake: silent plan skip, open-request dedupe. */
  public async requestYardSign(
    link: ResolvedPortalLink,
  ): Promise<{ status: 'requested' | 'already_open' | 'unavailable' }> {
    const person = await this.repo.findPersonHouseholdId(link.tenant_id, link.person_id);
    const tenantRow = await this.repo.findTenantPlaceholderHousehold(link.tenant_id);
    const householdId = person?.household_id ? String(person.household_id) : null;
    const placeholderId = tenantRow?.placeholder_household_id ? String(tenantRow.placeholder_household_id) : null;
    if (!householdId || householdId === placeholderId) return { status: 'unavailable' };

    const actor = await this.adminUserId(link.tenant_id);
    const status = await this.repo
      .transaction()
      .execute(async (trx): Promise<'requested' | 'already_open' | 'unavailable'> => {
        try {
          await assertPlanFeature(trx, link.tenant_id, 'deliveries');
        } catch {
          return 'unavailable';
        }
        // Yard signs only — an open flyer request must not block the donor's sign ask.
        const open = await this.repo.findOpenYardSignRequest(link.tenant_id, householdId, trx);
        if (open) return 'already_open';
        const settingRow = await this.repo.findCurrentCampaignSetting(link.tenant_id, trx);
        const rawCampaign = settingRow?.value;
        const campaignId =
          typeof rawCampaign === 'string' || typeof rawCampaign === 'number'
            ? String(rawCampaign)
            : rawCampaign && typeof rawCampaign === 'object' && 'id' in (rawCampaign as Record<string, unknown>)
              ? String((rawCampaign as Record<string, unknown>)['id'])
              : null;
        if (!campaignId) return 'unavailable';
        await this.repo.insertYardSignRequest(
          {
            tenant_id: link.tenant_id,
            campaign_id: campaignId,
            household_id: householdId,
            person_id: link.person_id,
            actor_id: actor,
          },
          trx,
        );
        return 'requested';
      });
    if (status === 'requested') {
      await this.logDonorActivity(link.tenant_id, link.person_id, 'Donor requested a yard sign via the donor portal');
    }
    return { status };
  }

  /**
   * The self-request path: the route answers an identical 200 for every address; the person
   * lookup (and the send, when someone matches) happens only inside the background job.
   */
  public async enqueueRequestLink(tenantId: string, email: string): Promise<void> {
    await this.repo.insertPendingJob(tenantId, { type: 'send-donor-portal-link', tenant_id: tenantId, email });
  }

  // ── Link lifecycle (staff + system) ─────────────────────────────────────────

  public mintLink(tenantId: string, personId: string, createdById?: string | null): Promise<MintedPortalLink> {
    return this.linksRepo.mint({ tenant_id: tenantId, person_id: personId, createdby_id: createdById ?? null });
  }

  public revokeLinks(tenantId: string, personId: string): Promise<number> {
    return this.linksRepo.revokeAllForPerson({ tenant_id: tenantId, person_id: personId });
  }

  public linkStatus(tenantId: string, personId: string) {
    return this.linksRepo.statusForPerson({ tenant_id: tenantId, person_id: personId });
  }
}
