import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { env } from '../../../../env';
import { createSigner } from 'fast-jwt';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import type { PublicSubmissionRepo } from '../repositories/public-submission.repo';
import type { WebFormsRepo } from '../repositories/web-forms.repo';
import type { WebFormsDeps } from './web-forms-service.base';
import {
  HONEYPOT_FIELD,
  isDonationType,
  type SubmissionAddress,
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
export type ExistingPerson = NonNullable<Awaited<ReturnType<PublicSubmissionRepo['findPersonByEmail']>>>;

/**
 * For a brand-new person who sent an address: the campaign's household at that address, created
 * when there is none. Returns `fallbackHouseholdId` only if the insert returned no row.
 */
export async function findOrCreateAddressHousehold(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: {
    tenantId: string;
    campaignId: string;
    creatorId: string;
    address: SubmissionAddress;
    fallbackHouseholdId: string;
  },
): Promise<string> {
  const { tenantId, campaignId, creatorId } = args;
  const { street1, city, state, zip, country } = args.address;
  let finalHouseholdId = args.fallbackHouseholdId;
  const fp_street = fingerprintStreet({ street1 });
  const fp_full = fingerprintFull({
    street1,
    city,
    state,
    zip,
    country,
  });

  const householdRepo = new HouseholdRepo();
  const existingHh = await submissionRepo.findHouseholdIdByAddress(trx, {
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
  return finalHouseholdId;
}

/**
 * Links the submission to the contact who already has this email (filling only an empty name or
 * mobile), or creates the person in `finalHouseholdId` and announces `person.created` (a failure is
 * only logged). Returns the person's id.
 */
export async function linkOrCreatePerson(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
  args: {
    existing: ExistingPerson | undefined;
    tenantId: string;
    campaignId: string;
    finalHouseholdId: string;
    creatorId: string;
    email: string;
    contact: SubmissionContact;
  },
): Promise<string> {
  const { existing, tenantId, campaignId, finalHouseholdId, creatorId, email } = args;
  const { firstName, lastName, mobile, notes } = args.contact;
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
      await submissionRepo.updatePerson(trx, {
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
    const insertRes = await submissionRepo.insertPerson(trx, insertRow);
    personId = String(insertRes.id);

    // Trigger contact created workflow
    try {
      await emitDomainEvent({ type: 'person.created', tenantId, personId, origin: 'web_form' }, trx);
    } catch (err) {
      logger.error({ err }, 'Failed to trigger contact_created workflow in WebFormsController');
    }
  }
  return personId;
}

/**
 * Inserts a transactional-outbox job that emails a person a signed confirmation link. The job
 * runs only if the surrounding submission transaction commits, keeping the pending person and the
 * confirmation email consistent.
 */
async function enqueueSubscriptionConfirmation(
  trx: Transaction<Models>,
  submissionRepo: PublicSubmissionRepo,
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

  await submissionRepo.queueSubscriptionConfirmation(trx, {
    tenant_id: args.tenantId,
    email: args.email,
    first_name: args.firstName,
    confirm_url: confirmUrl,
  });
}

/**
 * Records consent for the form's campaign. With double opt-in it queues the email with the link to
 * confirm, for everyone whose consent is waiting and unless `mayConfirm` is false. Without it, when a
 * subscribed row was really added, it announces that; a failure of the announcement is only logged.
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
    creatorId: string;
  },
): Promise<void> {
  const { tenantId, campaignId, personId, email, firstName, doubleOptIn, mayConfirm, creatorId } = args;
  // Consent lives in campaign_subscriptions (§15): a form submission is
  // consent for THIS form's campaign only — pending until confirmed when
  // the tenant requires double opt-in. doNothing keeps an existing row
  // (including a deliberate 'unsubscribed') authoritative over re-submits.
  const insertedSubscription = await submissionRepo.insertFormSubscription(trx, {
    tenant_id: tenantId,
    campaign_id: campaignId,
    person_id: personId,
    email,
    status: doubleOptIn ? 'pending' : 'subscribed',
    consent_at: doubleOptIn ? null : new Date(),
    user_id: creatorId,
  });

  // The link is the only way to confirm, so it goes to someone who was already a contact too, and again
  // to someone who has not confirmed yet (the link expires). Never to a person who is already subscribed
  // or who unsubscribed.
  if (doubleOptIn && mayConfirm) {
    const waiting =
      insertedSubscription !== undefined ||
      (await submissionRepo.findSubscriptionStatus(trx, {
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
      })) === 'pending';
    if (waiting) await enqueueSubscriptionConfirmation(trx, submissionRepo, { tenantId, personId, email, firstName });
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
    : JSON.parse((form.target_tags as any) || '[]');
  const systemTagName = `source: ${form.name}`;
  // "Donor" is derived from donations data (§15) — no tag on donation forms.
  const allTagsToApply = [...targetTags, systemTagName];

  for (const tagName of allTagsToApply) {
    const normalizedTagName = tagName.trim().toLowerCase();
    if (!normalizedTagName) continue;

    let tag = await submissionRepo.findTagIdByName(trx, { tenant_id: tenantId, name: normalizedTagName });

    if (!tag) {
      const insertTagRes = await submissionRepo.insertTag(trx, {
        tenant_id: tenantId,
        name: normalizedTagName,
        user_id: creatorId,
      });
      tag = { id: insertTagRes.id };
    }

    const mapExists = await submissionRepo.findPersonTag(trx, {
      tenant_id: tenantId,
      person_id: personId,
      tag_id: tag.id,
    });

    if (!mapExists) {
      await submissionRepo.insertPersonTag(trx, {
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
    const inList = await repos.submissionRepo.findListMembership(trx, {
      tenant_id: tenantId,
      person_id: personId,
      list_id: listId,
    });

    if (!inList) {
      await repos.submissionRepo.insertListMembership(trx, {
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
}

/**
 * The last step of the transaction: announces `web_form.submitted` (a failure is only logged),
 * writes the activity entry, stores the answers of a standard form, and queues the notification
 * emails job.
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
  },
): Promise<void> {
  const { form, tenantId, formId, personId, creatorId, payload, email, thankSubmitter } = args;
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
    });
  }

  // Queue email notification job in background
  await submissionRepo.queueFormNotification(trx, {
    tenant_id: tenantId,
    form_id: String(form.id),
    thank_submitter: thankSubmitter,
    email,
    first_name: firstName,
    last_name: lastName,
    mobile,
    notes,
  });
}
