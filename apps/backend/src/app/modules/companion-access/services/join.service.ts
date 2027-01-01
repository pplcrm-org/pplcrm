import { volunteerCodeEmail } from '../../../lib/mail/messages/supporter';
import { randomInt } from 'node:crypto';
import type { Transaction } from 'kysely';
import { mintJoinClaim } from '../join-claim';
import { assertJoinDestinationAllowed } from '../join-destination-limit';
import { hashVerificationCode } from '../verification-code-hash';
import { checkDurableRateLimit, checkSharedRateLimit } from '../../../lib/durable-rate-limiter';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type {
  CompanionJoinAttachResult,
  CompanionJoinStartResult,
  CompanionJoinStartType,
  CompanionVerifyChannel,
} from '../../../../../../../libs/common/src';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
  UnauthorizedError,
} from '../../../errors/app-errors';
import { emitDomainEvent } from '../../../lib/domain-events';
import { insertPersonWithPublicId } from '../../../lib/person-public-id';
import { volunteerAppIsOn } from '../../../lib/plan-gate';
import { publicOrgName } from '../../../lib/public-tenant';
import { maskEmail, maskPhone, normalizeE164, textableNumber } from '../../../lib/sms/phone';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { hashToken } from '../../../lib/token-hash';
import { inSavepoint } from '../../../lib/savepoint';
import { logger } from '../../../logger';
import type { CompanionVolunteer } from '../repositories/companion-volunteers.repo';
import type { ResolvedJoinCode } from '../repositories/join-codes.repo';
import { CompanionAccessService } from './companion-access-service.base';
import type { CompanionAccessDeps } from './companion-access-service.base';
import type { CompanionAccessLookups } from './companion-access-lookups.service';
import { CODE_TTL_MS, DAY_MS, joinLinkFull } from './companion-access-lookups.service';

/** How long a scanned QR stays redeemable before the volunteer has to scan again. */
const JOIN_CLAIM_TTL_MS = 30 * 60 * 1000;

/**
 * Per-IP burst limit on the join form. Everyone at a launch on one venue's wifi shares an address,
 * so this has to fit a room of people. What one poster can cost is bounded by the per-contact
 * limit (`join-destination-limit.ts`) and the per-code ceiling below, not by this number.
 */
const JOIN_START_LIMIT = 30;
const JOIN_START_WINDOW_MS = 15 * 60 * 1000;
/** Per-code daily ceiling. Bounds what one leaked poster can cost in SMS and person rows in a day. */
const JOIN_START_PER_CODE_PER_DAY = 400;
/**
 * One message for every reason a scan can fail: unknown code, revoked, expired, used up,
 * suspended org, previously-revoked volunteer. Distinguishing them would turn this
 * endpoint into an oracle for which codes exist and who is already in the database.
 */
const JOIN_REFUSAL = 'That code is not accepting new volunteers. Ask your organizer for a new link.';

/** The link's campaign is archived. The page says so too, before anything is typed. */
const JOIN_CLOSED = 'This campaign is closed and takes no new volunteers. Ask your organizer for a new link.';

/** A limit on texts is reached. The same for everyone, so it tells nothing about who is on file. */
const JOIN_NO_TEXTS =
  'We can’t send codes by text right now. Enter your email address instead, and we’ll send the code there.';

/** An unpaid demo workspace sends no texts. Codes by email still go out. */
const JOIN_DEMO_NO_TEXTS =
  'This organization’s workspace is in demo mode, so we can’t send codes by text. Enter your email address instead, and we’ll send the code there.';

const PERSON_CREATED_SAVEPOINT = 'join_person_created';

/** The QR join path: scan, sign-up, and attaching an approved volunteer to the join code's turf. */
export class JoinService extends CompanionAccessService {
  constructor(
    deps: CompanionAccessDeps,
    private readonly lookups: CompanionAccessLookups,
  ) {
    super(deps);
  }

  /**
   * POST /api/companion/join/start — someone scanned a QR and told us who they are.
   *
   * This is the only path that writes into `persons` without an authenticated caller,
   * so the guards matter more than the happy path:
   *
   * - Per-IP burst limit and a durable per-code daily ceiling bound what one leaked
   *   poster can cost in SMS and rolodex rows.
   * - A durable per-destination limit, shared by every workspace and code, bounds how many
   *   codes one phone number or email address can be sent.
   * - Each link accepts a fixed number of sign-up requests in total, three for each allowed
   *   volunteer, enforced by the UPDATE's own WHERE clause.
   * - A full link refuses everyone except people who already verified, who take no place and may
   *   need it to sign in on a new phone. So on a full link only, the answer shows whether a contact
   *   belongs to a volunteer who already verified. Each such try sends that person a code and counts
   *   toward the limits here.
   * - The link of an archived campaign refuses everyone except approved volunteers, in the same way.
   * - A suspended organization cannot burn outbound cost here, mirroring `verifyStart`.
   * - Every other refusal is the same message (`JOIN_REFUSAL`), so this cannot be used to
   *   probe which codes exist. `JOIN_CLOSED` tells nothing that the page of the link does not show.
   *
   * The response shape is identical whether or not the person already existed. The
   * amount of WORK differs slightly (an INSERT in one case), which is a timing signal
   * an attacker holding a valid join code could in principle measure; that is a
   * deliberate accepted residual — closing it fully would mean writing a throwaway row
   * on every request. What it can never leak is a name, a contact, or a yes/no answer.
   *
   * Approval is untouched by any of this: a scanner is still a stranger until an admin
   * says otherwise.
   */
  public async joinStart(input: CompanionJoinStartType, ip: string): Promise<CompanionJoinStartResult> {
    await checkSharedRateLimit(`companion-join-start:${ip}`, JOIN_START_LIMIT, JOIN_START_WINDOW_MS);

    const joinCode = await this.joinCodesRepo.resolveByCode(input.code);
    if (!joinCode || !this.lookups.joinCodeTakesRequests(joinCode)) throw new NotFoundError(JOIN_REFUSAL);
    bindRequestTenant(joinCode.tenant_id);
    if (!(await volunteerAppIsOn(joinCode.tenant_id))) throw new NotFoundError(JOIN_REFUSAL);

    await checkDurableRateLimit(
      `companionJoin:day:${joinCode.tenant_id}:${joinCode.id}`,
      JOIN_START_PER_CODE_PER_DAY,
      DAY_MS,
      JOIN_REFUSAL,
    );

    const org = await this.relatedRepo.findTenantSuspension(joinCode.tenant_id);
    if (org?.suspended_at) throw new NotFoundError(JOIN_REFUSAL);

    const email = input.email ? input.email.trim().toLowerCase() : null;
    // Any country's number finds or fills the person's record; only a Canadian or US one is texted.
    const sms = input.mobile ? normalizeE164(input.mobile) : null;
    const destination = email ?? textableNumber(input.mobile);
    if (!destination) {
      throw new BadRequestError(
        'Enter an email address, or a mobile number in Canada or the US with its area code. We can’t text numbers in other countries.',
      );
    }
    const channel: CompanionVerifyChannel = email ? 'email' : 'sms';
    // Before anything is looked up or written, so a refusal cannot depend on who is on file and
    // does not use up one of the code's requests.
    await assertJoinDestinationAllowed(destination);
    const closed = await this.lookups.campaignClosed(joinCode.tenant_id, joinCode.campaign_id);
    if (closed || joinLinkFull(joinCode)) {
      const volunteer = await this.returningVolunteer(joinCode.tenant_id, input, { email, sms });
      if (closed && volunteer?.status !== 'approved') throw new NotFoundError(JOIN_CLOSED);
      if (!volunteer) throw new NotFoundError(JOIN_REFUSAL);
    }

    const verifyCode = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const claim = mintJoinClaim(channel, destination);
    const orgName = await publicOrgName(joinCode.tenant_id);

    await this.volunteersRepo.transaction().execute(async (trx) => {
      // Counted first: if the code ran out of requests or was revoked between the check above
      // and now, nothing else in this transaction should have happened.
      const counted = await this.joinCodesRepo.countRequest({ tenant_id: joinCode.tenant_id, id: joinCode.id }, trx);
      if (!counted) throw new NotFoundError(JOIN_REFUSAL);

      const personId = await this.findOrCreateJoiner({ joinCode, input, email, sms }, trx);
      const volunteer = await this.volunteersRepo.ensureForPerson(
        { tenant_id: joinCode.tenant_id, person_id: personId, created_by: joinCode.created_by },
        trx,
      );
      // A previously-revoked volunteer does not get back in by scanning a poster.
      if (volunteer.status === 'revoked') throw new NotFoundError(JOIN_REFUSAL);

      await this.volunteersRepo.setVerifyCode(
        {
          tenant_id: joinCode.tenant_id,
          id: volunteer.id,
          code_hash: hashVerificationCode(volunteer.id, verifyCode),
          expires_at: new Date(Date.now() + CODE_TTL_MS),
          channel,
        },
        trx,
      );
      await this.volunteersRepo.setJoinClaim(
        {
          tenant_id: joinCode.tenant_id,
          id: volunteer.id,
          claim_hash: hashToken(claim),
          expires_at: new Date(Date.now() + JOIN_CLAIM_TTL_MS),
          // The link of an archived campaign gives no access, so it must not replace the one they have.
          // Neither does an event's check-in link: it would end a canvasser's reach into their campaign.
          join_code_id:
            (closed || joinCode.event_id !== null) && volunteer.join_code_id ? volunteer.join_code_id : joinCode.id,
          user_id: joinCode.created_by,
        },
        trx,
      );

      if (channel === 'email') {
        await this.mailService.enqueueMail(
          {
            to: destination,
            ...volunteerCodeEmail({ orgName, code: verifyCode }),
            tenant_id: joinCode.tenant_id,
            fromOrganization: true,
          },
          trx,
        );
      } else {
        const text = await this.smsService.enqueueSms(
          {
            to: destination,
            body: `${orgName} code: ${verifyCode}. Expires in 10 minutes.`,
            tenant_id: joinCode.tenant_id,
          },
          trx,
        );
        // Each refusal undoes the sign-up too: this person joins with their email address instead.
        if (text.status === 'limit') throw new TooManyRequestsError(JOIN_NO_TEXTS);
        if (text.status === 'withheld') {
          // A suspended workspace was refused above; it gets here only when suspended since then.
          if (text.reason === 'suspended') throw new NotFoundError(JOIN_REFUSAL);
          throw new BadRequestError(JOIN_DEMO_NO_TEXTS);
        }
      }
    });

    return { masked: channel === 'email' ? maskEmail(destination) : maskPhone(destination), channel, claim };
  }

  /**
   * An ALREADY-APPROVED volunteer opened a join link: put them on the turf it names
   * and tell the app which turf to open.
   *
   * Approval-time placement (`placeOnJoinCodeTurf`) can never fire for someone the
   * workspace already trusts — they don't pass through approval again — so without
   * this, an approved volunteer opening a turf-scoped QR landed on the turf picker
   * with no assignment, which reads as the link being broken. The code itself is the
   * organizer's authorization ("everyone who scans this walks this turf"), so the
   * roam policy is deliberately not consulted, exactly as it isn't at approval time.
   *
   * Session-first: the code alone grants nothing. 401/403 reach the client so the
   * gate can re-verify, same as the data endpoints. Nothing is counted: no code is sent
   * and this volunteer takes no place, so a full link still works here.
   */
  public async attachJoinCode(codeValue: string, sessionToken: string | null): Promise<CompanionJoinAttachResult> {
    const joinCode = await this.joinCodesRepo.resolveByCode(codeValue);
    if (!joinCode || !this.lookups.joinCodeLive(joinCode)) throw new NotFoundError(JOIN_REFUSAL);
    bindRequestTenant(joinCode.tenant_id);
    if (!(await volunteerAppIsOn(joinCode.tenant_id))) throw new NotFoundError(JOIN_REFUSAL);

    const resolved = await this.lookups.sessionVolunteer(sessionToken);
    if (!resolved || resolved.tenant_id !== joinCode.tenant_id) {
      throw new UnauthorizedError('Verify this device first.');
    }
    if (resolved.volunteer.status !== 'approved') {
      throw new ForbiddenError('Waiting for your organizer to approve you.');
    }

    const volunteer = resolved.volunteer;
    // An event's check-in link places nobody and changes nobody's campaign. The app opens its page.
    if (joinCode.event_id) return { turf_id: null, checkin: true };
    await this.followActiveCampaign(joinCode, volunteer);

    const turfId = joinCode.turf_id;
    if (!turfId) return { turf_id: null };

    const placed = await this.volunteersRepo.transaction().execute(async (trx) =>
      this.lookups.ensureTurfAssignment(
        {
          tenant_id: joinCode.tenant_id,
          turf_id: turfId,
          volunteer_person_id: volunteer.person_id,
          // A volunteer has no CRM account; the responsible actor is the admin whose
          // code invited them — the same honest-attribution rule every other
          // companion write follows (§22.7).
          acting_user_id: joinCode.created_by,
        },
        trx,
      ),
    );
    // Turf gone or retired: the picker is the honest next step, not an error.
    if (!placed) return { turf_id: null };

    if (placed.created) {
      const person = await this.lookups.personContacts(joinCode.tenant_id, volunteer.person_id);
      await this.activityRepo.log({
        tenant_id: joinCode.tenant_id,
        user_id: joinCode.created_by,
        activity: 'assign',
        entity: 'turf',
        entity_id: turfId,
        metadata: {
          action: 'turf_joined_by_code',
          volunteer_person_id: volunteer.person_id,
          message: `${person?.first_name ?? 'A volunteer'} joined this turf from its join link`,
          via: 'Canvass Companion',
        },
      });
    }
    return { turf_id: turfId };
  }

  /**
   * Somebody who joined through the link of a campaign that is now archived, or whose turfs are all in
   * archived campaigns, can browse none until an organizer gives them an active campaign. Its link does
   * that, so it becomes theirs, as it does when they sign in with it on a new phone. A volunteer whose own
   * link is for an active campaign keeps that one.
   */
  private async followActiveCampaign(joinCode: ResolvedJoinCode, volunteer: CompanionVolunteer): Promise<void> {
    const { tenant_id, campaign_id } = joinCode;
    if (!campaign_id || volunteer.join_code_id === joinCode.id) return;
    const own = volunteer.join_code_id
      ? await this.joinCodesRepo.findById({ tenant_id, id: volunteer.join_code_id })
      : null;
    if (own?.campaign_id) {
      if (!(await this.lookups.campaignClosed(tenant_id, own.campaign_id))) return;
    } else if (
      !(await this.turfAssignmentsRepo.placedInArchivedCampaign({
        tenant_id,
        volunteer_person_id: volunteer.person_id,
      }))
    ) {
      return;
    }
    if (await this.lookups.campaignClosed(tenant_id, campaign_id)) return;
    await this.volunteersRepo.setJoinCode({
      tenant_id,
      id: volunteer.id,
      join_code_id: joinCode.id,
      user_id: joinCode.created_by,
    });
  }

  /**
   * Match the scanner to someone already in the rolodex, or create them.
   *
   * Matching first is the whole point: an organizer's existing volunteer who scans the
   * Saturday poster must not become a second copy of themselves. Email matches on the
   * normalized address; mobile matches the raw value OR its E.164 form, because stored
   * numbers were typed by humans and were never normalized on the way in.
   *
   * A created person goes into the tenant's placeholder household (`persons.household_id`
   * is NOT NULL and this is the established answer for someone with no address) and is
   * marked `volunteer_status = 'prospective'` — they show up in the rolodex immediately,
   * and Duplicates can reconcile them later against a record we failed to match. Only a created
   * person is announced to the automations and Zapier, in this same transaction.
   */
  private async findOrCreateJoiner(
    input: {
      joinCode: ResolvedJoinCode;
      input: CompanionJoinStartType;
      email: string | null;
      sms: string | null;
    },
    trx: Transaction<Models>,
  ): Promise<string> {
    const { joinCode, email, sms } = input;
    const existingId = await this.findJoiner(joinCode.tenant_id, input.input, { email, sms }, trx);
    if (existingId) return existingId;

    const tenant = await this.relatedRepo.findPlaceholderHousehold(joinCode.tenant_id, trx);
    if (tenant?.placeholder_household_id == null) throw new NotFoundError(JOIN_REFUSAL);

    // The volunteer has no CRM account, so the code's creator is the responsible actor
    // — the same honest-attribution rule synced knocks follow (§22.7).
    const personId = await insertPersonWithPublicId(
      input.input.first_name,
      input.input.last_name ?? null,
      async (publicId, slug) => {
        const created = await this.relatedRepo.insertPerson(
          {
            tenant_id: joinCode.tenant_id,
            campaign_id: joinCode.campaign_id,
            household_id: String(tenant.placeholder_household_id),
            first_name: input.input.first_name,
            last_name: input.input.last_name ?? null,
            email,
            mobile: sms,
            volunteer_status: 'prospective',
            public_id: publicId,
            slug,
            createdby_id: joinCode.created_by,
            updatedby_id: joinCode.created_by,
          },
          trx,
        );
        return String(created.id);
      },
    );
    await this.announcePersonCreated(trx, joinCode.tenant_id, personId);
    return personId;
  }

  /** A fault in an automation or in Zapier must not refuse the volunteer's sign-up. */
  private async announcePersonCreated(trx: Transaction<Models>, tenantId: string, personId: string): Promise<void> {
    try {
      await inSavepoint(trx, PERSON_CREATED_SAVEPOINT, () =>
        emitDomainEvent({ type: 'person.created', tenantId, personId, origin: 'volunteer_link' }, trx),
      );
    } catch (err: unknown) {
      logger.error({ err, tenantId, personId }, 'Failed to announce a person who joined through a volunteer link');
    }
  }

  /** The person already on file with the contact somebody typed on the join form. */
  private async findJoiner(
    tenant_id: string,
    input: CompanionJoinStartType,
    contact: { email: string | null; sms: string | null },
    trx?: Transaction<Models>,
  ): Promise<string | null> {
    const { email, sms } = contact;
    const raw = input.mobile?.trim() ?? null;
    const existing = await this.relatedRepo.findPersonIdByContact(tenant_id, { email, sms, raw }, trx);
    return existing?.id == null ? null : String(existing.id);
  }

  /** The volunteer this contact belongs to, if they verified before and still have access. */
  private async returningVolunteer(
    tenant_id: string,
    input: CompanionJoinStartType,
    contact: { email: string | null; sms: string | null },
  ): Promise<CompanionVolunteer | null> {
    const person_id = await this.findJoiner(tenant_id, input, contact);
    if (!person_id) return null;
    const volunteer = await this.volunteersRepo.findByPerson({ tenant_id, person_id });
    return volunteer?.verified_at != null && volunteer.status !== 'revoked' ? volunteer : null;
  }
}
