import type { FormField } from '../../../../../../../libs/common/src';
import {
  isWithinOnlineDonationLimits,
  onlineDonationAmountMessage,
  parseDonationAmountCents,
  safeRedirectUrl,
} from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { env } from '../../../../env';
import { createSigner, createVerifier } from 'fast-jwt';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import { publicOrgName, type PublicTenant } from '../../../lib/public-tenant';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { DonationsService } from '../../donations/services/donations.service';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { mayThankSubmitter, parsePublicSubmission, requireSubmissionEmail } from '../../../lib/public-submission';
import { isRateLimited } from '../../../lib/rate-limiter';
import { checkDurableRateLimit } from '../../../lib/durable-rate-limiter';
import { assertPlanFeature } from '../../../lib/plan-gate';
import { BadRequestError, InternalError, NotFoundError, TooManyRequestsError } from '../../../errors/app-errors';
import { assertTurnstilePassed, splitTurnstileToken } from '../turnstile';
import { WebFormsService } from './web-forms-service.base';
import { normalizeForm } from './web-forms-shared';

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

/** Bot trap. Never a real answer, never stored, never counted as a configured field. */
const HONEYPOT_FIELD = '_hp';

/**
 * Alternative payload spellings accepted for one configured field key. This mirrors the alias
 * handling in `getPayloadValue` — a form that configures `first_name` also accepts `firstName`
 * from an older embed. A key that no configured field claims is dropped before anything reads it.
 */
const PAYLOAD_KEY_ALIASES: Record<string, readonly string[]> = {
  amount: ['amount', 'donation_amount'],
  country: ['country', 'residency_country'],
  first_name: ['first_name', 'firstName'],
  full_name: ['full_name', 'name'],
  last_name: ['last_name', 'lastName'],
  mobile: ['mobile', 'phone'],
  monthly_amount: ['monthly_amount', 'amount', 'donation_amount'],
  name: ['full_name', 'name'],
  notes: ['notes', 'message'],
  state: ['state', 'province', 'residency_province'],
  street1: ['street1', 'street_address'],
  zip: ['zip', 'postal_code'],
};

/**
 * Fields the server-rendered donation page always renders regardless of the form's stored
 * `fields`, so they must be accepted even though they are not in that list. Kept in step with
 * `DONATION_REQUIRED_FIELDS` in routes/web-forms-public.route.ts.
 */
const DONATION_ALWAYS_FIELDS = [
  'first_name',
  'last_name',
  'street1',
  'city',
  'state',
  'zip',
  'country',
  'amount',
  'monthly_amount',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDonationType(formType: unknown): boolean {
  return formType === 'donation' || formType === 'recurring_donation';
}

export class PublicSubmissionService extends WebFormsService {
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

  /**
   * Every payload key this form will read. Built from the form's own configured field list plus
   * the alias spellings of each, so a submission cannot reach a field the form does not render —
   * which is what previously let a signup form with no address inputs carry a full address.
   */
  private allowedPayloadKeys(formType: unknown, fieldArray: readonly unknown[]): Set<string> {
    // Email is the identity key on every form and the honeypot is always accepted (and always
    // discarded), so both are allowed regardless of what the field list says.
    const allowed = new Set<string>(['email', HONEYPOT_FIELD]);

    const allow = (key: string): void => {
      const trimmed = key.trim();
      if (!trimmed) return;
      allowed.add(trimmed);
      for (const alias of PAYLOAD_KEY_ALIASES[trimmed] ?? []) allowed.add(alias);
    };

    for (const raw of fieldArray) {
      // Legacy string[] shape used by donation and older forms ("mobile:required").
      if (typeof raw === 'string') allow(raw.replace(/:required$/, ''));
      // New FormField[] shape. Keys of fields switched off are still accepted: `on` controls what
      // the page renders, and rejecting a stale embed's answer would be a silent data loss.
      else if (isRecord(raw) && typeof raw['key'] === 'string') allow(raw['key']);
    }

    if (isDonationType(formType)) {
      for (const key of DONATION_ALWAYS_FIELDS) allow(key);
    }
    return allowed;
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

  public async submitFormPublic(
    tenant: PublicTenant,
    slug: string,
    rawBody: unknown,
    clientIp: string,
    opts?: { skipIpRateLimit?: boolean; skipBotCheck?: boolean },
  ): Promise<{ redirect_url?: string | null }> {
    // 1. Rate limiting check. Keyed (workspace-API-key) submissions skip the per-IP window —
    // they come from one integration server and are rate-limited per tenant by the route.
    if (!opts?.skipIpRateLimit) {
      // Backed by the shared limiter, which sweeps stale keys on a timer. The local Map this
      // used only ever pruned the requesting IP, so every distinct visitor accumulated forever.
      if (isRateLimited(`web-form-submit:${clientIp}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS)) {
        throw new TooManyRequestsError('Rate limit exceeded. Please try again in a minute.');
      }
    }

    // 2. Shape the body before anything touches the database. Bounds the number of answers, the
    // key length and each answer's length; the route declared `Record<string, string>` as a
    // TypeScript generic only, so until now nothing checked any of that at runtime. Deliberately
    // ahead of every person lookup: an oversized or malformed body is refused identically whether
    // or not its email matches an existing contact.
    const { token: turnstileToken, answers } = splitTurnstileToken(rawBody ?? {});
    const submittedValues = parsePublicSubmission(answers);

    // 3. Fetch the form — tenant-scoped by slug; the tenant was resolved from the subdomain
    const tenantId = tenant.id;
    const form = await this.getRepo().getBySlugPublic(tenantId, slug);
    if (!form || form.status !== 'published') {
      throw new NotFoundError('Web form not found or inactive.');
    }

    // 4. Plan gate. The web-forms tRPC router already gates authoring, but a downgrade left every
    // already-embedded form quietly accepting submissions — the gate only stopped you editing.
    // Enforced here rather than on the route so the keyless embed and the keyed server-side
    // submit are covered by one check. `assertPlanFeature` throws FORBIDDEN, which the public
    // route renders as its 403 page, so the visitor sees a real message rather than a blank fail.
    // A tenant is warned about exactly this before the downgrade goes through (BillingController).
    await assertPlanFeature(this.getRepo().db, tenantId, 'forms');
    const formId = String(form.id);

    // 5. Durable per-tenant-per-IP ceiling. Runs after the form is known (it needs the tenant) but
    // still before any write. Fails open on a database outage — see the constant's comment.
    if (!opts?.skipIpRateLimit) {
      await checkDurableRateLimit(
        `web-form-submit:${tenantId}:${clientIp}`,
        DURABLE_RATE_LIMIT_MAX,
        DURABLE_RATE_LIMIT_WINDOW_MS,
        'Rate limit exceeded. Please try again later.',
      );
    }

    // 6. Parse configured fields. Supports both the legacy string[] shape ("mobile:required") used
    // by donation/older forms and the new-model FormField[] objects ({ key, on, required, label }).
    const rawFields: unknown = form.fields
      ? Array.isArray(form.fields)
        ? form.fields
        : JSON.parse(String(form.fields))
      : ['first_name', 'last_name', 'email', 'mobile', 'notes'];
    const fieldArray: unknown[] = Array.isArray(rawFields) ? rawFields : [];

    // 7. Drop every key the form does not define. Silently, not with an error: a stale embed
    // carrying an extra hidden input is not an attack, and an error here would tell a probe which
    // keys a form accepts. Everything below — required-field checks, the address block, the notes,
    // the stored answers snapshot — reads only this filtered object.
    const allowedKeys = this.allowedPayloadKeys(form.form_type, fieldArray);
    const payload: Record<string, string> = {};
    for (const [key, value] of Object.entries(submittedValues)) {
      if (allowedKeys.has(key)) payload[key] = value;
    }

    // 8. Honeypot check
    if (payload[HONEYPOT_FIELD] && payload[HONEYPOT_FIELD].trim().length > 0) {
      logger.warn(`Spam bot detected from IP ${clientIp} for form ${formId}`);
      return { redirect_url: safeRedirectUrl(form.redirect_url) };
    }

    // 9. Validate email. It is the identity key every submission upserts on, so it is checked for
    // shape here rather than stored as whatever arrived.
    const email = requireSubmissionEmail(payload);

    // Map payload key aliases helper
    const getPayloadValue = (key: string): string => {
      let value: string;
      if (key === 'first_name') value = payload['first_name'] || payload['firstName'] || '';
      else if (key === 'last_name') value = payload['last_name'] || payload['lastName'] || '';
      else if (key === 'full_name' || key === 'name') value = payload['full_name'] || payload['name'] || '';
      else if (key === 'street1') value = payload['street1'] || payload['street_address'] || '';
      else if (key === 'zip') value = payload['zip'] || payload['postal_code'] || '';
      else if (key === 'country') value = payload['country'] || payload['residency_country'] || '';
      else if (key === 'state') value = payload['state'] || payload['province'] || payload['residency_province'] || '';
      else value = payload[key] || '';
      return String(value).trim();
    };

    // Validate user-configured required fields for standard forms
    if (form.form_type !== 'donation' && form.form_type !== 'recurring_donation') {
      const fieldLabels: Record<string, string> = {
        first_name: 'First Name',
        last_name: 'Last Name',
        full_name: 'Full name',
        mobile: 'Mobile / Phone',
        notes: 'Notes / Message',
        street1: 'Street Address',
        city: 'City',
        state: 'State / Province',
        zip: 'Zip / Postal Code',
        country: 'Country',
      };

      const requiredFields: { name: string; label: string }[] = [];
      for (const raw of fieldArray) {
        if (typeof raw === 'string') {
          if (raw.endsWith(':required')) {
            const name = raw.replace(':required', '');
            requiredFields.push({ name, label: fieldLabels[name] ?? name });
          }
        } else if (raw && typeof raw === 'object') {
          const obj = raw as { key?: string; on?: boolean; required?: boolean; label?: string };
          // Email is validated separately above; skip it here.
          if (obj.key && obj.key !== 'email' && obj.on && obj.required) {
            requiredFields.push({ name: obj.key, label: obj.label ?? fieldLabels[obj.key] ?? obj.key });
          }
        }
      }

      for (const field of requiredFields) {
        if (!getPayloadValue(field.name)) {
          throw new BadRequestError(`${field.label} is required.`);
        }
      }
    }

    // Parse and validate donation fields if form is a donation or recurring_donation form
    const isRecurring = form.form_type === 'recurring_donation';
    let donationCents = 0;
    let country = '';
    let state = '';
    if (form.form_type === 'donation' || form.form_type === 'recurring_donation') {
      const firstName = (payload['first_name'] || payload['firstName'] || '').trim();
      const lastName = (payload['last_name'] || payload['lastName'] || '').trim();
      if (!firstName || !lastName) {
        throw new BadRequestError('First name and last name are required for donations.');
      }

      const street1 = (payload['street1'] || payload['street_address'] || '').trim();
      const city = (payload['city'] || '').trim();
      const zip = (payload['zip'] || payload['postal_code'] || '').trim();
      country = (payload['country'] || payload['residency_country'] || '').trim();
      state = (payload['state'] || payload['province'] || payload['residency_province'] || '').trim();

      if (!street1 || !city || !zip || !country || !state) {
        throw new BadRequestError(
          'Street address, city, state/province, zip/postal code, and country of residence are required for donations.',
        );
      }

      const donations = new DonationsService();
      const currency = await donations.getWorkspaceCurrency(tenantId);
      const amountText =
        (isRecurring && payload['monthly_amount']) || payload['amount'] || payload['donation_amount'] || '';
      const parsedCents = parseDonationAmountCents(amountText, currency);
      if (parsedCents === null || !isWithinOnlineDonationLimits(parsedCents)) {
        throw new BadRequestError(onlineDonationAmountMessage(currency));
      }
      donationCents = parsedCents;

      // Before the lookup below: its answer can state what the person with this email already gave.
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
        { isRecurring },
      );
      if (!check.eligible) {
        throw new BadRequestError(check.reason);
      }

      // Last check before anything is written, so that a refused submission is not counted.
      await checkDurableRateLimit(
        `donation-checkout:${tenantId}`,
        DONATION_CHECKOUT_LIMIT_MAX,
        DONATION_CHECKOUT_LIMIT_WINDOW_MS,
        'This organization has reached its limit for online donations this hour. Your donation was not submitted and you have not been charged. Please try again later.',
      );
    }

    // Only submissions that passed every check are counted. An integration with the workspace's own key
    // has its own limit.
    if (!opts?.skipIpRateLimit) {
      await checkDurableRateLimit(
        `web-form-day:${tenantId}`,
        WORKSPACE_DAILY_SUBMISSION_LIMIT,
        DAY_MS,
        'This organization has reached its limit for form submissions today. Your submission was not saved. Please try again tomorrow.',
      );
    }

    // 6. Gather submission fields. New-model forms collect a single `full_name`; split it on the
    // last space so the person record still gets a first/last name.
    let firstName = payload['first_name'] || payload['firstName'] || null;
    let lastName = payload['last_name'] || payload['lastName'] || null;
    if (!firstName && !lastName) {
      const fullName = (payload['full_name'] || payload['name'] || '').trim();
      if (fullName) {
        const lastSpace = fullName.lastIndexOf(' ');
        if (lastSpace === -1) {
          firstName = fullName;
        } else {
          firstName = fullName.slice(0, lastSpace).trim();
          lastName = fullName.slice(lastSpace + 1).trim();
        }
      }
    }
    const mobile = payload['mobile'] || payload['phone'] || null;
    const notes = payload['notes'] || payload['message'] || null;

    // Counted before the transaction, which must not wait for a second database connection. An
    // integration with the workspace's own key is trusted, as with the limits above.
    const thankSubmitter = opts?.skipIpRateLimit === true || (await mayThankSubmitter(tenantId, email));

    let resolvedPersonId = '';
    let resolvedCreatorId = '1';

    // 7. Find or Create person & apply merges/tags
    await this.getRepo()
      .transaction()
      .execute(async (trx: Transaction<Models>) => {
        const tenantRow = await this.submissionRepo.findTenantPlaceholderHousehold(trx, tenantId);

        const householdId = tenantRow?.placeholder_household_id;
        // Use the form's creator as the actor — they are the person who
        // configured this form, which is the most correct attribution for
        // contacts and data created via public submissions.
        const creatorId = String(form.createdby_id);

        resolvedCreatorId = creatorId;

        if (!householdId) {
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

        let finalHouseholdId = householdId;

        const street1 = (payload['street1'] || payload['street_address'] || '').trim();
        const city = (payload['city'] || '').trim();
        const zip = (payload['zip'] || payload['postal_code'] || '').trim();
        const country = (payload['country'] || payload['residency_country'] || '').trim();
        const state = (payload['state'] || payload['province'] || payload['residency_province'] || '').trim();

        const hasAddress = !!(street1 || city || zip || country || state);

        // Look the person up BEFORE resolving a household, because whether a household is created
        // at all now depends on the answer. Matching an existing contact by email is a LINK, not
        // permission to edit them: an anonymous submission must never move someone who is already
        // in this workspace to an address a stranger typed. A household is therefore created and
        // attached only for a genuinely new person — the case this code exists for.
        const existing = await this.submissionRepo.findPersonByEmail(trx, {
          tenant_id: tenantId,
          lowercase_email: email.toLowerCase(),
        });

        if (!existing && hasAddress) {
          const fp_street = fingerprintStreet({ street1 });
          const fp_full = fingerprintFull({
            street1,
            city,
            state,
            zip,
            country,
          });

          const householdRepo = new HouseholdRepo();
          const existingHh = await this.submissionRepo.findHouseholdIdByAddress(trx, {
            tenant_id: tenantId,
            campaign_id: campaignId,
            address_fp_full: fp_full,
          });

          if (existingHh) {
            finalHouseholdId = String(existingHh.id);
          } else {
            const createdHhs = await householdRepo.addMany(
              {
                rows: [
                  {
                    tenant_id: tenantId,
                    campaign_id: campaignId,
                    createdby_id: creatorId,
                    updatedby_id: creatorId,
                    street1,
                    city,
                    state,
                    zip,
                    country,
                    address_fp_street: fp_street,
                    address_fp_full: fp_full,
                  } as any,
                ],
              },
              trx,
            );
            if (createdHhs && createdHhs[0] && createdHhs[0].id) {
              finalHouseholdId = String(createdHhs[0].id);
            }
          }
        }

        let personId: string;

        if (existing) {
          personId = String(existing.id);

          // The ONLY writes an anonymous submission may make to a contact who already exists:
          // fill a name or mobile that is currently empty. It can never overwrite a value that is
          // already there, never move the person's household, and never touch their notes.
          //
          // Filling blanks is kept deliberately. Email is this feature's identity key, so a
          // supporter imported from a voter file with nothing but an address signing up here is
          // the normal case, and refusing to record their name would gut the feature. It is
          // strictly additive, bounded by the per-answer length cap, and reversible by staff.
          //
          // The submitted notes are NOT appended. They are already stored verbatim on the
          // form_submissions row below and shown in the Responses tab, so appending them to the
          // contact duplicated the data while giving an anonymous stranger unbounded append access
          // to a text column on someone else's record.
          const updateRow: OperationDataType<'persons', 'update'> = {};
          if (!existing.first_name && firstName) updateRow.first_name = firstName;
          if (!existing.last_name && lastName) updateRow.last_name = lastName;
          if (!existing.mobile && mobile) updateRow.mobile = mobile;

          // Count real field changes rather than map keys. The old guard was
          // `Object.keys(updateRow).length > 2`, correct only because exactly two keys were always
          // seeded — any future unconditional field would have made every submission write.
          if (Object.keys(updateRow).length > 0) {
            await this.submissionRepo.updatePerson(trx, {
              tenant_id: tenantId,
              id: existing.id,
              row: { ...updateRow, updatedby_id: creatorId, updated_at: new Date() },
            });
          }
        } else {
          const insertRow = {
            tenant_id: tenantId,
            campaign_id: campaignId,
            household_id: finalHouseholdId,
            createdby_id: creatorId,
            updatedby_id: creatorId,
            first_name: firstName,
            last_name: lastName,
            email: email,
            mobile: mobile,
            notes: notes,
          };
          const insertRes = await this.submissionRepo.insertPerson(trx, insertRow);
          personId = String(insertRes.id);

          // Trigger contact created workflow
          try {
            await emitDomainEvent({ type: 'person.created', tenantId, personId, origin: 'web_form' }, trx);
          } catch (err) {
            logger.error({ err }, 'Failed to trigger contact_created workflow in WebFormsController');
          }

          // Queue the double opt-in confirmation email (transactional outbox) for brand-new subscribers.
          if (doubleOptIn) {
            await this.enqueueSubscriptionConfirmation(trx, {
              tenantId,
              personId,
              email,
              firstName,
            });
          }
        }

        resolvedPersonId = personId;

        // Consent lives in campaign_subscriptions (§15): a form submission is
        // consent for THIS form's campaign only — pending until confirmed when
        // the tenant requires double opt-in. doNothing keeps an existing row
        // (including a deliberate 'unsubscribed') authoritative over re-submits.
        const insertedSubscription = await this.submissionRepo.insertFormSubscription(trx, {
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          email,
          status: doubleOptIn ? 'pending' : 'subscribed',
          consent_at: doubleOptIn ? null : new Date(),
          user_id: creatorId,
        });

        // REVIEW4 T1-2: a row that landed 'subscribed' just now is a real signup — fire the
        // new_subscriber automations. Not fired for 'pending' rows (those fire on double opt-in
        // confirmation, see confirmSubscription) nor when doNothing kept an existing row.
        if (insertedSubscription && !doubleOptIn) {
          try {
            await emitDomainEvent(
              { type: 'person.subscription_changed', tenantId, personId, status: 'subscribed' },
              trx,
            );
          } catch (err) {
            logger.error({ err }, 'Failed to trigger new_subscriber workflow in WebFormsController');
          }
        }

        // Yard-sign intake (2026-08-20): a checked `yard_sign` catalog box becomes a delivery
        // request — the self-serve twin of the canvasser's "wants a yard sign" survey answer.
        // The field must be switched ON on this form (a stale embed's stray key is not a
        // request), and the checkbox posts 'yes'.
        const yardSignOn = fieldArray.some(
          (f) =>
            typeof f === 'object' &&
            f !== null &&
            (f as Record<string, unknown>)['key'] === 'yard_sign' &&
            (f as Record<string, unknown>)['on'] === true,
        );
        const yardSignChecked = ['yes', 'true', 'on', '1'].includes((payload['yard_sign'] ?? '').trim().toLowerCase());
        if (yardSignOn && yardSignChecked) {
          await this.maybeCreateYardSignRequest(trx, {
            tenantId,
            campaignId,
            personId,
            householdId: existing ? String(existing.household_id ?? '') : finalHouseholdId,
            placeholderHouseholdId: String(householdId),
            webFormId: formId,
            creatorId,
          });
        }

        // Add target custom tags & read-only system tag
        const targetTags: string[] = Array.isArray(form.target_tags)
          ? form.target_tags
          : JSON.parse((form.target_tags as any) || '[]');
        const systemTagName = `source: ${form.name}`;
        // "Donor" is derived from donations data (§15) — no tag on donation forms.
        const allTagsToApply = [...targetTags, systemTagName];

        for (const tagName of allTagsToApply) {
          const normalizedTagName = tagName.trim().toLowerCase();
          if (!normalizedTagName) continue;

          let tag = await this.submissionRepo.findTagIdByName(trx, { tenant_id: tenantId, name: normalizedTagName });

          if (!tag) {
            const insertTagRes = await this.submissionRepo.insertTag(trx, {
              tenant_id: tenantId,
              name: normalizedTagName,
              user_id: creatorId,
            });
            tag = { id: insertTagRes.id };
          }

          const mapExists = await this.submissionRepo.findPersonTag(trx, {
            tenant_id: tenantId,
            person_id: personId,
            tag_id: tag.id,
          });

          if (!mapExists) {
            await this.submissionRepo.insertPersonTag(trx, {
              tenant_id: tenantId,
              person_id: personId,
              tag_id: tag.id,
              user_id: creatorId,
            });

            // Trigger tag_added and specialized subscriber workflows
            try {
              await emitDomainEvent(
                {
                  type: 'person.tag_added',
                  tenantId,
                  personId,
                  tagId: String(tag.id),
                  tagName: normalizedTagName,
                  origin: 'web_form',
                },
                trx,
              );
            } catch (err) {
              logger.error({ err }, 'Failed to trigger tag_added workflow in WebFormsController');
            }
          }
        }

        // Add target lists. map_web_forms_lists is the source of truth — its
        // FKs guarantee every row points at a live list (no dangling-id skip
        // needed, unlike the legacy JSONB target_lists document).
        const targetListRows = await this.getRepo().findTargetListIds(trx, {
          tenant_id: tenantId,
          web_form_id: formId,
        });
        for (const { list_id: listId } of targetListRows) {
          const inList = await this.submissionRepo.findListMembership(trx, {
            tenant_id: tenantId,
            person_id: personId,
            list_id: listId,
          });

          if (!inList) {
            await this.submissionRepo.insertListMembership(trx, {
              tenant_id: tenantId,
              person_id: personId,
              list_id: listId,
              user_id: creatorId,
            });

            // Trigger list joined workflows
            try {
              await emitDomainEvent({ type: 'person.joined_list', tenantId, personId, listId }, trx);
            } catch (err) {
              logger.error({ err }, 'Failed to trigger list_joined workflow in WebFormsController');
            }
          }
        }

        // Trigger web form submitted workflows
        try {
          await emitDomainEvent({ type: 'web_form.submitted', tenantId, personId, formId }, trx);
        } catch (err) {
          logger.error({ err }, 'Failed to trigger web_form_submitted workflow in WebFormsController');
        }

        // Log user activity.
        //
        // `user_id` still names the form's creator, and that is a schema limit rather than a
        // choice: `user_activity.user_id` is `bigint NOT NULL` and lib/user-activity.repo.ts
        // INNER JOINs `authusers` on it to render the actor's name, so a null would both break the
        // constraint and drop the row from the timeline. Recording the provenance in `metadata`
        // is what the current columns can express — it marks the row as an anonymous public
        // submission rather than an action that staff member took, and it is what a later change
        // (nullable column + LEFT JOIN + a timeline label for an anonymous actor) would key on.
        await this.submissionRepo.insertSubmissionActivity(trx, {
          tenant_id: tenantId,
          user_id: creatorId,
          form_id: formId,
          person_id: personId,
          email,
        });

        // Persist a durable response record (answers snapshot + person FK) for the Responses tab.
        // Donation forms are a separate flow (Stripe/webhook) and are not part of this model.
        if (!isDonationType(form.form_type)) {
          // `payload` is already filtered to the form's own configured keys, so the snapshot no
          // longer stores whatever arbitrary keys a submitter chose to send.
          const answers: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(payload)) {
            if (key === HONEYPOT_FIELD) continue;
            answers[key] = value;
          }
          await this.submissionRepo.insertFormSubmission(trx, {
            tenant_id: tenantId,
            form_id: String(form.id),
            person_id: personId,
            answers: JSON.stringify(answers),
          });
        }

        // Queue email notification job in background
        await this.submissionRepo.queueFormNotification(trx, {
          tenant_id: tenantId,
          form_id: String(form.id),
          thank_submitter: thankSubmitter,
          email,
          first_name: firstName,
          last_name: lastName,
          mobile,
          notes,
        });
      });

    // 8. If donation/recurring form, initialize checkout session after transactional writes commit
    if (form.form_type === 'donation' || form.form_type === 'recurring_donation') {
      const donations = new DonationsService();
      const successUrl = `${env.apiUrl.replace(/\/$/, '')}/api/forms/success?checkout_session_id={CHECKOUT_SESSION_ID}`;
      const cancelUrl = `${env.apiUrl.replace(/\/$/, '')}/api/forms/d/${form.slug}?t=${encodeURIComponent(tenant.slug)}&checkout_cancel=true`;

      if (form.form_type === 'donation') {
        const checkoutInit = await donations.createCheckoutSession(
          { tenant_id: tenantId, user_id: resolvedCreatorId },
          resolvedPersonId,
          donationCents,
          { country, state },
          { successUrl, cancelUrl },
        );
        return { redirect_url: checkoutInit.url };
      } else {
        const checkoutSession = await donations.createRecurringCheckoutSession(
          { tenant_id: tenantId, user_id: resolvedCreatorId },
          resolvedPersonId,
          donationCents,
          { country, state },
          { successUrl, cancelUrl },
        );
        return { redirect_url: checkoutSession.url };
      }
    }

    return { redirect_url: safeRedirectUrl(form.redirect_url) };
  }

  /**
   * Confirms a pending double opt-in subscription from a signed link. Public (unauthenticated) — the
   * token carries the tenant and person identity. Idempotent: an already-confirmed person stays confirmed.
   */
  public async confirmSubscription(token: string): Promise<{ success: boolean }> {
    const key = process.env['SHARED_SECRET'] || env.sharedSecret;
    if (!key) {
      throw new InternalError('Server misconfiguration: SHARED_SECRET is missing.');
    }

    const verifier = createVerifier({ algorithms: ['HS256'], key, ignoreExpiration: false });

    let payload: unknown;
    try {
      payload = await verifier(token);
    } catch {
      throw new BadRequestError('This confirmation link is invalid or has expired.');
    }

    if (
      !isRecord(payload) ||
      payload['purpose'] !== 'confirm-subscription' ||
      !payload['tenant_id'] ||
      !payload['person_id']
    ) {
      throw new BadRequestError('This confirmation link is invalid. Open the full link in your email.');
    }

    // Double opt-in confirmed: every pending subscription for this person
    // becomes subscribed (§15). Deliberately allowed even if the campaign has
    // since been archived — the confirmation belongs to when the link was sent.
    const updateResult = await this.submissionRepo.confirmPendingSubscriptions({
      tenant_id: String(payload['tenant_id']),
      person_id: String(payload['person_id']),
    });

    // REVIEW4 T1-2: pending → subscribed is the real signup moment for double-opt-in tenants —
    // fire the new_subscriber automations. Best-effort: the consent write above is already
    // committed, so an enrollment failure must not fail the confirmation. A re-click updates
    // zero rows and fires nothing.
    if (Number(updateResult.numUpdatedRows) > 0) {
      try {
        await emitDomainEvent({
          type: 'person.subscription_changed',
          tenantId: String(payload['tenant_id']),
          personId: String(payload['person_id']),
          status: 'subscribed',
        });
      } catch (err) {
        logger.error({ err }, 'Failed to trigger new_subscriber workflow after double opt-in confirmation');
      }
    }

    return { success: true };
  }

  private async isDoubleOptInEnabled(tenantId: string, trx: Transaction<Models>): Promise<boolean> {
    const row = await this.submissionRepo.findDoubleOptInSetting(trx, tenantId);

    return row?.value === true || row?.value === 'true';
  }

  /**
   * Inserts a transactional-outbox job that emails a new subscriber a signed confirmation link. The job
   * runs only if the surrounding submission transaction commits, keeping the pending person and the
   * confirmation email consistent.
   */
  private async enqueueSubscriptionConfirmation(
    trx: Transaction<Models>,
    args: { tenantId: string; personId: string; email: string; firstName: string | null },
  ): Promise<void> {
    const key = process.env['SHARED_SECRET'] || env.sharedSecret;
    if (!key) {
      logger.error('Cannot send subscription confirmation: SHARED_SECRET is missing.');
      return;
    }

    const signer = createSigner({ algorithm: 'HS256', key, expiresIn: '7d' });
    const token = signer({
      tenant_id: args.tenantId,
      person_id: args.personId,
      email: args.email.toLowerCase().trim(),
      purpose: 'confirm-subscription',
    });
    const confirmUrl = `${env.appUrl}/confirm-subscription?token=${token}`;

    await this.submissionRepo.queueSubscriptionConfirmation(trx, {
      tenant_id: args.tenantId,
      email: args.email,
      first_name: args.firstName,
      confirm_url: confirmUrl,
    });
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
   * plus the org name; closed (unpublished/archived) forms return a status the page shows as a
   * "closed" card. Throws NOT_FOUND when the slug doesn't exist at all.
   */
  public async getPublicFormBySlug(slug: string, tenantId: string) {
    const form = await this.getRepo().getBySlugPublic(tenantId, slug);
    // Donation forms have slugs too (every form does) but render on the separate server-rendered
    // /api/forms/d/:slug page with the amount field — never on the /f/:slug SPA page.
    if (!form || form.form_type === 'donation' || form.form_type === 'recurring_donation') {
      throw new NotFoundError('Form not found.');
    }
    const orgName = await publicOrgName(String(form.tenant_id));
    if (form.status !== 'published') {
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
