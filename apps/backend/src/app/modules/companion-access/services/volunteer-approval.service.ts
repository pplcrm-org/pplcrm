import type { Transaction } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type {
  CompanionApprovalPayload,
  CompanionOrganizerDecisionType,
  CompanionOrganizerPayload,
  CompanionOrganizerPending,
  CompanionVolunteerRow,
  IAuthKeyPayload,
} from '../../../../../../../libs/common/src';
import { NotFoundError } from '../../../errors/app-errors';
import { joinLinkAccepts } from '../../../../../../../libs/common/src';
import { publicOrgName } from '../../../lib/public-tenant';
import { maskEmail, maskPhone, textableNumber } from '../../../lib/sms/phone';
import { bindRequestTenant } from '../../../lib/tenant-context';
import type { ResolvedJoinCode } from '../repositories/join-codes.repo';
import type { ResolvedOrganizerToken } from '../repositories/organizer-tokens.repo';
import type { CompanionVolunteer } from '../repositories/companion-volunteers.repo';
import { CompanionAccessService } from './companion-access-service.base';
import type { CompanionAccessDeps } from './companion-access-service.base';
import type { CompanionAccessLookups } from './companion-access-lookups.service';
import { joinUrl, qrMatrix } from './companion-access-lookups.service';

/** Approving, revoking and roaming volunteers, through the CRM, the approve-by-text link and the organizer page. */
export class VolunteerApprovalService extends CompanionAccessService {
  constructor(
    deps: CompanionAccessDeps,
    private readonly lookups: CompanionAccessLookups,
  ) {
    super(deps);
  }

  /** GET /api/companion/approve/:token — who is asking, so the admin knows what they're deciding. */
  public async getApprovalRequest(token: string): Promise<CompanionApprovalPayload> {
    const approval = await this.approvalTokensRepo.resolveByToken(token);
    if (!approval || approval.expires_at < new Date()) return { state: 'dead' };
    bindRequestTenant(approval.tenant_id);
    if (!(await this.relatedRepo.isActiveAdmin(approval.tenant_id, approval.admin_user_id))) return { state: 'dead' };

    const volunteer = await this.volunteersRepo.findById({
      tenant_id: approval.tenant_id,
      id: approval.volunteer_id,
    });
    if (!volunteer) return { state: 'dead' };

    const person = await this.lookups.personContacts(approval.tenant_id, volunteer.person_id);
    const base = {
      volunteerName: person?.first_name ?? 'A volunteer',
      volunteerContact: person?.email ? maskEmail(person.email) : person?.sms ? maskPhone(person.sms) : undefined,
      organizationName: await publicOrgName(approval.tenant_id),
      joiningLabel: await this.volunteerJoiningLabel(approval.tenant_id, volunteer),
    };

    // Decided already — by this admin, by another, or in the CRM. Say who and when
    // rather than showing a dead end to someone who did nothing wrong.
    if (approval.used_at || volunteer.status === 'approved' || volunteer.status === 'revoked') {
      return {
        ...base,
        state: 'decided',
        decision: volunteer.status === 'approved' ? 'approved' : 'revoked',
        decidedByName: await this.approverName(approval.tenant_id, volunteer.id),
        decidedAt: approval.used_at?.toISOString(),
      };
    }

    return { ...base, state: 'pending', requestedAt: volunteer.verified_at?.toISOString() };
  }

  /**
   * POST /api/companion/approve/:token — the tap.
   *
   * Delegates to the same `approveVolunteer` / `revokeVolunteer` the CRM calls, so
   * activity logging, session revocation and the join-code turf placement all live in
   * one place and cannot drift between the two surfaces.
   */
  public async actOnApprovalRequest(token: string, decision: 'approve' | 'decline'): Promise<CompanionApprovalPayload> {
    const approval = await this.approvalTokensRepo.resolveByToken(token);
    if (!approval || approval.expires_at < new Date() || approval.used_at) {
      return this.getApprovalRequest(token);
    }
    bindRequestTenant(approval.tenant_id);
    // The link acts as this admin, so it stops working when the account loses the right to approve.
    if (!(await this.relatedRepo.isActiveAdmin(approval.tenant_id, approval.admin_user_id))) return { state: 'dead' };

    const volunteer = await this.volunteersRepo.findById({
      tenant_id: approval.tenant_id,
      id: approval.volunteer_id,
    });
    if (!volunteer) return { state: 'dead' };
    // Someone got here first. Report what happened instead of overwriting it.
    if (volunteer.status === 'approved' || volunteer.status === 'revoked') return this.getApprovalRequest(token);

    // The tapping admin is the actor, which is the entire point of minting one token
    // per admin rather than one per volunteer.
    const auth = { tenant_id: approval.tenant_id, user_id: approval.admin_user_id } as IAuthKeyPayload;
    if (decision === 'approve') await this.approveVolunteer(auth, volunteer.id);
    else await this.revokeVolunteer(auth, volunteer.id);
    await this.approvalTokensRepo.markUsedForVolunteer({
      tenant_id: approval.tenant_id,
      volunteer_id: volunteer.id,
    });

    return this.getApprovalRequest(token);
  }

  /**
   * GET /api/companion/organizer/:token — the whole page, polled.
   *
   * The page an organizer actually holds at a launch: the QR big enough to show a room,
   * and the people who have scanned it standing in front of them waiting to be let in.
   * When they are standing right there, texting each approval back and forth is a worse
   * version of a list they could just look at.
   *
   * Everything it can see is scoped to the one join code the token names, so this is
   * strictly narrower than the admin's own Volunteer access page — it cannot show, or
   * decide on, anyone who did not scan this poster.
   */
  public async getOrganizerPage(token: string): Promise<CompanionOrganizerPayload> {
    const resolved = await this.resolveOrganizerToken(token);
    if (!resolved) return { state: 'dead' };
    const { organizer, code } = resolved;

    const [pending, approved] = await Promise.all([
      this.volunteersRepo.getForJoinCode({
        tenant_id: organizer.tenant_id,
        join_code_id: organizer.join_code_id,
        statuses: ['verified'],
      }),
      this.volunteersRepo.getForJoinCode({
        tenant_id: organizer.tenant_id,
        join_code_id: organizer.join_code_id,
        statuses: ['approved'],
      }),
    ]);

    const url = joinUrl(code.code);
    return {
      state: 'live',
      organizationName: await publicOrgName(organizer.tenant_id),
      joiningLabel: await this.lookups.joinCodeLabel(code),
      code: code.code,
      url,
      matrix: qrMatrix(url),
      expiresAt: organizer.expires_at.toISOString(),
      approvedCount: approved.length,
      full: !joinLinkAccepts(code),
      pending: pending.map((v): CompanionOrganizerPending => ({
        volunteer_id: v.id,
        name: `${v.first_name ?? ''} ${v.last_name ?? ''}`.trim() || 'A volunteer',
        contact: v.email ? maskEmail(v.email) : this.maskedMobile(v.mobile),
        requestedAt: v.verified_at?.toISOString(),
      })),
    };
  }

  /**
   * POST /api/companion/organizer/:token/decide — approve or decline one person, inline.
   *
   * Delegates to the same `approveVolunteer` / `revokeVolunteer` every other surface calls,
   * acting as the admin who minted the link, so turf placement, activity logging and
   * session revocation cannot drift between the CRM, the SMS link and this page.
   *
   * The membership check is the security boundary: a volunteer id that did not come in
   * through THIS code is refused, so guessing ids cannot widen the token's reach.
   */
  public async decideOnOrganizerPage(
    token: string,
    input: CompanionOrganizerDecisionType,
  ): Promise<CompanionOrganizerPayload> {
    const resolved = await this.resolveOrganizerToken(token);
    if (!resolved) return { state: 'dead' };
    const { organizer } = resolved;

    const volunteer = await this.volunteersRepo.findById({
      tenant_id: organizer.tenant_id,
      id: input.volunteer_id,
    });
    if (!volunteer || volunteer.join_code_id !== organizer.join_code_id) {
      throw new NotFoundError('That volunteer is not on this list.');
    }
    // Someone already decided — from the CRM, from an SMS link, or on another phone.
    // Re-rendering the list is the honest answer; it will simply no longer contain them.
    if (volunteer.status === 'approved' || volunteer.status === 'revoked') return this.getOrganizerPage(token);

    const auth = { tenant_id: organizer.tenant_id, user_id: organizer.admin_user_id } as IAuthKeyPayload;
    if (input.decision === 'approve') await this.approveVolunteer(auth, volunteer.id);
    else await this.revokeVolunteer(auth, volunteer.id);

    return this.getOrganizerPage(token);
  }

  public async getAllVolunteers(tenant_id: string): Promise<CompanionVolunteerRow[]> {
    return this.volunteersRepo.getAllWithPerson(tenant_id);
  }

  public async pendingCount(tenant_id: string): Promise<number> {
    return this.volunteersRepo.pendingCount(tenant_id);
  }

  public async approveVolunteer(auth: IAuthKeyPayload, id: string): Promise<void> {
    const volunteer = await this.volunteersRepo.findById({ tenant_id: auth.tenant_id, id });
    if (!volunteer) throw new NotFoundError('We couldn’t find that volunteer.');
    await this.volunteersRepo.transaction().execute(async (trx) => {
      await this.volunteersRepo.approve({ tenant_id: auth.tenant_id, id, admin_id: auth.user_id }, trx);
      // Nobody is waiting any more, so the request leaves every admin's bell.
      await this.notificationsRepo.deleteForVolunteer({ tenant_id: auth.tenant_id, volunteer_id: id }, trx);
      // A turf-scoped QR promises "scan this and you're walking Maple with us". That
      // promise is kept here rather than at scan time, so a volunteer who is never
      // approved (or is declined) never holds an assignment. An already-approved
      // volunteer never passes through here again; `attachJoinCode` keeps the same
      // promise for them when they open the link.
      const placedOn = await this.placeOnJoinCodeTurf(auth, volunteer, trx);
      await this.activityRepo.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'companion_volunteers',
          entity_id: id,
          metadata: {
            action: 'volunteer_approved',
            message: 'Approved companion app access',
            ...(placedOn ? { turf_id: placedOn, via: 'join code' } : {}),
          },
        },
        trx,
      );
    });
    // Outstanding approve-by-text links for this person are now stale whichever surface
    // decided. Left outside the transaction on purpose: failing to tidy up a spent
    // token must never roll back an approval that already happened.
    await this.approvalTokensRepo.markUsedForVolunteer({ tenant_id: auth.tenant_id, volunteer_id: id });
  }

  /**
   * Pin one volunteer to their assigned turfs, or trust one to roam, without moving the
   * workspace setting. `null` hands them back to whatever the workspace says.
   */
  public async setVolunteerRoam(auth: IAuthKeyPayload, id: string, canRoam: boolean | null): Promise<void> {
    const volunteer = await this.volunteersRepo.findById({ tenant_id: auth.tenant_id, id });
    if (!volunteer) throw new NotFoundError('We couldn’t find that volunteer.');
    await this.volunteersRepo.transaction().execute(async (trx) => {
      await this.volunteersRepo.setCanRoam(
        { tenant_id: auth.tenant_id, id, can_roam: canRoam, user_id: auth.user_id },
        trx,
      );
      await this.activityRepo.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'companion_volunteers',
          entity_id: id,
          metadata: {
            action: 'volunteer_roam_changed',
            can_roam: canRoam,
            message:
              canRoam == null
                ? 'Turf access follows the workspace setting'
                : canRoam
                  ? 'Allowed to pick their own turfs'
                  : 'Limited to assigned turfs',
          },
        },
        trx,
      );
    });
  }

  public async revokeVolunteer(auth: IAuthKeyPayload, id: string): Promise<void> {
    const volunteer = await this.volunteersRepo.findById({ tenant_id: auth.tenant_id, id });
    if (!volunteer) throw new NotFoundError('We couldn’t find that volunteer.');
    await this.volunteersRepo.transaction().execute(async (trx) => {
      await this.volunteersRepo.revoke({ tenant_id: auth.tenant_id, id, admin_id: auth.user_id }, trx);
      await this.notificationsRepo.deleteForVolunteer({ tenant_id: auth.tenant_id, volunteer_id: id }, trx);
      await this.sessionsRepo.revokeForVolunteer({ tenant_id: auth.tenant_id, volunteer_id: id }, trx);
      await this.activityRepo.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'companion_volunteers',
          entity_id: id,
          metadata: { action: 'volunteer_revoked', message: 'Revoked companion app access' },
        },
        trx,
      );
    });
    await this.approvalTokensRepo.markUsedForVolunteer({ tenant_id: auth.tenant_id, volunteer_id: id });
  }

  private async approverName(tenant_id: string, volunteerId: string): Promise<string | undefined> {
    const row = await this.volunteersRepo.findApproverName(tenant_id, volunteerId);
    if (!row?.first_name) return undefined;
    return `${row.first_name} ${row.last_name ?? ''}`.trim();
  }

  /** A phone we could never text is not a contact worth showing half of. */
  private maskedMobile(mobile: string | null): string | undefined {
    const normalized = textableNumber(mobile);
    return normalized ? maskPhone(normalized) : undefined;
  }

  /**
   * An organizer link plus the code it names, or null for every reason it might not work.
   *
   * Uniform on purpose: expired, revoked, a code that was rotated out from under it, a code
   * someone revoked, or an admin who may no longer approve all answer the same 'dead'. This is a URL anyone can hold, so
   * explaining which of those it was tells a stranger about the workspace.
   */
  private async resolveOrganizerToken(
    token: string,
  ): Promise<{ organizer: ResolvedOrganizerToken; code: ResolvedJoinCode } | null> {
    const organizer = await this.organizerTokensRepo.resolveByToken(token);
    if (!organizer || organizer.revoked_at || organizer.expires_at < new Date()) return null;
    bindRequestTenant(organizer.tenant_id);
    if (!(await this.relatedRepo.isActiveAdmin(organizer.tenant_id, organizer.admin_user_id))) return null;
    const code = await this.joinCodesRepo.findById({
      tenant_id: organizer.tenant_id,
      id: organizer.join_code_id,
    });
    if (!code || code.status !== 'active') return null;
    return { organizer, code };
  }

  /**
   * Put a newly-approved QR joiner on the turf their code named.
   *
   * Silently does nothing when the code had no turf, the turf is gone or retired, or
   * they are already on it — none of those are reasons to fail an approval. Returns the
   * turf id when a placement happened, so the activity entry can say so.
   */
  private async placeOnJoinCodeTurf(
    auth: IAuthKeyPayload,
    volunteer: CompanionVolunteer,
    trx: Transaction<Models>,
  ): Promise<string | null> {
    if (!volunteer.join_code_id) return null;
    const code = await this.joinCodesRepo.findById({ tenant_id: auth.tenant_id, id: volunteer.join_code_id }, trx);
    if (!code?.turf_id) return null;
    const placed = await this.lookups.ensureTurfAssignment(
      {
        tenant_id: auth.tenant_id,
        turf_id: code.turf_id,
        volunteer_person_id: volunteer.person_id,
        acting_user_id: auth.user_id,
      },
      trx,
    );
    return placed ? code.turf_id : null;
  }

  /** What a volunteer joined through, for the approval screen. */
  private async volunteerJoiningLabel(tenant_id: string, volunteer: CompanionVolunteer): Promise<string | undefined> {
    if (!volunteer.join_code_id) return undefined;
    const code = await this.joinCodesRepo.findById({ tenant_id, id: volunteer.join_code_id });
    return code ? this.lookups.joinCodeLabel(code) : undefined;
  }
}
