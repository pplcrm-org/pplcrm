import type { FormField } from '../../../../../../../libs/common/src';
import { safeRedirectUrl } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { env } from '../../../../env';
import { publicOrgName, publicOrgNameOrNull, type PublicTenant } from '../../../lib/public-tenant';
import { CampaignSubscriptionsRepo } from '../../campaigns/repositories/campaign-subscriptions.repo';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';
import {
  type ConfirmationLink,
  mustConfirmByEmail,
  readConfirmationLink,
} from '../../campaigns/subscription-confirmation';
import { DonationsService } from '../../donations/services/donations.service';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { EntryAlreadyAppliedError, type StallOrigin } from '../../../lib/stall-origin';
import {
  maySendConfirmationLink,
  mayThankSubmitter,
  PublicPageClosedError,
  requireSubmissionEmail,
} from '../../../lib/public-submission';
import { isRateLimited } from '../../../lib/rate-limiter';
import { MISSING_REFERENCE, runAgainAfterCollision } from '../../../lib/run-again';
import { checkDurableRateLimit } from '../../../lib/durable-rate-limiter';
import { samePreviewToken } from '../../../lib/preview-link';
import { assertPlanFeature, hasPlanFeature } from '../../../lib/plan-gate';
import { BadRequestError, NotFoundError, TooManyRequestsError } from '../../../errors/app-errors';
import { assertTurnstilePassed } from '../../../lib/turnstile';
import { paidAmountQuery } from '../paid-amount-link';
import { WebFormsService } from './web-forms-service.base';
import { normalizeForm } from './web-forms-shared';
import {
  assertRequiredFieldsPresent,
  gatherContactFields,
  HONEYPOT_FIELD,
  isDonationType,
  consentsToEmail,
  isYardSignRequested,
  keepConfiguredAnswers,
  parseConfiguredFields,
  parseDonationAmount,
  parseDonationDonorFields,
  shapeSubmissionBody,
  type SubmissionContact,
  type SubmissionPayload,
} from './public-submission.stages';
import {
  addToTargetLists,
  applyFormTags,
  linkOrCreatePerson,
  type PublishedForm,
  recordFormConsent,
  recordSubmissionAndQueueEmails,
} from './public-submission.writes';
import { readSubmittedAddress } from '../../households/submitted-address';

// Sliding-window per-IP submission limit. Counters live in the shared limiter (lib/rate-limiter),
// which sweeps stale keys; see the single-instance caveat documented there.
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute

// Second, slower ceiling with counters in Postgres (lib/durable-rate-limiter), so it survives a
// deploy and is shared by every replica. The in-memory window above smooths bursts but resets on
// every restart, which is not an abuse ceiling for a path that creates contact rows, sends
// confirmation mail and runs workflows. Keyed per tenant AND per IP so one workspace's traffic
// cannot exhaust another's allowance. The durable limiter fails OPEN on a database error, which is
// exactly why the in-memory window is kept in front of it rather than replaced by it.
const DURABLE_RATE_LIMIT_MAX = 30;
const DURABLE_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

// Submissions a workspace's public forms accept in a day, from all visitors together. Far above what a
// real campaign receives; it bounds a script that uses many internet addresses. Also fails open.
export const WORKSPACE_DAILY_SUBMISSION_LIMIT = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Donation checkouts a workspace's public forms may start, whatever address they come from. Bounds how
// many cards can be tried through one workspace. Same durable limiter, so it also fails open.
const DONATION_CHECKOUT_LIMIT_MAX = 30;
const DONATION_CHECKOUT_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

/**
 * What the route says about the caller. A submission made with the workspace's own API key skips
 * the per-IP limits and the bot check.
 */
export interface PublicSubmitOptions {
  skipIpRateLimit?: boolean;
  skipBotCheck?: boolean;
  /**
   * The answers were typed by a member of the public on a volunteer's tablet at a stall (or staff
   * accept such an entry). The caller (modules/stall) has checked the volunteer's device session and
   * counted its own limits, so the limits per visitor address and per workspace are skipped, and it
   * also sets `skipBotCheck`. Unlike `skipIpRateLimit` this does not make the submission trusted:
   * anyone at the stall can type any address, so the daily limits on emails to one address apply.
   */
  fromSignUpSheet?: boolean;
  /** The stall link, device and time of such an entry. */
  origin?: StallOrigin;
}

/** Whether the limits that count a visitor's internet address, and the workspace's daily total, are skipped. */
function skipsVisitorLimits(opts?: PublicSubmitOptions): boolean {
  return opts?.skipIpRateLimit === true || opts?.fromSignUpSheet === true;
}

/** What the checkout of a donation form needs from the checks. Zero and '' for a standard form. */
interface DonationTerms {
  donationCents: number;
  country: string;
  state: string;
}

/** What the submission transaction reads. Built in `submitFormPublic` for one request; nothing changes it. */
interface SubmissionWrite {
  tenantId: string;
  form: PublishedForm;
  formId: string;
  fieldArray: readonly unknown[];
  payload: SubmissionPayload;
  email: string;
  contact: SubmissionContact;
  thankSubmitter: boolean;
  /** Whether a double opt-in link may be emailed: within the daily limit, or an integration is trusted. */
  mayConfirm: boolean;
  /**
   * Whether another confirmation email to this address is within the daily limit. Someone who
   * unsubscribed is never sent more, also not for a trusted integration.
   */
  withinDailyLimit: boolean;
  origin?: StallOrigin;
}

/** What a confirmation link did. */
type ConfirmOutcome = 'confirmed' | 'nothing_to_confirm' | 'unsubscribed_since';

export class PublicSubmissionService extends WebFormsService {
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly optOuts = new EmailOptOutsRepo();
  private readonly subscriptions = new CampaignSubscriptionsRepo();

  /**
   * Tenant-scoped lookup for the server-rendered public donation page (/api/forms/d/:slug).
   * Only donation-type forms resolve here — standard forms live on the /f/:slug SPA page.
   */
  public async getDonationFormPublic(tenantId: string, slug: string) {
    const form = await this.getRepo().getBySlugPublic(tenantId, slug);
    if (!form || (form.form_type !== 'donation' && form.form_type !== 'recurring_donation')) {
      return undefined;
    }
    return form;
  }

  /** Whether the form takes nothing more because its campaign is archived. In `trx` the answer holds until it ends. */
  public isCampaignArchived(
    form: { tenant_id: string; campaign_id: string },
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    return this.campaignsRepo.isArchived(
      { tenant_id: String(form.tenant_id), campaign_id: String(form.campaign_id) },
      trx,
    );
  }

  /** Refuses a submission to a form of an archived campaign. */
  private async assertCampaignOpen(form: PublishedForm, trx?: Transaction<Models>): Promise<void> {
    if (await this.isCampaignArchived(form, trx)) throw this.closedError(form);
  }

  private closedError(form: PublishedForm): PublicPageClosedError {
    return isDonationType(form.form_type)
      ? new PublicPageClosedError(
          'This donation page is closed',
          'Your gift was not submitted and you have not been charged.',
        )
      : new PublicPageClosedError('This form is closed', 'Your response was not saved.');
  }

  /** Whether the public page of a published form shows "closed": its campaign is archived, or the plan has no forms. */
  public async isClosedToVisitors(form: { tenant_id: string; campaign_id: string }): Promise<boolean> {
    if (await this.isCampaignArchived(form)) return true;
    return !(await hasPlanFeature(this.getRepo().db, String(form.tenant_id), 'forms'));
  }

  /**
   * The web-form half of yard-sign intake (the canvasser's doorstep half lives in
   * modules/canvassing). Creates a `delivery_requests` row for the submitter's household —
   * status 'new', so staff approve before anything routes; source 'web_form' and the form's
   * uuid on the row say where it came from. Quietly does nothing when:
   *  - the person has no real household (an existing contact on the placeholder — an anonymous
   *    submission may not move them to a typed address, so there is no door to deliver to);
   *  - the household already holds an open request (tenant-wide open-per-household index; the
   *    pre-check plus ON CONFLICT DO NOTHING mirror the canvass survey path — a concurrent
   *    request must not abort the whole submission);
   *  - the plan does not include deliveries (the checked box still lands in form_submissions,
   *    so nothing is lost — the pool entry just is not created).
   */
  private async maybeCreateYardSignRequest(
    trx: Transaction<Models>,
    args: {
      tenantId: string;
      campaignId: string;
      personId: string;
      householdId: string;
      placeholderHouseholdId: string;
      webFormId: string;
      creatorId: string;
    },
  ): Promise<void> {
    const { tenantId, campaignId, personId, householdId, placeholderHouseholdId, webFormId, creatorId } = args;
    if (!householdId || householdId === placeholderHouseholdId) return;
    try {
      await assertPlanFeature(trx, tenantId, 'deliveries');
    } catch {
      return;
    }
    const open = await this.submissionRepo.findOpenYardSignRequest(trx, {
      tenant_id: tenantId,
      household_id: householdId,
    });
    if (open) return;
    await this.submissionRepo.insertYardSignRequest(trx, {
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      person_id: personId,
      web_form_id: webFormId,
      user_id: creatorId,
    });
  }

  /**
   * The single entry point for every public form submission (keyless embed, hosted page, keyed
   * API). The numbered stages run in this order on purpose: the order decides which error a bad
   * request gets first and what is counted against a limit. The stages without I/O are in
   * public-submission.stages.ts; the ones that query or write are the private methods below, and
   * the steps inside the transaction are in public-submission.writes.ts.
   */
  public async submitFormPublic(
    tenant: PublicTenant,
    slug: string,
    rawBody: unknown,
    clientIp: string,
    opts?: PublicSubmitOptions,
  ): Promise<{ redirect_url?: string | null }> {
    // 1. Rate limiting check. Keyed (workspace-API-key) submissions skip the per-IP window —
    // they come from one integration server and are rate-limited per tenant by the route.
    this.checkIpBurstLimit(clientIp, opts);

    // 2. Shape the body before anything touches the database. Bounds the number of answers, the
    // key length and each answer's length; the route declared `Record<string, string>` as a
    // TypeScript generic only, so until now nothing checked any of that at runtime. Deliberately
    // ahead of every person lookup: an oversized or malformed body is refused identically whether
    // or not its email matches an existing contact.
    const { turnstileToken, submittedValues } = shapeSubmissionBody(rawBody);

    // 3. Fetch the form — tenant-scoped by slug; the tenant was resolved from the subdomain
    const tenantId = tenant.id;
    const form = await this.loadPublishedForm(tenantId, slug);

    // 4. Plan gate. The web-forms tRPC router already gates authoring, but a downgrade left every
    // already-embedded form quietly accepting submissions — the gate only stopped you editing.
    // Enforced here rather than on the route so the keyless embed and the keyed server-side
    // submit are covered by one check. A visitor reads that the form is closed, as its page says; an
    // integration with the workspace's own key belongs to staff, so it is told which plan is needed.
    // A tenant is warned about exactly this before the downgrade goes through (BillingController).
    if (skipsVisitorLimits(opts)) await assertPlanFeature(this.getRepo().db, tenantId, 'forms');
    else if (!(await hasPlanFeature(this.getRepo().db, tenantId, 'forms'))) throw this.closedError(form);
    const formId = String(form.id);

    // 5. Durable per-tenant-per-IP ceiling. Runs after the form is known (it needs the tenant) but
    // still before any write. Fails open on a database outage — see the constant's comment.
    await this.checkDurableIpLimit(tenantId, clientIp, opts);

    // 6. Parse configured fields. Supports both the legacy string[] shape ("mobile:required") used
    // by donation/older forms and the new-model FormField[] objects ({ key, on, required, label }).
    const fieldArray = parseConfiguredFields(form.fields);

    // 7. Drop every key the form does not define. Silently, not with an error: a stale embed
    // carrying an extra hidden input is not an attack, and an error here would tell a probe which
    // keys a form accepts. Everything below — required-field checks, the address block, the notes,
    // the stored answers snapshot — reads only this filtered object.
    const payload = keepConfiguredAnswers(submittedValues, form.form_type, fieldArray);

    // 8. Honeypot check
    if (payload[HONEYPOT_FIELD] && payload[HONEYPOT_FIELD].trim().length > 0) {
      logger.warn(`Spam bot detected from IP ${clientIp} for form ${formId}`);
      return { redirect_url: safeRedirectUrl(form.redirect_url) };
    }

    // 9. Validate email. It is the identity key every submission upserts on, so it is checked for
    // shape here rather than stored as whatever arrived. Then the required fields of a standard
    // form, then everything a donation form needs (which ends by counting the checkout).
    const email = requireSubmissionEmail(payload);
    assertRequiredFieldsPresent(form.form_type, fieldArray, payload);
    const donation = await this.checkDonation({
      formType: form.form_type,
      campaignId: form.campaign_id != null ? String(form.campaign_id) : undefined,
      payload,
      tenantId,
      email,
      turnstileToken,
      clientIp,
      opts,
    });

    // 10. Only submissions that passed every check are counted. An integration with the workspace's own key
    // has its own limit.
    await this.countAcceptedSubmission(tenantId, opts);
    const contact = gatherContactFields(payload);

    // Both counted before the transaction, which must not wait for a second database connection. An
    // integration with the workspace's own key is trusted, as with the limits above. An entry of a
    // sign-up sheet is not: one address typed many times at a stall gets no more emails than from the web.
    const trusted = opts?.skipIpRateLimit === true;
    // A donation form thanks only for a payment, which nobody makes to fill someone's inbox. So a payment
    // page that is opened and left does not use up the emails this person can still get today.
    const thankSubmitter = trusted || isDonationType(form.form_type) || (await mayThankSubmitter(tenantId, email));
    const withinDailyLimit = await maySendConfirmationLink(tenantId, email);

    // 11. Find or Create person & apply merges/tags
    const write: SubmissionWrite = {
      tenantId,
      form,
      formId,
      fieldArray,
      payload,
      email,
      contact,
      thankSubmitter,
      mayConfirm: trusted || withinDailyLimit,
      withinDailyLimit,
      origin: opts?.origin,
    };
    // Staff can merge this person away between the lookup and the first row that names them. A new run
    // finds the kept one.
    const { resolvedPersonId, resolvedCreatorId, formMailJobId } = await runAgainAfterCollision(
      () =>
        this.getRepo()
          .transaction()
          .execute((trx: Transaction<Models>) => this.writeSubmission(trx, write)),
      { also: [MISSING_REFERENCE] },
    );

    // 12. If donation/recurring form, initialize checkout session after transactional writes commit
    if (form.form_type === 'donation' || form.form_type === 'recurring_donation') {
      return this.startDonationCheckout({
        form,
        tenant,
        tenantId,
        resolvedPersonId,
        resolvedCreatorId,
        formMailJobId,
        donation,
      });
    }

    // 13. A standard form answers with its own redirect, if it has a safe one.
    return { redirect_url: safeRedirectUrl(form.redirect_url) };
  }

  /**
   * Stage 1. The in-memory per-IP burst window; does nothing for a keyed submission. Throws
   * `TooManyRequestsError` when this address has sent too many submissions in the last minute.
   */
  private checkIpBurstLimit(clientIp: string, opts?: PublicSubmitOptions): void {
    if (!skipsVisitorLimits(opts)) {
      // Backed by the shared limiter, which sweeps stale keys on a timer. The local Map this
      // used only ever pruned the requesting IP, so every distinct visitor accumulated forever.
      if (isRateLimited(`web-form-submit:${clientIp}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS)) {
        throw new TooManyRequestsError('Too many tries. Try again in a minute.');
      }
    }
  }

  /**
   * Stage 3. The workspace's form with this slug. Throws `NotFoundError` when it is missing or not
   * published, and `PublicPageClosedError` when its campaign is archived.
   */
  private async loadPublishedForm(tenantId: string, slug: string): Promise<PublishedForm> {
    const form = await this.getRepo().getBySlugPublic(tenantId, slug);
    if (!form || form.status !== 'published') {
      throw new NotFoundError('Web form not found or inactive.');
    }
    await this.assertCampaignOpen(form);
    return form;
  }

  /**
   * Stage 5. The hourly per-workspace-per-address ceiling, counted in Postgres; does nothing for a
   * keyed submission. Counts this request, and throws TOO_MANY_REQUESTS when over the ceiling.
   */
  private async checkDurableIpLimit(tenantId: string, clientIp: string, opts?: PublicSubmitOptions): Promise<void> {
    if (!skipsVisitorLimits(opts)) {
      await checkDurableRateLimit(
        `web-form-submit:${tenantId}:${clientIp}`,
        DURABLE_RATE_LIMIT_MAX,
        DURABLE_RATE_LIMIT_WINDOW_MS,
        'Too many tries. Try again later.',
      );
    }
  }

  /**
   * Stage 9 for a donation form; returns zero and '' at once for a standard form. In order: name
   * and address, amount, bot check, eligibility of this donor, then the workspace's hourly checkout
   * limit, which counts. Throws `BadRequestError` (or the bot check's or the limiter's own error).
   */
  private async checkDonation(args: {
    formType: string;
    /** The form's campaign, whose contribution limit applies. */
    campaignId: string | undefined;
    payload: SubmissionPayload;
    tenantId: string;
    email: string;
    turnstileToken: string;
    clientIp: string;
    opts?: PublicSubmitOptions;
  }): Promise<DonationTerms> {
    const { formType, campaignId, payload, tenantId, email, turnstileToken, clientIp, opts } = args;
    // Parse and validate donation fields if form is a donation or recurring_donation form
    const isRecurring = formType === 'recurring_donation';
    let donationCents = 0;
    let country = '';
    let state = '';
    if (formType === 'donation' || formType === 'recurring_donation') {
      ({ country, state } = parseDonationDonorFields(payload));

      const donations = new DonationsService();
      const currency = await donations.getWorkspaceCurrency(tenantId);
      donationCents = parseDonationAmount(payload, isRecurring, currency);

      // Before the lookup below: its answer depends on what the person with this email already gave.
      if (!opts?.skipBotCheck) await assertTurnstilePassed(turnstileToken, clientIp);

      // Check if email already exists to run eligibility checks
      const existing = await this.submissionRepo.findPersonIdByEmail({
        tenant_id: tenantId,
        lowercase_email: email.toLowerCase(),
      });

      const check = await donations.checkEligibility(
        tenantId,
        existing ? String(existing.id) : '0',
        donationCents,
        { country, state },
        { isRecurring, campaignId },
      );
      if (!check.eligible) {
        // Not `reason`: it states what the person with this email address has already given.
        throw new BadRequestError(check.publicReason);
      }

      // Last check before anything is written, so that a refused submission is not counted.
      await checkDurableRateLimit(
        `donation-checkout:${tenantId}`,
        DONATION_CHECKOUT_LIMIT_MAX,
        DONATION_CHECKOUT_LIMIT_WINDOW_MS,
        'This organization has reached its limit for online donations this hour. Your donation was not submitted and you have not been charged. Please try again later.',
      );
    }
    return { donationCents, country, state };
  }

  /**
   * Stage 10. Counts the submission against the workspace's daily limit; does nothing for a keyed
   * submission. Throws TOO_MANY_REQUESTS when the workspace is over it.
   */
  private async countAcceptedSubmission(tenantId: string, opts?: PublicSubmitOptions): Promise<void> {
    if (!skipsVisitorLimits(opts)) {
      await checkDurableRateLimit(
        `web-form-day:${tenantId}`,
        WORKSPACE_DAILY_SUBMISSION_LIMIT,
        DAY_MS,
        'This organization has reached its limit for form submissions today. Your submission was not saved. Please try again tomorrow.',
      );
    }
  }

  /**
   * Stage 11, the whole body of the submission transaction; must run inside it with its `trx`.
   * In order: the person (found or created, with a household for a new one), consent, the
   * yard-sign request, tags, lists, then the submission's own records and the email job. The
   * steps are in public-submission.writes.ts. Returns the person, the form's creator and the job
   * whose emails wait for the payment, which the donation checkout needs after the commit.
   */
  private async writeSubmission(
    trx: Transaction<Models>,
    input: SubmissionWrite,
  ): Promise<{ resolvedPersonId: string; resolvedCreatorId: string; formMailJobId: string | null }> {
    const { tenantId, form, formId, fieldArray, payload, email, contact, thankSubmitter, origin } = input;
    // A second upload of one stall entry stops here, before it can write anything.
    if (origin && !(await origin.claim(trx))) throw new EntryAlreadyAppliedError();
    // Asked again, because the campaign may have been archived since the form was loaded. Before anything
    // else in this transaction, as `holdWritable` asks.
    await this.assertCampaignOpen(form, trx);
    const tenantRow = await this.submissionRepo.findTenantPlaceholderHousehold(trx, tenantId);

    const placeholderHouseholdId = tenantRow?.placeholder_household_id;
    // Use the form's creator as the actor — they are the person who
    // configured this form, which is the most correct attribution for
    // contacts and data created via public submissions.
    const creatorId = String(form.createdby_id);

    if (!placeholderHouseholdId) {
      throw new Error('Tenant placeholder household is not configured.');
    }

    // Submissions belong to the FORM's campaign (§15) — a campaign sign-up
    // form collects that campaign's consent, not the office's. Older rows
    // without a campaign fall back to the legacy current_campaign setting.
    const formCampaignId = (form as Record<string, unknown>)['campaign_id'];
    const campaignId = formCampaignId != null ? String(formCampaignId) : await this.getCampaignId(tenantId, trx);

    // When the tenant requires double opt-in, new subscribers are created as 'pending' and only
    // counted once they confirm via the emailed link (see confirm-subscription route).
    const doubleOptIn = await this.isDoubleOptInEnabled(tenantId, trx);

    const { personId, householdId } = await linkOrCreatePerson(trx, this.submissionRepo, {
      tenantId,
      campaignId,
      placeholderHouseholdId,
      creatorId,
      email,
      contact,
      address: readSubmittedAddress(payload),
    });

    if (consentsToEmail(fieldArray, payload)) {
      await recordFormConsent(trx, this.submissionRepo, {
        tenantId,
        campaignId,
        personId,
        email,
        firstName: contact.firstName,
        doubleOptIn,
        mayConfirm: input.mayConfirm,
        withinDailyLimit: input.withinDailyLimit,
        creatorId,
        consentAt: origin?.submittedAt,
      });
    }

    // Yard-sign intake (2026-08-20): a checked `yard_sign` catalog box becomes a delivery
    // request — the self-serve twin of the canvasser's "wants a yard sign" survey answer.
    // The field must be switched ON on this form (a stale embed's stray key is not a
    // request), and the checkbox posts 'yes'.
    if (isYardSignRequested(fieldArray, payload)) {
      await this.maybeCreateYardSignRequest(trx, {
        tenantId,
        campaignId,
        personId,
        householdId,
        placeholderHouseholdId: String(placeholderHouseholdId),
        webFormId: formId,
        creatorId,
      });
    }

    await applyFormTags(trx, this.submissionRepo, { form, tenantId, personId, creatorId });
    await addToTargetLists(
      trx,
      { repo: this.getRepo(), submissionRepo: this.submissionRepo },
      { tenantId, formId, personId, creatorId },
    );
    const formMailJobId = await recordSubmissionAndQueueEmails(trx, this.submissionRepo, {
      form,
      tenantId,
      formId,
      personId,
      creatorId,
      payload,
      email,
      contact,
      thankSubmitter,
      origin,
    });

    return { resolvedPersonId: personId, resolvedCreatorId: creatorId, formMailJobId };
  }

  /**
   * Stage 12, after the submission transaction has committed: starts the one-time or the monthly
   * checkout for a donation form and returns its address as the redirect.
   */
  private async startDonationCheckout(args: {
    form: PublishedForm;
    tenant: PublicTenant;
    tenantId: string;
    resolvedPersonId: string;
    resolvedCreatorId: string;
    formMailJobId: string | null;
    donation: DonationTerms;
  }): Promise<{ redirect_url?: string | null }> {
    const { form, tenant, tenantId, resolvedPersonId, resolvedCreatorId, formMailJobId } = args;
    const { donationCents, country, state } = args.donation;
    // The gift is recorded under this form and its campaign once Stripe reports the payment.
    const publicForm = {
      formId: String(form.id),
      campaignId: form.campaign_id != null ? String(form.campaign_id) : null,
      formMailJobId,
    };
    const donations = new DonationsService();
    const publicForms = `${env.apiUrl.replace(/\/$/, '')}/api/forms`;
    const workspace = `t=${encodeURIComponent(tenant.slug)}`;
    // Names the form, so that page can send the donor on to the thank-you address saved on it, and
    // the amount, so that it can say what was given.
    const paid = paidAmountQuery({ tenantSlug: tenant.slug, formSlug: form.slug, cents: donationCents });
    const successUrl = `${publicForms}/success?checkout_session_id={CHECKOUT_SESSION_ID}&form=${encodeURIComponent(form.slug)}&${workspace}&${paid}`;
    const cancelUrl = `${publicForms}/d/${form.slug}?${workspace}&checkout_cancel=true`;

    if (form.form_type === 'donation') {
      const checkoutInit = await donations.createCheckoutSession(
        { tenant_id: tenantId, user_id: resolvedCreatorId },
        resolvedPersonId,
        donationCents,
        { country, state },
        { successUrl, cancelUrl },
        publicForm,
      );
      return { redirect_url: checkoutInit.url };
    } else {
      const checkoutSession = await donations.createRecurringCheckoutSession(
        { tenant_id: tenantId, user_id: resolvedCreatorId },
        resolvedPersonId,
        donationCents,
        { country, state },
        { successUrl, cancelUrl },
        publicForm,
      );
      return { redirect_url: checkoutSession.url };
    }
  }

  /**
   * Subscribes a person who opened the signed link in a confirmation email: a new subscriber of a
   * workspace with double opt-in, or somebody who had unsubscribed and asked again. Public
   * (unauthenticated) — the token carries the workspace and the address it was sent to. Idempotent: an
   * already-confirmed person stays confirmed.
   */
  public async confirmSubscription(token: string): Promise<{ success: boolean; orgName: string | null }> {
    const link = readConfirmationLink(token);
    // The address decides, not the person the link was made for. Staff may have merged that contact into
    // another one since: the consent then waits on whoever has the address now. Newsletters go to the
    // address on the person, so confirming a person who has another one would subscribe an address that
    // nobody confirmed.
    const holder = await this.submissionRepo.findPersonIdByEmail({
      tenant_id: link.tenantId,
      lowercase_email: link.email,
    });
    const outcome = holder ? await this.confirmPerson(link, String(holder.id)) : 'nothing_to_confirm';
    switch (outcome) {
      case 'confirmed':
        return { success: true, orgName: await publicOrgNameOrNull(link.tenantId) };
      case 'unsubscribed_since':
        throw new BadRequestError(
          'You unsubscribed after this link was sent to you. To get these emails again, sign up again and open the link in the new email.',
        );
      case 'nothing_to_confirm':
        throw new BadRequestError('This link no longer matches a subscription. Sign up again.');
      default: {
        const _exhaustive: never = outcome;
        return _exhaustive;
      }
    }
  }

  /**
   * Subscribes one person with their confirmation link. Every pending subscription becomes a subscribed
   * one. When the person had unsubscribed, before they asked for this link, only the campaign of the
   * link is subscribed and the rest stays unsubscribed.
   *
   * Deliberately allowed even if the campaign has since been archived: the confirmation belongs to when
   * the link was sent.
   */
  private async confirmPerson(link: ConfirmationLink, personId: string): Promise<ConfirmOutcome> {
    const { tenantId, campaignId, email, askedAt } = link;
    const person = { tenant_id: tenantId, person_id: personId };
    const { outcome, changed } = await this.getRepo()
      .transaction()
      .execute(async (trx: Transaction<Models>): Promise<{ outcome: ConfirmOutcome; changed: boolean }> => {
        const optedOut = await this.optOuts.findActive({ ...person, email }, trx);
        if (!optedOut) {
          const confirmed = await this.submissionRepo.confirmPendingSubscriptions(trx, person);
          if (confirmed > 0) return { outcome: 'confirmed', changed: true };
          // Opened before: the person is subscribed already.
          const subscribed = await this.submissionRepo.isSubscribed(trx, { ...person, campaign_id: campaignId });
          if (subscribed) return { outcome: 'confirmed', changed: false };
        }
        // An older link does not say which campaign it is for, so it cannot subscribe anyone again.
        if (!campaignId) return { outcome: optedOut ? 'unsubscribed_since' : 'nothing_to_confirm', changed: false };

        const subscription = { ...person, campaign_id: campaignId, email };
        const unsubscribed = await mustConfirmByEmail(trx, subscription);
        if (!unsubscribed) return { outcome: 'nothing_to_confirm', changed: false };
        const refused =
          unsubscribed.unsubscribed_at >= askedAt ||
          (await this.optOuts.end({ ...person, email, asked_at: askedAt }, trx)) === 'unsubscribed_since';
        if (refused) return { outcome: 'unsubscribed_since', changed: false };

        const campaign = await this.submissionRepo.findCampaignCreator(trx, {
          tenant_id: tenantId,
          campaign_id: campaignId,
        });
        if (!campaign) return { outcome: 'nothing_to_confirm', changed: false };
        await this.subscriptions.setStatus(
          { ...subscription, status: 'subscribed', consent_source: 'form', user_id: String(campaign.createdby_id) },
          trx,
        );
        return { outcome: 'confirmed', changed: true };
      });

    // REVIEW4 T1-2: this is the real signup moment for a confirmed subscriber — fire the new_subscriber
    // automations. Best-effort: the consent write above is already committed, so an enrollment failure
    // must not fail the confirmation. A re-click changes nothing and fires nothing.
    if (changed) {
      try {
        await emitDomainEvent({ type: 'person.subscription_changed', tenantId, personId, status: 'subscribed' });
      } catch (err) {
        logger.error({ err }, 'Failed to trigger new_subscriber workflow after double opt-in confirmation');
      }
    }
    return outcome;
  }

  private async isDoubleOptInEnabled(tenantId: string, trx: Transaction<Models>): Promise<boolean> {
    const row = await this.submissionRepo.findDoubleOptInSetting(trx, tenantId);

    return row?.value === true || row?.value === 'true';
  }

  private async getCampaignId(tenantId: string, trx: Transaction<Models>): Promise<string> {
    const row = await this.submissionRepo.findCurrentCampaignSetting(trx, tenantId);

    if (row) {
      const value = row.value;
      if (typeof value === 'number' || typeof value === 'string') {
        return String(value);
      }
      if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
        const id = (value as Record<string, unknown>)['id'];
        if (typeof id === 'number' || typeof id === 'string') {
          return String(id);
        }
      }
    }

    const campaignRow = await this.submissionRepo.findAnyCampaignId(trx, tenantId);

    if (campaignRow) {
      return String(campaignRow.id);
    }

    throw new Error('No campaign found for this tenant.');
  }

  /**
   * Public config for the unauthenticated /f/:slug page. Returns only what the public page renders,
   * plus the org name; closed forms (unpublished, archived, of an archived campaign, or of a workspace
   * whose plan has no forms) return a status the page shows as a "closed" card. Throws NOT_FOUND when the slug doesn't exist at all.
   */
  /**
   * What the public page of a form is given. A draft is closed to everyone, except to a request that
   * carries the word of the draft's private preview link: that one gets the form marked `preview`,
   * which the page shows with a notice and sends nothing from (a draft refuses submissions anyway).
   */
  public async getPublicFormBySlug(slug: string, tenantId: string, previewToken: string | null = null) {
    const form = await this.getRepo().getBySlugPublic(tenantId, slug);
    // Donation forms have slugs too (every form does) but render on the separate server-rendered
    // /api/forms/d/:slug page with the amount field — never on the /f/:slug SPA page.
    if (!form || form.form_type === 'donation' || form.form_type === 'recurring_donation') {
      throw new NotFoundError('We couldn’t find that form. It may have been deleted.');
    }
    const orgName = await publicOrgName(String(form.tenant_id));
    const preview =
      form.status === 'draft' &&
      previewToken !== null &&
      form.preview_token != null &&
      samePreviewToken(previewToken, form.preview_token);
    if ((form.status !== 'published' && !preview) || (await this.isClosedToVisitors(form))) {
      return { status: 'closed' as const, orgName, name: String(form.name) };
    }
    const normalized = normalizeForm(form) as {
      id: string;
      name: string;
      description: string | null;
      submit_label: string | null;
      thanks_title: string | null;
      thanks_body: string | null;
      redirect_url: string | null;
      fields: FormField[];
    };
    return {
      status: 'open' as const,
      orgName,
      ...(preview ? { preview: true as const } : {}),
      form: {
        id: normalized.id,
        name: normalized.name,
        description: normalized.description,
        submit_label: normalized.submit_label,
        thanks_title: normalized.thanks_title,
        thanks_body: normalized.thanks_body,
        // Re-checked on the way out: a row written before redirectUrlSchema existed (or by any
        // path that bypassed it) is never re-validated when it is read.
        redirect_url: safeRedirectUrl(normalized.redirect_url),
        fields: normalized.fields.filter((f) => f.on),
      },
    };
  }
}
