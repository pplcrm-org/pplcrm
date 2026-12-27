import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { slugAfterRename } from '@common';
import { findOrCreateSubmittedAddressHousehold, type SubmittedAddress } from '../../households/submitted-address';
import { InternalError } from '../../../errors/app-errors';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import type { StallOrigin } from '../../../lib/stall-origin';
import { mustConfirmByEmail, queueSubscriptionConfirmation } from '../../campaigns/subscription-confirmation';
import type { PublicSubmissionRepo } from '../repositories/public-submission.repo';
import type { WebFormsRepo } from '../repositories/web-forms.repo';
import type { WebFormsDeps } from './web-forms-service.base';
import {
  HONEYPOT_FIELD,
  isDonationType,
  type SubmissionContact,
  type SubmissionPayload,
} from './public-submission.stages';

/**
 * The steps inside the transaction of a public form submission. Every function here must be called
 * inside that transaction with its `trx`; `PublicSubmissionService.writeSubmission` calls them in
 * order. Each takes the repository it writes through as a parameter and keeps nothing between calls.
 */

/** The `web_forms` row a submission is made to. */
export type PublishedForm = NonNullable<Awaited<ReturnType<WebFormsRepo['getBySlugPublic']>>>;

/** The contact a submitted email already belongs to. */
type ExistingPerson = NonNullable<Awaited<ReturnType<PublicSubmissionRepo['findPersonByEmail']>>>;

/**
 * Links the submission to the contact who already has this email (filling only an empty name or
 * mobile), or creates the person and announces `person.created` (a failure is only logged). Returns
 * the person's id and their household.
 *
 * The insert decides who is new, not the lookup before it: when the same visitor submits twice at one
 * moment, the second insert waits for the first and then links to the person it created. Only a person
 * this submission created is put at the address it carries. Matching a contact by email is a LINK, not
 * permission to edit them: a stranger who types someone's email address must not move them.
 */
export async function linkOrCreatePerson(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: {
    tenantId: string;
    campaignId: string;
    placeholderHouseholdId: string;
    creatorId: string;
    email: string;
    contact: SubmissionContact;
    address: SubmittedAddress | null;
  },
): Promise<{ personId: string; householdId: string }> {
  const { tenantId, campaignId, placeholderHouseholdId, creatorId, email, contact, address } = args;
  const byEmail = { tenant_id: tenantId, lowercase_email: email.toLowerCase() };

  const existing = await submissionRepo.findPersonByEmail(trx, byEmail);
  if (existing) return linkExistingPerson(trx, submissionRepo, { existing, tenantId, creatorId, contact });

  const inserted = await submissionRepo.insertPerson(trx, {
    tenant_id: tenantId,
    campaign_id: campaignId,
    household_id: placeholderHouseholdId,
    createdby_id: creatorId,
    updatedby_id: creatorId,
    first_name: contact.firstName,
    last_name: contact.lastName,
    email,
    mobile: contact.mobile,
    notes: contact.notes,
  });
  if (!inserted) {
    const justCreated = await submissionRepo.findPersonByEmail(trx, byEmail);
    // Only possible when that person was deleted in the instant between the two statements.
    if (!justCreated) throw new InternalError('The person with the submitted email could not be found or created.');
    return linkExistingPerson(trx, submissionRepo, { existing: justCreated, tenantId, creatorId, contact });
  }

  const personId = String(inserted.id);
  let householdId = placeholderHouseholdId;
  if (address) {
    householdId = await findOrCreateSubmittedAddressHousehold(trx, {
      tenant_id: tenantId,
      campaign_id: campaignId,
      user_id: creatorId,
      address,
    });
    await submissionRepo.updatePerson(trx, { tenant_id: tenantId, id: personId, row: { household_id: householdId } });
  }

  // Trigger contact created workflow
  try {
    await emitDomainEvent({ type: 'person.created', tenantId, personId, origin: 'web_form' }, trx);
  } catch (err) {
    logger.error({ err }, 'Failed to trigger contact_created workflow in WebFormsController');
  }
  return { personId, householdId };
}

/**
 * The ONLY writes an anonymous submission may make to a contact who already exists: fill a name or
 * mobile that is currently empty. It can never overwrite a value that is already there, never move the
 * person's household, and never touch their notes.
 *
 * Filling blanks is kept deliberately. Email is this feature's identity key, so a supporter imported
 * from a voter file with nothing but an address signing up here is the normal case, and refusing to
 * record their name would gut the feature. It is strictly additive, bounded by the per-answer length
 * cap, and reversible by staff.
 *
 * The submitted notes are NOT appended. They are already stored verbatim on the form_submissions row
 * and shown in the Responses tab, so appending them to the contact duplicated the data while giving an
 * anonymous stranger unbounded append access to a text column on someone else's record.
 */
async function linkExistingPerson(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: { existing: ExistingPerson; tenantId: string; creatorId: string; contact: SubmissionContact },
): Promise<{ personId: string; householdId: string }> {
  const { existing, tenantId, creatorId } = args;
  const { firstName, lastName, mobile } = args.contact;
  const updateRow: OperationDataType<'persons', 'update'> = {};
  if (!existing.first_name && firstName) updateRow.first_name = firstName;
  if (!existing.last_name && lastName) updateRow.last_name = lastName;
  Object.assign(updateRow, slugAfterRename(updateRow, existing));
  if (!existing.mobile && mobile) updateRow.mobile = mobile;

  // Count real field changes rather than map keys. The old guard was
  // `Object.keys(updateRow).length > 2`, correct only because exactly two keys were always
  // seeded — any future unconditional field would have made every submission write.
  if (Object.keys(updateRow).length > 0) {
    await submissionRepo.updatePerson(trx, {
      tenant_id: tenantId,
      id: existing.id,
      row: { ...updateRow, updatedby_id: creatorId, updated_at: new Date() },
    });
  }
  return { personId: String(existing.id), householdId: String(existing.household_id ?? '') };
}

/**
 * Records consent for the form's campaign. With double opt-in it queues the email with the link to
 * confirm, for everyone whose consent is waiting and unless `mayConfirm` is false. Without it, when a
 * subscribed row was really added, it announces that; a failure of the announcement is only logged.
 *
 * For someone who unsubscribed, from all email or from this campaign, nothing is recorded: anyone can
 * type an address into a form. They get the email with the link, also without double opt-in, unless
 * `withinDailyLimit` is false. The visitor who filled in the form is not told.
 */
export async function recordFormConsent(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: {
    tenantId: string;
    campaignId: string;
    personId: string;
    email: string;
    firstName: string | null;
    doubleOptIn: boolean;
    mayConfirm: boolean;
    withinDailyLimit: boolean;
    creatorId: string;
    /** When the person gave consent, if that was not now: the time on a volunteer's tablet. */
    consentAt?: Date;
  },
): Promise<void> {
  const { tenantId, campaignId, personId, email, firstName, doubleOptIn, mayConfirm, creatorId } = args;
  const subscription = { tenant_id: tenantId, campaign_id: campaignId, person_id: personId };
  const confirmation = { tenantId, campaignId, personId, email, firstName };

  if (await mustConfirmByEmail(trx, { ...subscription, email })) {
    if (args.withinDailyLimit) await queueSubscriptionConfirmation(trx, confirmation);
    return;
  }

  // Consent lives in campaign_subscriptions (§15): a form submission is
  // consent for THIS form's campaign only — pending until confirmed when
  // the tenant requires double opt-in. doNothing keeps an existing row
  // authoritative over re-submits.
  const insertedSubscription = await submissionRepo.insertFormSubscription(trx, {
    ...subscription,
    email,
    status: doubleOptIn ? 'pending' : 'subscribed',
    consent_at: doubleOptIn ? null : (args.consentAt ?? new Date()),
    user_id: creatorId,
  });

  // The link is the only way to confirm, so it goes to someone who was already a contact too, and again
  // to someone who has not confirmed yet (the link expires). Never to a person who is already subscribed.
  if (doubleOptIn && mayConfirm) {
    const waiting =
      insertedSubscription !== undefined ||
      (await submissionRepo.findSubscriptionStatus(trx, subscription)) === 'pending';
    if (waiting) await queueSubscriptionConfirmation(trx, confirmation);
  }

  // REVIEW4 T1-2: a row that landed 'subscribed' just now is a real signup — fire the
  // new_subscriber automations. Not fired for 'pending' rows (those fire on double opt-in
  // confirmation, see confirmSubscription) nor when doNothing kept an existing row.
  if (insertedSubscription && !doubleOptIn) {
    try {
      await emitDomainEvent({ type: 'person.subscription_changed', tenantId, personId, status: 'subscribed' }, trx);
    } catch (err) {
      logger.error({ err }, 'Failed to trigger new_subscriber workflow in WebFormsController');
    }
  }
}

/**
 * Gives the person the form's target tags and its "source: <form name>" tag, creating a tag that
 * does not exist, and announces each tag newly added. A failure of an announcement is only logged.
 */
export async function applyFormTags(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: { form: PublishedForm; tenantId: string; personId: string; creatorId: string },
): Promise<void> {
  const { form, tenantId, personId, creatorId } = args;
  // Add target custom tags & read-only system tag
  const targetTags: string[] = Array.isArray(form.target_tags)
    ? form.target_tags
    : typeof form.target_tags === 'string' && form.target_tags
      ? JSON.parse(form.target_tags)
      : [];
  const systemTagName = `source: ${form.name}`;
  // "Donor" is derived from donations data (§15) — no tag on donation forms.
  // Sorted, so that two submissions which both create several tags wait for each other in one order.
  const tagNames = [...new Set([...targetTags, systemTagName].map((name) => name.trim().toLowerCase()))]
    .filter((name) => name !== '')
    .sort();

  for (const tagName of tagNames) {
    const tagId = await findOrCreateTag(trx, submissionRepo, { tenantId, name: tagName, creatorId });
    const added = await submissionRepo.insertPersonTag(trx, {
      tenant_id: tenantId,
      person_id: personId,
      tag_id: tagId,
      user_id: creatorId,
    });
    if (!added) continue;

    // Trigger tag_added and specialized subscriber workflows
    try {
      await emitDomainEvent({ type: 'person.tag_added', tenantId, personId, tagId, tagName, origin: 'web_form' }, trx);
    } catch (err) {
      logger.error({ err }, 'Failed to trigger tag_added workflow in WebFormsController');
    }
  }
}

/** The tag with this name (trimmed, lower case), created when the workspace has none. Returns its id. */
async function findOrCreateTag(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: { tenantId: string; name: string; creatorId: string },
): Promise<string> {
  const { tenantId, name, creatorId } = args;
  const tag =
    (await submissionRepo.findTagIdByName(trx, { tenant_id: tenantId, name })) ??
    (await submissionRepo.insertTag(trx, { tenant_id: tenantId, name, user_id: creatorId })) ??
    // Another submission created it since the first look: the insert waited for that one to finish.
    (await submissionRepo.findTagIdByName(trx, { tenant_id: tenantId, name }));
  if (!tag) throw new InternalError(`The tag "${name}" could not be found or created.`);
  return String(tag.id);
}

/**
 * Adds the person to each of the form's target lists they are not in yet and announces each. A
 * failure of an announcement is only logged.
 */
export async function addToTargetLists(
  trx: Transaction<Models>,
  repos: WebFormsDeps,
  args: { tenantId: string; formId: string; personId: string; creatorId: string },
): Promise<void> {
  const { tenantId, formId, personId, creatorId } = args;
  // Add target lists. map_web_forms_lists is the source of truth — its
  // FKs guarantee every row points at a live list (no dangling-id skip
  // needed, unlike the legacy JSONB target_lists document).
  const targetListRows = await repos.repo.findTargetListIds(trx, {
    tenant_id: tenantId,
    web_form_id: formId,
  });
  for (const { list_id: listId } of targetListRows) {
    const added = await repos.submissionRepo.insertListMembership(trx, {
      tenant_id: tenantId,
      person_id: personId,
      list_id: listId,
      user_id: creatorId,
    });
    if (!added) continue;

    // Trigger list joined workflows
    try {
      await emitDomainEvent({ type: 'person.joined_list', tenantId, personId, listId }, trx);
    } catch (err) {
      logger.error({ err }, 'Failed to trigger list_joined workflow in WebFormsController');
    }
  }
}

/**
 * The last step of the transaction: announces `web_form.submitted` (a failure is only logged),
 * writes the activity entry, stores the answers of a standard form, and queues the job that sends the
 * thank-you and the staff alert. On a donation form that job waits for the payment: until then there is
 * no gift to thank for or to report. Returns the id of the waiting job, or null when it runs at once.
 */
export async function recordSubmissionAndQueueEmails(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: {
    form: PublishedForm;
    tenantId: string;
    formId: string;
    personId: string;
    creatorId: string;
    payload: SubmissionPayload;
    email: string;
    contact: SubmissionContact;
    thankSubmitter: boolean;
    origin?: StallOrigin;
  },
): Promise<string | null> {
  const { form, tenantId, formId, personId, creatorId, payload, email, thankSubmitter, origin } = args;
  const { firstName, lastName, mobile, notes } = args.contact;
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
  await submissionRepo.insertSubmissionActivity(trx, {
    tenant_id: tenantId,
    user_id: creatorId,
    form_id: formId,
    form_name: form.name,
    person_id: personId,
    email,
    ...(origin
      ? {
          stall: {
            stall_link_id: origin.stallLinkId,
            volunteer_person_id: origin.volunteerPersonId,
            submitted_at: origin.submittedAt,
          },
        }
      : {}),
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
    await submissionRepo.insertFormSubmission(trx, {
      tenant_id: tenantId,
      form_id: String(form.id),
      person_id: personId,
      answers: JSON.stringify(answers),
      ...(origin
        ? {
            stall: {
              submitted_at: origin.submittedAt,
              stall_link_id: origin.stallLinkId,
              companion_session_id: origin.sessionId,
              volunteer_person_id: origin.volunteerPersonId,
            },
          }
        : {}),
    });
  }

  // Queue email notification job in background
  const awaitsPayment = isDonationType(form.form_type);
  const jobId = await submissionRepo.queueFormNotification(trx, {
    tenant_id: tenantId,
    form_id: String(form.id),
    thank_submitter: thankSubmitter,
    // One tablet can upload a hundred entries at once; staff read them in the Responses tab instead.
    alert_staff: origin === undefined,
    awaits_payment: awaitsPayment,
    email,
    first_name: firstName,
    last_name: lastName,
    mobile,
    notes,
  });
  return awaitsPayment ? jobId : null;
}
