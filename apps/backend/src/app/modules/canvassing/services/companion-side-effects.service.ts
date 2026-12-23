import type {
  CompanionPersonResult,
  CompanionSurveyType,
  KnockResponse,
  SupportLevel,
  VotingStatus,
} from '../../../../../../../libs/common/src';
import { TASK_OPEN_STATUSES } from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { sql } from 'kysely';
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
 * Task-name prefix for "Error in data" reports. Also the dedupe key — one open review task
 * per person, matched by this prefix rather than by a flag column.
 */
const DATA_ERROR_TASK_PREFIX = 'Check door data:';

const POSTGRES_UNIQUE_VIOLATION = '23505';
const EMAIL_SAVEPOINT = 'door_email';

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === POSTGRES_UNIQUE_VIOLATION;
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
   * `not_home` / `moved` / `refused` are reports of a visit and change nothing about the
   * person — the knock row IS the record. The two that do change something are corrections
   * to the file, and both were previously impossible to make from a doorstep:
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
    },
  ): Promise<void> {
    const { tenant_id, person_id, actor, result, note } = input;

    if (result === 'deceased') {
      await trx
        .updateTable('persons')
        .set({ deceased_at: new Date(), do_not_contact: true, updatedby_id: actor, updated_at: new Date() })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', person_id)
        .where('deceased_at', 'is', null)
        .execute();
      // The DNC has to land even on a person already marked deceased by an earlier knock —
      // the guarded update above skips them entirely.
      await trx
        .updateTable('persons')
        .set({ do_not_contact: true, updatedby_id: actor, updated_at: new Date() })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', person_id)
        .where('do_not_contact', '=', false)
        .execute();
      return;
    }

    if (result !== 'data_error') return;

    const open = await trx
      .selectFrom('tasks')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('person_id', '=', person_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('name', 'like', `${DATA_ERROR_TASK_PREFIX}%`)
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
        name: `${DATA_ERROR_TASK_PREFIX} ${who}`.slice(0, 200),
        details: note?.trim()
          ? `A canvasser flagged this record at the door:\n\n${note.trim()}`
          : 'A canvasser flagged this record at the door without saying what was wrong.',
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
      survey: CompanionSurveyType;
      /** The knock this survey was just saved as, so an earlier survey can be told from it. */
      op_id: string;
      /** When the volunteer recorded it, which can be hours before a phone without signal sends it. */
      recorded_at: Date;
    },
  ): Promise<string | undefined> {
    const { tenant_id, turf_id, household_id, actor, survey } = input;
    // A best-effort side effect that could not land — returned so the ack can tell the
    // volunteer instead of painting unqualified success (REVIEW7 B6).
    let warning: string | undefined;
    const personId = survey.person_id != null ? String(survey.person_id) : null;
    const campaignId = await this.lookups.resolveKnockCampaignId(tenant_id, turf_id, trx);

    // Support / turnout facts (person-level only, and only with a stance).
    if (personId && survey.support && campaignId) {
      const support = KNOCK_RESPONSE_TO_SUPPORT[survey.support];
      const voting = KNOCK_RESPONSE_TO_VOTING[survey.support];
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

    // "Wants a yard sign" → a Deliveries intake request (spec §3.6/§4), unless
    // the household already has an open one (same guard as staff addRequest), or the answer
    // is only repeated from a survey whose request has been dealt with.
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
      const asksAnew =
        !open &&
        !(await this.repeatsClosedSignRequest(trx, {
          tenant_id,
          turf_id,
          household_id,
          person_id: personId,
          campaign_id: campaignId,
          op_id: input.op_id,
        }));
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
          },
        );
        if (signResult === 'other_campaign') {
          warning =
            "Saved — but the sign handover was not recorded: another campaign is handling this household's sign request. Tell your organizer.";
        }
      }
    }

    if (personId) {
      // "Do not contact" — the global compliance flag (§15).
      if (survey.set_dnc) {
        await trx
          .updateTable('persons')
          .set({ do_not_contact: true, updatedby_id: actor, updated_at: new Date() })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .execute();
      }

      // Contact capture: fill blanks only — a doorstep answer never overwrites
      // what the CRM already knows (the knock row keeps the captured value).
      if (survey.contact_phone || survey.contact_email) {
        const person = await trx
          .selectFrom('persons')
          .select(['mobile', 'email'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .executeTakeFirst();
        if (survey.contact_phone && !person?.mobile) {
          await trx
            .updateTable('persons')
            .set({ mobile: survey.contact_phone, updatedby_id: actor, updated_at: new Date() })
            .where('tenant_id', '=', tenant_id)
            .where('id', '=', personId)
            .execute();
        }
        if (survey.contact_email && !person?.email) {
          await this.saveDoorEmail(trx, { tenant_id, person_id: personId, actor, email: survey.contact_email });
        }
      }

      // "Subscribe to updates" — consent captured at the door.
      if (survey.subscribe && campaignId) {
        const person = await trx
          .selectFrom('persons')
          .select(['email'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .executeTakeFirst();
        const email = survey.contact_email ?? person?.email ?? null;
        if (email) {
          await this.subscriptionsRepo.setStatus(
            {
              tenant_id,
              campaign_id: campaignId,
              person_id: personId,
              email,
              status: 'subscribed',
              consent_source: 'canvass',
              user_id: actor,
            },
            trx,
          );
        }
      }

      // "Wants to volunteer" → first-class volunteer standing (§15), a machine
      // update, not a tag. Only fills a NULL status so an existing active/former
      // classification is never clobbered.
      if (survey.wants_volunteer) {
        await trx
          .updateTable('persons')
          .set({ volunteer_status: 'prospective', updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where('volunteer_status', 'is', null)
          .execute();
      }

      // "65 or older" — exactly two transitions, never a blanket write.
      //
      // The toggle ships `false` on every survey, including the overwhelming majority where
      // nobody thought about age, so writing it straight through would assert "under 65"
      // about the entire turf. Instead: an ON toggle sets true where it is not already
      // true, and an OFF toggle only clears a value that was actually true — which is a
      // canvasser correcting a mis-tap or an earlier mistake, since the client pre-fills the
      // toggle from what the CRM already holds. A never-recorded person stays NULL.
      if (survey.senior) {
        await trx
          .updateTable('persons')
          .set({ senior: true, updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where((eb) => eb.or([eb('senior', 'is', null), eb('senior', '=', false)]))
          .execute();
      } else {
        await trx
          .updateTable('persons')
          .set({ senior: false, updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where('senior', '=', true)
          .execute();
      }
    }

    return warning;
  }

  /**
   * Whether "wants a yard sign" says nothing new: this resident's last survey on this turf already said
   * it, and the campaign has since delivered or declined a sign for the household. The survey screen
   * starts from the last answers, so correcting a note sends the old tick again. A household that asks
   * for a replacement is recorded by unticking and saving first, or by staff.
   *
   * A result such as "not home" after a resident's survey empties that screen, so a tick after it is
   * new. A result for the whole door leaves the household survey filled in on the phone until it
   * reloads, so those are skipped.
   */
  private async repeatsClosedSignRequest(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      turf_id: string;
      household_id: string;
      person_id: string | null;
      campaign_id: string;
      op_id: string;
    },
  ): Promise<boolean> {
    const previous = await trx
      .selectFrom('turf_knocks')
      .select(['outcome', 'wants_yard_sign'])
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('household_id', '=', input.household_id)
      .where('person_id', input.person_id == null ? 'is' : '=', input.person_id)
      .$if(input.person_id == null, (qb) => qb.where('outcome', '=', 'conversation'))
      .where((eb) => eb.or([eb('client_knock_id', 'is', null), eb('client_knock_id', '!=', input.op_id)]))
      .orderBy('knocked_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (previous?.outcome !== 'conversation' || !previous.wants_yard_sign) return false;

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
    await sql`SAVEPOINT ${sql.raw(EMAIL_SAVEPOINT)}`.execute(trx);
    try {
      await trx
        .updateTable('persons')
        .set({ email: input.email, updatedby_id: input.actor, updated_at: new Date() })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', input.person_id)
        .execute();
      await sql`RELEASE SAVEPOINT ${sql.raw(EMAIL_SAVEPOINT)}`.execute(trx);
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
      await sql`ROLLBACK TO SAVEPOINT ${sql.raw(EMAIL_SAVEPOINT)}`.execute(trx);
      await sql`RELEASE SAVEPOINT ${sql.raw(EMAIL_SAVEPOINT)}`.execute(trx);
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
