import { volunteerLinkLimitEmail, volunteerWaitingEmail } from '../../../lib/mail/messages/staff';
import { volunteerCodeEmail } from '../../../lib/mail/messages/supporter';
import { randomInt } from 'node:crypto';
import type { Transaction } from 'kysely';
import { joinClaimCovers } from '../join-claim';
import { assertJoinDestinationAllowed } from '../join-destination-limit';
import { hashVerificationCode, verificationCodeMatches } from '../verification-code-hash';
import { checkDurableRateLimit, checkSharedRateLimit } from '../../../lib/durable-rate-limiter';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type {
  CompanionAccessKind,
  CompanionAccessPayload,
  CompanionContact,
  CompanionLinkKind,
  CompanionVerifyChannel,
  CompanionVerifyConfirmResult,
  CompanionVerifyKind,
  CompanionVerifyStartResult,
} from '../../../../../../../libs/common/src';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
} from '../../../errors/app-errors';
import {
  JOIN_LINK_MAX_LIMIT,
  VOLUNTEER_APPROVAL_NOTICE,
  VOLUNTEER_LINK_FULL_NOTICE,
  joinLinkWarnAt,
  raisedJoinLinkLimit,
} from '../../../../../../../libs/common/src';
import { notificationEnabled } from '../../../lib/profile-preferences';
import { volunteerAppIsOn } from '../../../lib/plan-gate';
import { publicOrgName } from '../../../lib/public-tenant';
import { maskEmail, maskPhone, textableNumber } from '../../../lib/sms/phone';
import { smsSafeName } from '../../../lib/sms/sms-safe-name';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { generateToken, hashToken } from '../../../lib/token-hash';
import { isUnpaidDemo } from '../../../lib/unpaid-demo';
import { DEMO_SESSION_TTL_MS, DEMO_VERIFY_CODE } from '../demo-code';
import { env } from '../../../../env';
import type { CompanionVolunteer } from '../repositories/companion-volunteers.repo';
import type { ResolvedCompanionSession } from './companion-session.service';
import { CompanionAccessService } from './companion-access-service.base';
import type { CompanionAccessDeps } from './companion-access-service.base';
import type { CompanionAccessLookups } from './companion-access-lookups.service';
import { CODE_TTL_MS, DAY_MS, joinLinkFull } from './companion-access-lookups.service';
import type { PersonContacts } from './companion-access-lookups.service';

const CODE_MAX_ATTEMPTS = 5;
const TOO_MANY_ATTEMPTS = 'Too many attempts. Request a new code.';
const SESSION_TTL_DAYS = 30;
const VERIFY_START_LIMIT = 3; // sends per token per window
const VERIFY_START_WINDOW_MS = 15 * 60 * 1000;
const VERIFY_CONFIRM_LIMIT = 15; // confirms per token per window (attempt lockout is per code)
const VERIFY_CONFIRM_WINDOW_MS = 15 * 60 * 1000;

/** Ceiling on code sends per volunteer link per day — bounds the indefinite SMS drip the
 *  per-window limit alone allowed (finding M6). Far above any real "resend it" loop. */
const VERIFY_SENDS_PER_DAY = 20;

/**
 * How long an approve-by-text link lives.
 *
 * Short on purpose: it is a bearer credential sitting in an SMS history, and a volunteer
 * still waiting three days later is a conversation, not a tap. Approval never becomes
 * impossible — the Volunteer access page is always there.
 */
const APPROVAL_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

/** The link filled up after this person asked for their code. They proved who they are, so say why. */
const JOIN_LINK_FULL = 'This link is full. Ask your organizer for a new one.';

/**
 * The one answer when a resend on the join path asks for anything but the contact that was typed.
 * Never says whether the person has the other contact, because the caller is anonymous.
 */
const JOIN_RESEND_REFUSAL =
  'We can only resend the code to the contact you joined with. Scan the join code again to use a different one.';

/** A limit on texts is reached, so the code has to go by email. On the join path never says who has one. */
const NO_TEXTS_JOIN = 'We can’t send codes by text right now. Use your email address instead.';
const NO_TEXTS_USE_EMAIL = 'We can’t send codes by text right now. Get the code by email instead.';
const NO_TEXTS_NO_EMAIL =
  'We can’t send codes by text right now, and we have no email address for you. Ask your organizer to add your email address, then open this link again.';

/** Stands for "no campaign" in the Approvals page's `campaign` query parameter. */
const NO_CAMPAIGN_PARAM = 'none';

/** What a capability link resolves to, whichever app it belongs to. */
export interface ResolvedLink {
  tenant_id: string;
  /** Person the link was assigned to; null = staff never attached one. */
  volunteer_person_id: string | null;
  /** The staff account behind the link — actor for activity attribution. */
  organizer_id: string;
}

/** Verifying a volunteer's contact, minting and ending device sessions, and resolving what a link or session may see. */
export class AccessSessionService extends CompanionAccessService {
  constructor(
    deps: CompanionAccessDeps,
    private readonly lookups: CompanionAccessLookups,
  ) {
    super(deps);
  }

  /** GET /api/companion/access — tell the gate UI what to render. */
  public async getAccess(
    kind: CompanionAccessKind,
    token: string | null,
    sessionToken: string | null,
  ): Promise<CompanionAccessPayload> {
    // Two kinds are not capability links and resolve differently. Handled up front so
    // the link path below stays exactly what it was.
    if (kind === 'session') return this.accessForSession(sessionToken);
    if (!token) return { state: 'dead' };
    if (kind === 'join') return this.accessForJoin(token, sessionToken);

    const link = await this.resolveLink(kind, token);
    if (!link) return { state: 'dead' };

    const organizationName = await publicOrgName(link.tenant_id);
    const organizerName = await this.organizerFirstName(link.tenant_id, link.organizer_id);
    if (!link.volunteer_person_id) return { state: 'unassigned', organizerName, organizationName };

    const person = await this.lookups.personContacts(link.tenant_id, link.volunteer_person_id);
    if (!person) return { state: 'unassigned', organizerName, organizationName };

    const volunteer = await this.volunteersRepo.findByPerson({
      tenant_id: link.tenant_id,
      person_id: link.volunteer_person_id,
    });
    if (volunteer?.status === 'revoked') return { state: 'dead' };

    const base = {
      volunteerName: person.first_name ?? undefined,
      organizerName,
      organizationName,
    };

    const session = await this.findUsableSession(sessionToken, link.tenant_id, volunteer);
    if (session) {
      return volunteer?.status === 'approved' ? { state: 'ready', ...base } : { state: 'pending_approval', ...base };
    }

    return {
      state: 'need_verification',
      ...base,
      contacts: this.contactsOf(person),
      ...(await this.demoCode(link.tenant_id)),
    };
  }

  /**
   * POST /api/companion/verify/start — send a one-time code to a contact on file.
   *
   * A staff-sent link may use any contact on file. On the join path the caller is anonymous, so
   * the code goes only to the contact they typed (see `join-claim.ts`).
   */
  public async verifyStart(
    kind: CompanionVerifyKind,
    token: string,
    channel: CompanionVerifyChannel,
  ): Promise<CompanionVerifyStartResult> {
    // Durable (Postgres-backed), because each pass can cost a Twilio SMS: an in-memory counter
    // resets on deploy and multiplies by the replica count. Same reasoning as the per-day
    // ceiling further down.
    // The key is stored and can be logged, so it holds the hash of the link code, not the code.
    await checkDurableRateLimit(
      `companion-verify-start:${hashToken(token)}`,
      VERIFY_START_LIMIT,
      VERIFY_START_WINDOW_MS,
    );

    const link = await this.resolveVerifySubject(kind, token);
    if (!link || !link.volunteer_person_id) throw new NotFoundError('This link is not active.');

    // A suspended organization (under abuse review) must not be able to burn verification SMS/email
    // cost. Companion codes sit outside the newsletter send-guard chain, so this path needs its own
    // check — otherwise a suspended tenant keeps emitting outbound SMS/email here.
    const org = await this.relatedRepo.findTenantSendingState(link.tenant_id);
    if (org?.suspended_at) {
      throw new ForbiddenError('This organization is temporarily unavailable. Contact your organizer.');
    }

    const demo = isUnpaidDemo(org);

    const person = await this.lookups.personContacts(link.tenant_id, link.volunteer_person_id);
    if (!person) throw new NotFoundError('This link is not active.');
    let destination = channel === 'email' ? person.email : person.sms;
    if (kind === 'join') {
      // In the form `joinStart` normalized it to, so the masked reply cannot show a spelling that
      // only the CRM has. Checked before the per-person daily count, which is about who is on file.
      destination = channel === 'email' ? (destination?.trim().toLowerCase() ?? null) : destination;
      if (!joinClaimCovers(token, channel, destination ?? '')) throw new ForbiddenError(JOIN_RESEND_REFUSAL);
    }

    // NOT gated on sending_paused_at, deliberately: a hard-bounce pause halts newsletters
    // but must not strand volunteers already in the field — only a full suspension (abuse
    // review) closes this path. See the spec that pins this behaviour.
    //
    // The abuse the pause would otherwise have covered (finding M6) is cost, not content:
    // whoever holds a link could drip 3 SMS every 15 minutes indefinitely, ~288/day, on the
    // platform's Twilio account. A per-token daily ceiling bounds that without touching the
    // legitimate "I didn't get the code, resend" loop.
    await checkDurableRateLimit(
      `companionVerifyStart:day:${link.tenant_id}:${link.volunteer_person_id}`,
      VERIFY_SENDS_PER_DAY,
      DAY_MS,
      'Too many verification codes have been sent for this link today. Contact your organizer.',
    );

    if (!destination) throw new BadRequestError('That contact method is not on file for this link.');
    // "Resend" on the join path reaches a destination an anonymous caller typed. The staff-sent
    // links do not, and keep only the limits above.
    if (kind === 'join' && !demo) await assertJoinDestinationAllowed(destination);

    const code = demo ? DEMO_VERIFY_CODE : String(randomInt(0, 1_000_000)).padStart(6, '0');
    const orgName = await publicOrgName(link.tenant_id);

    await this.volunteersRepo.transaction().execute(async (trx) => {
      const volunteer = await this.volunteersRepo.ensureForPerson(
        { tenant_id: link.tenant_id, person_id: String(link.volunteer_person_id), created_by: link.organizer_id },
        trx,
      );
      if (volunteer.status === 'revoked') throw new NotFoundError('This link is not active.');
      await this.volunteersRepo.setVerifyCode(
        {
          tenant_id: link.tenant_id,
          id: volunteer.id,
          code_hash: hashVerificationCode(volunteer.id, code),
          expires_at: new Date(Date.now() + CODE_TTL_MS),
          channel,
        },
        trx,
      );
      if (demo) return;
      if (channel === 'email') {
        await this.mailService.enqueueMail(
          {
            to: destination,
            ...volunteerCodeEmail({ orgName, code }),
            tenant_id: link.tenant_id,
            fromOrganization: true,
          },
          trx,
        );
      } else {
        const text = await this.smsService.enqueueSms(
          {
            to: destination,
            body: `${orgName} code: ${code}. Expires in 10 minutes.`,
            tenant_id: link.tenant_id,
          },
          trx,
        );
        // Also undoes the new code, so a code that was sent earlier still works.
        if (text.status !== 'queued') {
          throw new TooManyRequestsError(
            kind === 'join' ? NO_TEXTS_JOIN : person.email ? NO_TEXTS_USE_EMAIL : NO_TEXTS_NO_EMAIL,
          );
        }
      }
    });

    return {
      masked: channel === 'email' ? maskEmail(destination) : maskPhone(destination),
      ...(demo ? { demo_code: DEMO_VERIFY_CODE } : {}),
    };
  }

  /** POST /api/companion/verify/confirm — check the code, mint a device session. */
  public async verifyConfirm(
    kind: CompanionVerifyKind,
    token: string,
    code: string,
    userAgent: string | null,
  ): Promise<CompanionVerifyConfirmResult> {
    await checkSharedRateLimit(
      `companion-verify-confirm:${hashToken(token)}`,
      VERIFY_CONFIRM_LIMIT,
      VERIFY_CONFIRM_WINDOW_MS,
    );

    const link = await this.resolveVerifySubject(kind, token);
    if (!link || !link.volunteer_person_id) throw new NotFoundError('This link is not active.');

    const volunteer = await this.volunteersRepo.findByPerson({
      tenant_id: link.tenant_id,
      person_id: link.volunteer_person_id,
    });
    if (!volunteer || volunteer.status === 'revoked') throw new NotFoundError('This link is not active.');
    if (!volunteer.verify_code_hash || !volunteer.verify_code_expires_at) {
      throw new BadRequestError('Request a new code first.');
    }
    if (volunteer.verify_code_expires_at < new Date()) {
      throw new BadRequestError('That code has expired. Request a new one.');
    }
    const codeHash = volunteer.verify_code_hash;
    const refuseTooMany = async (): Promise<never> => {
      await this.volunteersRepo.clearVerifyCode({ tenant_id: link.tenant_id, id: volunteer.id });
      throw new BadRequestError(TOO_MANY_ATTEMPTS);
    };
    if (volunteer.verify_attempts >= CODE_MAX_ATTEMPTS) await refuseTooMany();
    // Constant-time, and keyed+bound to this volunteer — see verification-code-hash.
    if (!verificationCodeMatches(volunteer.id, code, codeHash)) {
      // Counted in one statement: requests at the same moment all read a count under the limit above.
      const counted = await this.volunteersRepo.countWrongVerifyCode({
        tenant_id: link.tenant_id,
        id: volunteer.id,
        code_hash: codeHash,
        limit: CODE_MAX_ATTEMPTS,
      });
      if (!counted) await refuseTooMany();
      throw new BadRequestError('That code didn’t match. Check it and try again.');
    }

    const wasApproved = volunteer.status === 'approved';
    const sessionToken = generateToken();
    const demo = isUnpaidDemo(await this.relatedRepo.findTenantSendingState(link.tenant_id));
    const expiresAt = new Date(Date.now() + (demo ? DEMO_SESSION_TTL_MS : SESSION_TTL_DAYS * DAY_MS));

    await this.volunteersRepo.transaction().execute(async (trx) => {
      if (kind === 'join') await this.takeJoinLinkPlace(volunteer, trx);
      // Wrong attempts at the same moment may have reached the limit since the row was read. Then the
      // right code is too late, as it is for a sixth attempt; throwing undoes the place taken above.
      const used = await this.volunteersRepo.markVerified(
        { tenant_id: link.tenant_id, id: volunteer.id, code_hash: codeHash, attempt_limit: CODE_MAX_ATTEMPTS },
        trx,
      );
      if (!used) throw new BadRequestError(TOO_MANY_ATTEMPTS);
      // The claim was a one-shot handshake between the scan and this moment. Burning it
      // here means a QR screenshot cannot be replayed into someone else's signup.
      if (kind === 'join') {
        await this.volunteersRepo.clearJoinClaim({ tenant_id: link.tenant_id, id: volunteer.id }, trx);
      }
      await this.sessionsRepo.create(
        {
          tenant_id: link.tenant_id,
          volunteer_id: volunteer.id,
          token_hash: hashToken(sessionToken),
          expires_at: expiresAt,
          user_agent: userAgent,
        },
        trx,
      );
      if (!wasApproved) {
        await this.notifyAdminsOfPendingVolunteer(link, volunteer.id, trx);
      }
      await this.activityRepo.log(
        {
          tenant_id: link.tenant_id,
          user_id: link.organizer_id,
          activity: 'update',
          entity: 'companion_volunteers',
          entity_id: volunteer.id,
          metadata: {
            action: 'volunteer_verified',
            message: wasApproved
              ? 'Volunteer verified a new device via companion link'
              : 'Volunteer verified their contact and is waiting for approval',
            via: 'companion link',
          },
        },
        trx,
      );
    });

    return {
      status: wasApproved ? 'ready' : 'pending_approval',
      sessionToken,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * The guard every companion data endpoint calls: validates the device session, that it belongs
   * to the link's volunteer, and that the volunteer is approved. The checks are in
   * `services/companion-session.service.ts`.
   */
  public async requireSession(
    sessionToken: string | null | undefined,
    link: { tenant_id: string; volunteer_person_id: string | null },
  ): Promise<void> {
    return this.sessionService.requireSession(sessionToken, link);
  }

  /**
   * POST /api/companion/session/end — the volunteer ended their shift on this phone.
   *
   * Authenticated by the session it revokes and nothing else: the header IS the
   * credential, so there is no id to guess and no way to end somebody else's shift. The
   * capability link is deliberately not consulted — a volunteer signing out of a phone
   * they are handing back should not have to still hold a working link to do it.
   *
   * Removing the localStorage key (which is all the client used to do) leaves the token
   * valid on the server for its full 30 days, so anyone who copied it — or who restores
   * that browser profile — is back inside the turf with its names, addresses, recorded
   * support levels and do-not-contact flags. Revoking is what makes the button's own
   * title, "End shift on this device", true.
   *
   * Always resolves quietly, including for a token that is already dead or was never
   * real: this endpoint must not become a way to test whether a session token is live.
   */
  public async endSession(sessionToken: string | null | undefined): Promise<void> {
    if (!sessionToken) return;
    const session = await this.sessionsRepo.findByTokenHash(hashToken(sessionToken));
    if (!session) return;
    bindRequestTenant(session.tenant_id);
    await this.sessionsRepo.revokeById({ tenant_id: session.tenant_id, id: session.id });
  }

  /**
   * Identify the volunteer from their device session alone, with no capability link. The checks
   * are in `services/companion-session.service.ts`.
   */
  public async resolveSession(sessionToken: string | null | undefined): Promise<ResolvedCompanionSession> {
    return this.sessionService.resolveSession(sessionToken);
  }

  /** Resolve either kind of capability token to its tenant + volunteer. Null without the Campaign add-on. */
  public async resolveLink(kind: CompanionLinkKind, token: string): Promise<ResolvedLink | null> {
    if (kind === 'turf') {
      const assignment = await this.turfAssignmentsRepo.resolveByToken(token);
      if (!assignment) return null;
      if (assignment.expires_at && assignment.expires_at < new Date()) return null;
      bindRequestTenant(assignment.tenant_id);
      if (!(await volunteerAppIsOn(assignment.tenant_id))) return null;
      return {
        tenant_id: assignment.tenant_id,
        volunteer_person_id: assignment.volunteer_person_id,
        organizer_id: assignment.created_by,
      };
    }

    // kind === 'route' — the driving-route links retired with the routes themselves
    // (turfs-absorb-deliveries Phase 4). Every old /r/:token link resolves dead; the
    // replacement links were sent when the outings were re-assigned as turfs.
    return null;
  }

  /**
   * What the gate should render for a device session with no link in hand.
   *
   * This is where a QR joiner lives after they are through verification: their turf
   * assignment token is hashed and unrecoverable, so there is no `/t/:token` URL to send
   * them back to. The session is the credential.
   */
  private async accessForSession(sessionToken: string | null): Promise<CompanionAccessPayload> {
    const resolved = await this.lookups.sessionVolunteer(sessionToken);
    if (!resolved) return { state: 'dead' };
    const { tenant_id, volunteer } = resolved;
    bindRequestTenant(tenant_id);
    if (!(await volunteerAppIsOn(tenant_id))) return { state: 'dead' };
    const person = await this.lookups.personContacts(tenant_id, volunteer.person_id);
    const base = {
      volunteerName: person?.first_name ?? undefined,
      organizationName: await publicOrgName(tenant_id),
    };
    return volunteer.status === 'approved' ? { state: 'ready', ...base } : { state: 'pending_approval', ...base };
  }

  /**
   * What the gate should render for a scanned join code.
   *
   * A returning volunteer — someone who already has a session in this organization —
   * skips straight to their real state rather than being asked to introduce themselves
   * again. The tenant check matters: a session from a DIFFERENT organization must not
   * short-circuit this code's flow.
   *
   * The limits come after the session check: a volunteer waiting for approval on this page polls
   * here, and must not be shown a dead link because someone else took the last place.
   *
   * A full link still asks who is there. A volunteer who joined by QR has no personal link, so this
   * is how they sign in on a new phone. `full` lets the page tell everyone else to ask for a new one,
   * and `closed` does the same for the link of an archived campaign.
   */
  private async accessForJoin(code: string, sessionToken: string | null): Promise<CompanionAccessPayload> {
    const joinCode = await this.joinCodesRepo.resolveByCode(code);
    if (!joinCode || !this.lookups.joinCodeLive(joinCode)) return { state: 'dead' };
    bindRequestTenant(joinCode.tenant_id);

    const shared = {
      organizationName: await publicOrgName(joinCode.tenant_id),
      organizerName: await this.organizerFirstName(joinCode.tenant_id, joinCode.created_by),
      joiningLabel: await this.lookups.joinCodeLabel(joinCode),
    };

    const resolved = await this.lookups.sessionVolunteer(sessionToken);
    if (resolved && resolved.tenant_id === joinCode.tenant_id) {
      const person = await this.lookups.personContacts(resolved.tenant_id, resolved.volunteer.person_id);
      return {
        ...shared,
        volunteerName: person?.first_name ?? undefined,
        state: resolved.volunteer.status === 'approved' ? 'ready' : 'pending_approval',
      };
    }

    // After the session check: a phone that is signed in may still hold entries to upload.
    if (!(await volunteerAppIsOn(joinCode.tenant_id))) return { state: 'dead' };
    if (!this.lookups.joinCodeTakesRequests(joinCode)) return { state: 'dead' };
    const demo = await this.demoCode(joinCode.tenant_id);
    if (await this.lookups.campaignClosed(joinCode.tenant_id, joinCode.campaign_id)) {
      return { ...shared, ...demo, state: 'need_identity', closed: true };
    }
    return { ...shared, ...demo, state: 'need_identity', ...(joinLinkFull(joinCode) ? { full: true } : {}) };
  }

  /** The code to show before one is asked for, so that the page of a demo does not promise a message. */
  private async demoCode(tenantId: string): Promise<{ demo_code?: string }> {
    const demo = isUnpaidDemo(await this.relatedRepo.findTenantSendingState(tenantId));
    return demo ? { demo_code: DEMO_VERIFY_CODE } : {};
  }

  private contactsOf(person: PersonContacts): CompanionContact[] {
    const contacts: CompanionContact[] = [];
    if (person.email) contacts.push({ channel: 'email', masked: maskEmail(person.email) });
    if (person.sms) contacts.push({ channel: 'sms', masked: maskPhone(person.sms) });
    return contacts;
  }

  private async findUsableSession(
    sessionToken: string | null,
    tenant_id: string,
    volunteer: CompanionVolunteer | null,
  ): Promise<boolean> {
    if (!sessionToken || !volunteer) return false;
    const session = await this.sessionsRepo.findByTokenHash(hashToken(sessionToken));
    if (!session || session.tenant_id !== tenant_id) return false;
    if (session.volunteer_id !== volunteer.id) return false;
    if (session.revoked_at || session.expires_at < new Date()) return false;
    return true;
  }

  /**
   * Tell the admins someone is waiting — and, for the one who invited them, offer the
   * one-tap version.
   *
   * Fires from `verifyConfirm`, which means it covers BOTH front doors: today's
   * assignment-link path and the QR join path. Extending it once was the whole reason
   * approve-by-text did not need a second code path.
   *
   * An approval token is minted per admin so the eventual `approved_by` records who
   * actually tapped. Only the inviter is texted, and only if they opted in — the rest
   * get the email and bell they always got.
   */
  private async notifyAdminsOfPendingVolunteer(
    link: ResolvedLink,
    volunteerId: string,
    trx: Transaction<Models>,
  ): Promise<void> {
    const person = await this.lookups.personContacts(link.tenant_id, String(link.volunteer_person_id), trx);
    const volunteerName = person?.first_name ?? 'A volunteer';
    const admins = await this.activeAdmins(link.tenant_id, trx);
    const approvePath = '/volunteer-access';
    const approveUrl = `${env.appUrl}${approvePath}`;
    const orgName = await publicOrgName(link.tenant_id, trx);
    const expiresAt = new Date(Date.now() + APPROVAL_TOKEN_TTL_MS);

    for (const admin of admins) {
      const approvalToken = generateToken();
      await this.approvalTokensRepo.create(
        {
          tenant_id: link.tenant_id,
          volunteer_id: volunteerId,
          admin_user_id: String(admin.id),
          token: approvalToken,
          expires_at: expiresAt,
        },
        trx,
      );
      if (String(admin.id) === link.organizer_id) {
        await this.textInviterForApproval(
          { tenant_id: link.tenant_id, admin_id: String(admin.id), volunteerName, orgName, token: approvalToken },
          trx,
        );
      }
      await this.mailService.enqueueMail(
        {
          to: admin.email,
          ...volunteerWaitingEmail({ volunteerName, url: approveUrl }),
          tenant_id: link.tenant_id,
        },
        trx,
      );
      // In-app bell notification — links straight to the Volunteer access page.
      await this.notificationsRepo.pushNotification(
        {
          tenant_id: link.tenant_id,
          user_id: String(admin.id),
          title: 'Volunteer waiting for approval',
          message: `${volunteerName} verified their contact and is waiting for approval to use their volunteer link.`,
          type: VOLUNTEER_APPROVAL_NOTICE,
          link: approvePath,
        },
        trx,
      );
    }
  }

  private async organizerFirstName(tenant_id: string, user_id: string): Promise<string | undefined> {
    const row = await this.relatedRepo.findUserFirstName(tenant_id, user_id);
    return row?.first_name ?? undefined;
  }

  /**
   * Count someone who is verifying for the first time through a join link, or refuse them when it is
   * full. Someone who verified before takes no place.
   *
   * Both rows are locked before `verified_at` is read again, so confirming the same code twice at once
   * counts one person.
   */
  private async takeJoinLinkPlace(volunteer: CompanionVolunteer, trx: Transaction<Models>): Promise<void> {
    const { tenant_id, join_code_id } = volunteer;
    if (volunteer.verified_at || !join_code_id) return;
    await this.joinCodesRepo.lock({ tenant_id, id: join_code_id }, trx);
    const current = await this.volunteersRepo.findByIdForUpdate({ tenant_id, id: volunteer.id }, trx);
    // They used another link in the meantime, which replaced the claim this request came with.
    if (current?.join_code_id !== join_code_id) throw new NotFoundError('This link is not active.');
    if (current.verified_at) return;

    const place = await this.joinCodesRepo.takePlace({ tenant_id, id: join_code_id }, trx);
    if (!place) throw new ConflictError(JOIN_LINK_FULL);
    await this.notifyAdminsOfLinkLimit({ tenant_id, join_code_id, ...place }, trx);
  }

  /**
   * Tell the admins when a link reaches 80% of its limit, and again when it is full.
   *
   * `verified_count` is the number this transaction wrote, and each number is written once, so each
   * message is sent once for each limit. Sent like the "waiting for approval" notice: email and bell.
   */
  private async notifyAdminsOfLinkLimit(
    input: { tenant_id: string; join_code_id: string; verified_count: number; max_uses: number },
    trx: Transaction<Models>,
  ): Promise<void> {
    const { tenant_id, verified_count, max_uses } = input;
    const full = verified_count === max_uses;
    if (!full && verified_count !== joinLinkWarnAt(max_uses)) return;
    const code = await this.joinCodesRepo.findById({ tenant_id, id: input.join_code_id }, trx);
    if (!code) return;

    const destination = await this.lookups.joinCodeLabel(code, trx);
    const name = code.label ?? code.code;
    const linkName = destination && destination !== name ? `"${name}" (${destination})` : `"${name}"`;
    const title = full ? 'A volunteer link is full' : 'A volunteer link is nearly full';
    const state = full
      ? `The volunteer link ${linkName} is full: ${verified_count} of ${max_uses} volunteers have joined. New people can't join with it.`
      : `${verified_count} of ${max_uses} volunteers have joined with the volunteer link ${linkName}. It stops accepting new people at ${max_uses}.`;
    const next = code.event_id
      ? 'For more people, turn the link off on the event page and create a new one.'
      : max_uses < JOIN_LINK_MAX_LIMIT
        ? `You can allow ${raisedJoinLinkLimit(max_uses) - max_uses} more on the same link.`
        : `${JOIN_LINK_MAX_LIMIT} is the maximum for one link. Create another link for more people.`;
    const message = `${state} ${next}`;
    // Where the link's count and button are: a turf's links are on the turf, the rest on Approvals.
    const path = code.event_id
      ? `/events/${code.event_id}`
      : code.turf_id
        ? `/canvassing/${code.turf_id}?join=1`
        : `/volunteer-access?campaign=${code.campaign_id ?? NO_CAMPAIGN_PARAM}`;
    const url = `${env.appUrl}${path}`;

    for (const admin of await this.activeAdmins(tenant_id, trx)) {
      await this.mailService.enqueueMail(
        {
          to: admin.email,
          ...volunteerLinkLimitEmail({ title, message, url }),
          tenant_id,
        },
        trx,
      );
      await this.notificationsRepo.pushNotification(
        {
          tenant_id,
          user_id: String(admin.id),
          title,
          message,
          // Nearly full is news; full turns people away until an admin acts.
          type: full ? VOLUNTEER_LINK_FULL_NOTICE : 'info',
          link: path,
        },
        trx,
      );
    }
  }

  private activeAdmins(tenant_id: string, trx: Transaction<Models>) {
    return this.relatedRepo.findActiveAdmins(tenant_id, trx);
  }

  /**
   * On the join path the credential is the one-shot claim minted by `joinStart`, not
   * the join code itself — the code names an organization, the claim names a person.
   * Everything downstream (rate limits, code TTL, session minting) is identical.
   */
  private async resolveVerifySubject(kind: CompanionVerifyKind, token: string): Promise<ResolvedLink | null> {
    if (kind !== 'join') return this.resolveLink(kind, token);

    const volunteer = await this.volunteersRepo.findByJoinClaim(hashToken(token));
    if (!volunteer || volunteer.status === 'revoked') return null;
    bindRequestTenant(volunteer.tenant_id);
    const code = volunteer.join_code_id
      ? await this.joinCodesRepo.findById({ tenant_id: volunteer.tenant_id, id: volunteer.join_code_id })
      : null;
    if (!code) return null;
    return {
      tenant_id: volunteer.tenant_id,
      volunteer_person_id: volunteer.person_id,
      organizer_id: code.created_by,
    };
  }

  /**
   * The one-tap approval SMS, sent to the admin who invited this volunteer unless they
   * turned `companion_approval_sms` off. Opt-out like every other preference: a volunteer
   * blocked at a door is the costlier failure, so this defaults on.
   *
   * No mobile on file, or opted out, is not an error: the email and bell notification
   * went out regardless, so there is nothing to recover from. The same holds when a limit on
   * texts is reached.
   */
  private async textInviterForApproval(
    input: { tenant_id: string; admin_id: string; volunteerName: string; orgName: string; token: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    const profile = await this.relatedRepo.findProfileMobileAndPreferences(input.tenant_id, input.admin_id, trx);
    if (!profile) return;
    if (!notificationEnabled(profile.preferences, 'companion_approval_sms')) return;
    const to = textableNumber(profile.mobile);
    if (!to) return;

    await this.smsService.enqueueSms(
      {
        to,
        body: `${input.orgName}: ${smsSafeName(input.volunteerName)} wants to help. Approve: ${env.companionUrl}/a/${input.token}`,
        tenant_id: input.tenant_id,
      },
      trx,
    );
  }
}
