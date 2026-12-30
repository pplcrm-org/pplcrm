import type {
  CompanionPersonResult,
  CompanionSurveyType,
  DoorResultTrigger,
  KnockResponse,
  SupportLevel,
  VotingStatus,
} from '../../../../../../../libs/common/src';
import { TASK_OPEN_STATUSES } from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Kysely, Transaction } from 'kysely';
import { emitDomainEvent } from '../../../lib/domain-events';
import { maySendConfirmationLink } from '../../../lib/public-submission';
import { inSavepoint } from '../../../lib/savepoint';
import { logger } from '../../../logger';
import { mustConfirmByEmail, queueSubscriptionConfirmation } from '../../campaigns/subscription-confirmation';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import type { TurfLookupsService } from './turf-lookups.service';

/** What a voter said at the door → the campaign support scale (§15). */
const KNOCK_RESPONSE_TO_SUPPORT: Partial<Record<KnockResponse, SupportLevel>> = {
  supporter: 'strong',
  undecided: 'undecided',
  non_supporter: 'against',
};

/**
 * "Not voting" / "Already voted" are turnout facts, not stances — they feed
 * voting_status. Door canvassing overwhelmingly happens during the advance-poll
 * window, so "already voted" is recorded as voted_advance.
 */
const KNOCK_RESPONSE_TO_VOTING: Partial<Record<KnockResponse, VotingStatus>> = {
  not_voting: 'not_voting',
  already_voted: 'voted_advance',
};

/**
 * The door results that ask somebody to correct the record. `prefix` starts the task's name and is
 * also the dedupe key: one open task of a kind per person, matched by it rather than by a flag column.
 */
const REVIEW_TASKS: Partial<Record<CompanionPersonResult, { prefix: string; withNote: string; withoutNote: string }>> =
  {
    data_error: {
      prefix: 'Check door data:',
      withNote: 'A canvasser flagged this record at the door:',
      withoutNote: 'A canvasser flagged this record at the door without saying what was wrong.',
    },
    moved: {
      prefix: 'Check address:',
      withNote:
        'A canvasser was told that this person has moved. Find their new address, or take them out of the household:',
      withoutNote:
        'A canvasser was told that this person has moved. Find their new address, or take them out of the household.',
    },
  };

/** The answers of a survey that can start an automation. The others say how somebody votes, not for whom. */
const KNOCK_RESPONSE_TO_TRIGGER: Partial<Record<KnockResponse, DoorResultTrigger>> = {
  supporter: 'supporter',
  undecided: 'undecided',
  non_supporter: 'non_supporter',
};

const POSTGRES_UNIQUE_VIOLATION = '23505';
const EMAIL_SAVEPOINT = 'door_email';
const DOOR_RESULT_SAVEPOINT = 'door_result';
const SUBSCRIBED_SAVEPOINT = 'door_subscribed';

// Said without "unsubscribed": a volunteer does not need to know what the person did before.
const CONFIRM_BY_EMAIL_WARNING =
  'Saved — but not subscribed to updates yet. They get an email with a link, and are subscribed once they open it.';
const CONFIRM_LIMIT_WARNING =
  'Saved — but not subscribed to updates. They already got several emails with a link to confirm today, and are subscribed once they open one.';

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === POSTGRES_UNIQUE_VIOLATION;
}

/** What an earlier result on the same turf said about the same resident, or about the whole door. */
interface EarlierAnswers {
  outcome: string;
  response: string | null;
  wants_volunteer: boolean;
  wants_yard_sign: boolean;
  set_dnc: boolean;
  subscribe: boolean;
  contact_phone: string | null;
  contact_email: string | null;
  knocked_at: Date;
}

/** What a recorded door result changes elsewhere in the CRM: tasks, campaign facts, subscriptions, requests. */
export class CompanionSideEffectsService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
  ) {
    super(deps);
  }

  /**
   * The writes a one-tap person code triggers, in the op's transaction.
   *
   * `not_home` / `refused` are reports of a visit and change nothing about the person — the knock
   * row IS the record. The others are corrections to the file:
   *
   * - **deceased** stamps `deceased_at` and sets `do_not_contact`. Sending one more letter
   *   to a dead person is the single most damaging thing a campaign's data can do, so the
   *   suppression is not optional and does not wait for staff review. The date is only ever
   *   set once — a second report must not overwrite when we first learned it.
   * - **data_error** writes nothing to the person. A volunteer saying "this record is
   *   wrong" is a report, not a diagnosis, and guessing which field they meant would be
   *   worse than leaving it alone. It opens a task for the campaign admin instead, so a
   *   human with the full record decides. One open task per person at a time — a family of
   *   four with a wrong address should not become four identical tasks.
   * - **moved** opens a task to check the address in the same way. The volunteer rarely knows the
   *   new one, so the person stays in the household until staff decide.
   */
  public async applyPersonResultSideEffects(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      turf_id: string;
      person_id: string;
      actor: string;
      result: CompanionPersonResult;
      note: string | null;
      op_id: string;
    },
  ): Promise<void> {
    const { tenant_id, person_id, actor, result, note } = input;

    if (result === 'deceased') {
      await trx
        .updateTable('persons')
        .set({ deceased_at: new Date(), updatedby_id: actor, updated_at: new Date() })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', person_id)
        .where('deceased_at', 'is', null)
        .execute();
      // The DNC has to land even on a person already marked deceased by an earlier knock —
      // the guarded update above skips them entirely.
      await this.markPersonsDoNotContact(trx, { tenant_id, actor, person_id });
      return;
    }

    // Recorded at each visit, so a second "not home" is a new result.
    if (result === 'not_home' || result === 'moved') {
      await this.announceDoorResult(trx, { ...input, result });
    }
    const review = REVIEW_TASKS[result];
    if (!review) return;

    const open = await trx
      .selectFrom('tasks')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('person_id', '=', person_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('name', 'like', `${review.prefix}%`)
      .executeTakeFirst();
    if (open) return;

    const person = await trx
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
    const who = [person?.first_name, person?.last_name].filter(Boolean).join(' ') || 'a resident';
    const campaignId = await this.lookups.resolveKnockCampaignId(tenant_id, input.turf_id, trx);
    const admin = campaignId
      ? await trx
          .selectFrom('campaigns')
          .select(['admin_id'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', campaignId)
          .executeTakeFirst()
      : null;

    await trx
      .insertInto('tasks')
      .values({
        tenant_id,
        name: `${review.prefix} ${who}`.slice(0, 200),
        details: note?.trim() ? `${review.withNote}\n\n${note.trim()}` : review.withoutNote,
        status: 'todo',
        priority: 'low',
        person_id,
        // Falls back to the staff account whose link is being walked. Somebody real owns it
        // either way — an unassigned task is one nobody notices.
        assigned_to: admin?.admin_id != null ? String(admin.admin_id) : actor,
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'tasks', 'insert'>)
      .execute();
  }

  /**
   * Starts the `door_result` automations, in the op's transaction. A fault in one must not lose what
   * the volunteer recorded, and a repeated op starts none twice.
   */
  private async announceDoorResult(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; op_id: string; result: DoorResultTrigger },
  ): Promise<void> {
    try {
      await inSavepoint(trx, DOOR_RESULT_SAVEPOINT, () =>
        emitDomainEvent(
          {
            type: 'door.result_recorded',
            tenantId: input.tenant_id,
            personId: input.person_id,
            result: input.result,
            triggerKey: `door:${input.op_id}`,
          },
          trx,
        ),
      );
    } catch (err: unknown) {
      logger.error({ err, tenant_id: input.tenant_id }, 'Failed to announce a door result');
    }
  }

  /** The follow-up writes a survey triggers (spec §3.5) — all in the op's transaction. */
  public async applySurveySideEffects(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      turf_id: string;
      household_id: string;
      actor: string;
      /** "via Canvass Companion (name)" — carried so a delivery logged here says who made it. */
      via: string;
      canvasser_name: string;
      /** The volunteer as a person in the CRM. */
      volunteer_person_id: string | null;
      survey: CompanionSurveyType;
      /** The knock this survey was just saved as, so an earlier survey can be told from it. */
      op_id: string;
      /** When the volunteer recorded it, which can be hours before a phone without signal sends it. */
      recorded_at: Date;
      /** The answer of `mayAskToConfirm` for this survey, asked before the transaction. */
      may_ask_to_confirm: boolean;
    },
  ): Promise<string | undefined> {
    const { tenant_id, turf_id, household_id, actor, survey } = input;
    // Best-effort side effects that could not land — returned so the ack can tell the
    // volunteer instead of painting unqualified success (REVIEW7 B6).
    const warnings: string[] = [];
    const personId = survey.person_id != null ? String(survey.person_id) : null;
    const campaignId = await this.lookups.resolveKnockCampaignId(tenant_id, turf_id, trx);
    const earlier = await this.earlierAnswers(trx, { ...input, person_id: personId });
    // What the screen started from. It starts from the last survey and sends every answer again, so an
    // answer that is the same as in `previous` says nothing new: it was applied then, and staff may have
    // changed the record since. A result such as "not home" empties the screen, so nothing is repeated.
    const latest = earlier[0];
    const previous =
      personId == null
        ? earlier.find((answers) => answers.outcome === 'conversation')
        : latest?.outcome === 'conversation'
          ? latest
          : undefined;

    // First, while the resident's record still shows who changed it last before this survey.
    if (personId && survey.senior !== undefined) {
      await this.saveSenior(trx, {
        tenant_id,
        household_id,
        person_id: personId,
        actor,
        senior: survey.senior,
        recorded_at: input.recorded_at,
      });
    }

    // Support / turnout facts (person-level only, and only with a stance).
    if (personId && survey.support && survey.support !== previous?.response && campaignId) {
      const support = KNOCK_RESPONSE_TO_SUPPORT[survey.support];
      const voting = KNOCK_RESPONSE_TO_VOTING[survey.support];
      // A reminder says neither, so what is on file stays as it is.
      if (support || voting) {
        await this.factsRepo.upsertFact(
          {
            tenant_id,
            campaign_id: campaignId,
            person_id: personId,
            user_id: actor,
            ...(support ? { support_level: support } : {}),
            ...(voting ? { voting_status: voting } : {}),
            source: 'canvass',
            recorded_at: input.recorded_at,
          },
          trx,
        );
      }
    }

    // "Wants a yard sign" → a Deliveries intake request (spec §3.6/§4), unless
    // the household already has an open one (same guard as staff addRequest), the answer
    // is only repeated from a survey whose request has been dealt with, or a sign was handed over
    // after the answer was given.
    if (survey.wants_yard_sign && campaignId) {
      const open = await trx
        .selectFrom('delivery_requests')
        .select(['id'])
        .where('tenant_id', '=', tenant_id)
        .where('household_id', '=', household_id)
        // Yard signs only — the per-purpose open index means a flyer request neither blocks
        // nor satisfies "wants a yard sign".
        .where('purpose', '=', 'yard_sign')
        .where('status', 'in', ['new', 'approved'])
        .executeTakeFirst();
      const sign = { tenant_id, household_id, campaign_id: campaignId };
      const asksAnew =
        !open &&
        !(previous?.wants_yard_sign && (await this.hasClosedSignRequest(trx, sign))) &&
        !(await this.deliveries.hasSignDeliveredAfter(trx, { ...sign, since: input.recorded_at }));
      if (asksAnew) {
        await trx
          .insertInto('delivery_requests')
          .values({
            tenant_id,
            campaign_id: campaignId,
            household_id,
            person_id: personId,
            web_form_id: null,
            source: 'canvass',
            status: 'new',
            purpose: 'yard_sign',
            notes: null,
            createdby_id: actor,
            updatedby_id: actor,
          })
          // The pre-check above and a concurrent staff/web request can both see "no open request"
          // and race to insert. The partial unique index uq_delivery_requests_open_per_household is
          // the real guard; DO NOTHING makes the loser a no-op instead of a 23505 that would abort
          // this whole companion-op transaction. (No cast needed — 'canvass' is in the source union.)
          .onConflict((oc) => oc.doNothing())
          .execute();
      }

      // "…and I gave them one just now". Asking and handing the sign over happen in the same
      // half-minute at a door, so they are one save — the alternative is a canvasser waiting
      // on a sync before a second tap they will forget to make. Best-effort by design: an
      // 'other_campaign' outcome must not reject the whole survey — the conversation, contact
      // capture and DNC in this op still land — but it is surfaced as an ack warning rather
      // than swallowed, because the delivery was recorded nowhere and a driver stays routed to
      // this house (REVIEW7 B6).
      if (survey.yard_sign_delivered) {
        const signResult = await this.deliveries.deliverHouseholdSign(
          trx,
          this.lookups.companionAuth(tenant_id, actor),
          {
            household_id,
            campaign_id: campaignId,
            person_id: personId,
            via: input.via,
            handover: { delivered_at: input.recorded_at, delivered_by_person_id: input.volunteer_person_id },
          },
        );
        if (signResult === 'other_campaign') {
          warnings.push(
            "Saved — but the sign handover was not recorded: another campaign is handling this household's sign request. Tell your organizer.",
          );
        }
      }
    }

    // "Do not contact" — the global compliance flag (§15). Only the latest result counts here, for the
    // whole door too: after a result such as "no answer" a reloaded phone shows the household survey
    // without this tick, so the tick is a new refusal. Applying a repeated one is the smaller mistake.
    const repeatsDnc = latest?.outcome === 'conversation' && latest.set_dnc;
    if (survey.set_dnc && !repeatsDnc) {
      if (personId) {
        await this.markPersonsDoNotContact(trx, { tenant_id, actor, person_id: personId });
      } else if (await this.isPlaceholderHousehold(trx, tenant_id, household_id)) {
        warnings.push(
          'Saved — but nobody was marked "do not contact": this door is where people without an address are kept, not one home. Open the person and tick it there.',
        );
      } else {
        await this.markHouseholdDoNotContact(trx, input);
      }
    }

    if (personId) {
      // Contact capture: fill blanks only — a doorstep answer never overwrites
      // what the CRM already knows (the knock row keeps the captured value).
      const newPhone = survey.contact_phone !== previous?.contact_phone ? survey.contact_phone : null;
      const newEmail = survey.contact_email !== previous?.contact_email ? survey.contact_email : null;
      if (newPhone || newEmail) {
        const person = await trx
          .selectFrom('persons')
          .select(['mobile', 'email'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .executeTakeFirst();
        if (newPhone && !person?.mobile) {
          await trx
            .updateTable('persons')
            .set({ mobile: newPhone, updatedby_id: actor, updated_at: new Date() })
            .where('tenant_id', '=', tenant_id)
            .where('id', '=', personId)
            .execute();
        }
        if (newEmail && !person?.email) {
          await this.saveDoorEmail(trx, { tenant_id, person_id: personId, actor, email: newEmail });
        }
      }

      // "Subscribe to updates" — consent captured at the door. Somebody who unsubscribed must confirm it
      // with the link in an email, because the volunteer can be given another person's address.
      if (survey.subscribe && campaignId) {
        const person = await this.findSubscriber(trx, tenant_id, personId);
        const email = survey.contact_email ?? person?.email ?? null;
        // Newsletters go to the address on the contact.
        const mailedTo = person?.email || survey.contact_email || null;
        const subscriber = { tenant_id, campaign_id: campaignId, person_id: personId, email: mailedTo };
        const unsubscribed = mailedTo ? await mustConfirmByEmail(trx, subscriber) : null;
        const agreedAt = this.consentGivenAt(input.recorded_at, earlier);
        if (mailedTo && unsubscribed) {
          // A tick that is only repeated, or older than the unsubscribe, asks for nothing new.
          const asksAnew = agreedAt === input.recorded_at && input.recorded_at > unsubscribed.unsubscribed_at;
          if (asksAnew && input.may_ask_to_confirm) {
            await queueSubscriptionConfirmation(trx, {
              tenantId: tenant_id,
              campaignId,
              personId,
              email: mailedTo,
              firstName: person?.first_name ?? null,
            });
            warnings.push(CONFIRM_BY_EMAIL_WARNING);
          } else if (asksAnew) {
            warnings.push(CONFIRM_LIMIT_WARNING);
          }
        } else if (email) {
          const subscribed = await this.subscriptionsRepo.setStatus(
            {
              tenant_id,
              campaign_id: campaignId,
              person_id: personId,
              email,
              status: 'subscribed',
              consent_source: 'canvass',
              user_id: actor,
              recorded_at: agreedAt,
            },
            trx,
          );
          if (subscribed) await this.announceSubscribed(trx, tenant_id, personId);
        } else {
          warnings.push(
            'Saved — but not subscribed to updates: there is no email address on file. Ask for one, add it to the survey and save again.',
          );
        }
      }

      // "Wants to volunteer" → first-class volunteer standing (§15), a machine
      // update, not a tag. Only fills a NULL status so an existing active/former
      // classification is never clobbered.
      if (survey.wants_volunteer && !previous?.wants_volunteer) {
        await trx
          .updateTable('persons')
          .set({ volunteer_status: 'prospective', updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where('volunteer_status', 'is', null)
          .execute();
      }

      // Last, so that the conditions of an automation see everything this survey changed. Somebody who
      // asked not to be contacted starts nothing.
      if (!survey.set_dnc) {
        const told = { tenant_id, person_id: personId, op_id: input.op_id };
        const stance = survey.support && KNOCK_RESPONSE_TO_TRIGGER[survey.support];
        if (stance && survey.support !== previous?.response) {
          await this.announceDoorResult(trx, { ...told, result: stance });
        }
        if (survey.wants_volunteer && !previous?.wants_volunteer) {
          await this.announceDoorResult(trx, { ...told, result: 'wants_volunteer' });
        }
      }
    }

    return warnings.length > 0 ? warnings.join(' ') : undefined;
  }

  /**
   * Whether this survey may send the email that asks a person who unsubscribed to confirm. It counts
   * towards the daily number of those emails to one address, shared with the signup forms, so ask only
   * once for a survey. Must run before the survey's transaction, because the count needs a database
   * connection of its own.
   */
  public async mayAskToConfirm(input: {
    tenant_id: string;
    turf_id: string;
    survey: CompanionSurveyType;
    op_id: string;
  }): Promise<boolean> {
    const { tenant_id, turf_id, survey } = input;
    if (!survey.subscribe || survey.person_id == null) return false;
    const db = this.subscriptionsRepo.db;
    const person_id = String(survey.person_id);
    const campaign_id = await this.lookups.resolveKnockCampaignId(tenant_id, turf_id);
    const person = await this.findSubscriber(db, tenant_id, person_id);
    const email = person?.email || survey.contact_email || null;
    if (!campaign_id || !email) return false;
    if (!(await mustConfirmByEmail(db, { tenant_id, campaign_id, person_id, email }))) return false;
    // The phone sends a result again when it got no answer.
    const applied = await db
      .selectFrom('companion_ops')
      .select('op_id')
      .where('tenant_id', '=', tenant_id)
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    return !applied && (await maySendConfirmationLink(tenant_id, email));
  }

  private findSubscriber(
    db: Kysely<Models> | Transaction<Models>,
    tenant_id: string,
    person_id: string,
  ): Promise<{ email: string | null; first_name: string | null } | undefined> {
    return db
      .selectFrom('persons')
      .select(['email', 'first_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
  }

  /**
   * The earlier results on this turf for the same resident, or for the whole door when `person_id` is
   * null, newest first: the ones recorded no later than this survey.
   *
   * Results that are no survey are included. "Not home" after a resident's survey empties that screen.
   * A result for the whole door leaves the household survey filled in.
   */
  private async earlierAnswers(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      turf_id: string;
      household_id: string;
      person_id: string | null;
      op_id: string;
      recorded_at: Date;
    },
  ): Promise<EarlierAnswers[]> {
    return trx
      .selectFrom('turf_knocks')
      .select([
        'outcome',
        'response',
        'wants_volunteer',
        'wants_yard_sign',
        'set_dnc',
        'subscribe',
        'contact_phone',
        'contact_email',
        'knocked_at',
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('household_id', '=', input.household_id)
      .where('person_id', input.person_id == null ? 'is' : '=', input.person_id)
      .where((eb) => eb.or([eb('client_knock_id', 'is', null), eb('client_knock_id', '!=', input.op_id)]))
      .where('knocked_at', '<=', input.recorded_at)
      .orderBy('knocked_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
  }

  /**
   * When "subscribe to updates" was agreed to: at the first of the surveys in a row that carry it. The
   * later ones only repeat the tick and ask for nothing new, also when the person has unsubscribed since. To record a
   * new agreement the volunteer saves the survey without the tick and then with it.
   */
  private consentGivenAt(recordedAt: Date, earlier: readonly EarlierAnswers[]): Date {
    let givenAt = recordedAt;
    for (const answers of earlier) {
      if (answers.outcome !== 'conversation' || !answers.subscribe) break;
      givenAt = answers.knocked_at;
    }
    return givenAt;
  }

  /** Tell the automations that this person is subscribed now. A fault in one must not lose the survey. */
  private async announceSubscribed(trx: Transaction<Models>, tenantId: string, personId: string): Promise<void> {
    try {
      await inSavepoint(trx, SUBSCRIBED_SAVEPOINT, () =>
        emitDomainEvent({ type: 'person.subscription_changed', tenantId, personId, status: 'subscribed' }, trx),
      );
    } catch (err: unknown) {
      logger.error({ err }, 'Failed to trigger subscription_changed workflows');
    }
  }

  /** Whether this household's yard sign was already delivered or declined in this campaign. */
  private async hasClosedSignRequest(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string; campaign_id: string },
  ): Promise<boolean> {
    const closed = await trx
      .selectFrom('delivery_requests')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', '=', input.household_id)
      .where('campaign_id', '=', input.campaign_id)
      .where('purpose', '=', 'yard_sign')
      .where('status', 'in', ['delivered', 'declined'])
      .limit(1)
      .executeTakeFirst();
    return closed != null;
  }

  /** Mark one person, or everyone in a household, do-not-contact on every channel. */
  private async markPersonsDoNotContact(
    trx: Transaction<Models>,
    input: { tenant_id: string; actor: string } & ({ person_id: string } | { household_id: string }),
  ): Promise<void> {
    await trx
      .updateTable('persons')
      .set({
        do_not_contact: true,
        // Null is every channel. A person who had refused email only has now refused everything.
        do_not_contact_channels: null,
        updatedby_id: input.actor,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .$call((qb) =>
        'person_id' in input ? qb.where('id', '=', input.person_id) : qb.where('household_id', '=', input.household_id),
      )
      .where((eb) => eb.or([eb('do_not_contact', '=', false), eb('do_not_contact_channels', 'is not', null)]))
      .execute();
  }

  /**
   * "Do not contact" said for the whole household: the household is marked, so that it stays so when
   * somebody moves in or nobody is on file, and so is everyone who lives there now, because letters,
   * emails and calls are decided by person. An existing mark keeps its first time and name.
   */
  private async markHouseholdDoNotContact(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string; actor: string; canvasser_name: string; recorded_at: Date },
  ): Promise<void> {
    const { tenant_id, household_id, actor } = input;
    await trx
      .updateTable('households')
      .set({
        do_not_contact: true,
        do_not_contact_at: input.recorded_at,
        do_not_contact_by: input.canvasser_name,
        updatedby_id: actor,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', household_id)
      .where('do_not_contact', '=', false)
      .execute();
    await this.markPersonsDoNotContact(trx, { tenant_id, actor, household_id });
  }

  /** The household that holds everyone without an address. A mark on it would silence unrelated people. */
  private async isPlaceholderHousehold(
    trx: Transaction<Models>,
    tenant_id: string,
    household_id: string,
  ): Promise<boolean> {
    const tenant = await trx
      .selectFrom('tenants')
      .select('placeholder_household_id')
      .where('id', '=', tenant_id)
      .executeTakeFirst();
    return tenant?.placeholder_household_id != null && String(tenant.placeholder_household_id) === household_id;
  }

  /**
   * "65 or older", as answered at the door. A person nobody recorded an age for takes the answer when it
   * is yes; "no" for them stays unrecorded, because an older app sends it for everyone who was not asked.
   *
   * An answer that replaces a recorded one must be the later of the two. Survey results can arrive hours
   * late, and staff may have corrected the record in between. The record keeps only the time of its last
   * change, of any field. So the answer is applied when the record has not changed since the answer was
   * given, or when that last change was itself a door result given earlier (several results of one phone
   * arrive together). Otherwise the record is left as it is.
   */
  private async saveSenior(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      household_id: string;
      person_id: string;
      actor: string;
      senior: boolean;
      recorded_at: Date;
    },
  ): Promise<void> {
    await trx
      .updateTable('persons')
      .set({ senior: input.senior, updated_at: new Date(), updatedby_id: input.actor })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .where((eb) => {
        const answerIsLater = eb.and([
          eb('senior', '=', !input.senior),
          eb.or([
            eb('updated_at', '<=', input.recorded_at),
            // A door result and the change it makes are written in one transaction, so they carry the same time.
            eb.exists(
              eb
                .selectFrom('turf_knocks as k')
                .select('k.id')
                .where('k.tenant_id', '=', input.tenant_id)
                .where('k.household_id', '=', input.household_id)
                .where('k.knocked_at', '<=', input.recorded_at)
                .whereRef('k.created_at', '=', 'persons.updated_at'),
            ),
          ]),
        ]);
        return input.senior ? eb.or([eb('senior', 'is', null), answerIsLater]) : answerIsLater;
      })
      .execute();
  }

  /**
   * Save an email address given at the door as the person's main address. Two people in a workspace
   * cannot share a main address, and couples often give the same one, so an address that is already
   * somebody else's is saved as this person's second email instead, where staff see it on the record.
   *
   * The write runs inside a savepoint: a refused statement would otherwise undo the whole survey.
   * Trying it, rather than looking first, also covers someone else saving the address at the same time.
   */
  private async saveDoorEmail(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; actor: string; email: string },
  ): Promise<void> {
    try {
      await inSavepoint(trx, EMAIL_SAVEPOINT, async () => {
        await trx
          .updateTable('persons')
          .set({ email: input.email, updatedby_id: input.actor, updated_at: new Date() })
          .where('tenant_id', '=', input.tenant_id)
          .where('id', '=', input.person_id)
          .execute();
      });
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
      await trx
        .updateTable('persons')
        .set({ email2: input.email, updatedby_id: input.actor, updated_at: new Date() })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', input.person_id)
        .where((eb) => eb.or([eb('email2', 'is', null), eb('email2', '=', '')]))
        .execute();
    }
  }
}
