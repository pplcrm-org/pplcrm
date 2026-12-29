import { ForbiddenError, UnauthorizedError } from '../../../errors/app-errors';
import { assertWithinRateLimit, isRateLimited } from '../../../lib/rate-limiter';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { hashToken } from '../../../lib/token-hash';
import { CompanionSessionsRepo } from '../repositories/companion-sessions.repo';
import { CompanionVolunteersRepo } from '../repositories/companion-volunteers.repo';
import { JoinCodesRepo } from '../repositories/join-codes.repo';

/** Who a device session belongs to, resolved without any capability link. */
export interface ResolvedCompanionSession {
  tenant_id: string;
  volunteer_id: string;
  person_id: string;
  /** Per-volunteer roam override; null = inherit the workspace setting. */
  can_roam: boolean | null;
  /**
   * The campaign of the join code they came in through, when it named one — provenance,
   * not authorization. It is what a roaming volunteer with no assignment yet is scoped
   * to, so a poster for one campaign doesn't open the whole workspace.
   */
  join_campaign_id: string | null;
  /**
   * They signed up through an event's check-in link. Until staff put them on a turf, they can open
   * that event's guest list and no turf.
   */
  joined_for_event: boolean;
  /**
   * The link they signed up through no longer exists. An event's check-in link is deleted with its
   * event, so what it allowed can no longer be read. Until staff put them on a turf they can open no
   * turf: a missing link must never count as "came in without a link".
   */
  join_link_gone: boolean;
}

/**
 * The repositories the service works through. `CompanionAccessController` passes the instances it
 * already holds, so the controller and the service share one of each; a caller in another module
 * passes nothing and the service builds its own.
 */
export interface CompanionSessionServiceDeps {
  readonly joinCodesRepo?: JoinCodesRepo;
  readonly sessionsRepo?: CompanionSessionsRepo;
  readonly volunteersRepo?: CompanionVolunteersRepo;
}

/**
 * Data requests one device may make per minute. A phone with its turf open sends about two, plus those
 * that open a turf and send results. Counted for a known session, so nobody can use up another's.
 */
const MAX_REQUESTS_PER_DEVICE = 120;
const DEVICE_WINDOW_MS = 60_000;

/** Refused requests are not recorded, because the phone tries again by itself. */
function assertDeviceWithinLimit(sessionId: string): void {
  const key = `companion-session:${sessionId}`;
  assertWithinRateLimit(key, MAX_REQUESTS_PER_DEVICE, DEVICE_WINDOW_MS);
  isRateLimited(key, MAX_REQUESTS_PER_DEVICE, DEVICE_WINDOW_MS);
}

/**
 * The two checks that decide whether a volunteer's device may see data. The canvassing module calls
 * them on every companion data request; `CompanionAccessController` delegates its methods of the
 * same names here.
 */
export class CompanionSessionService {
  private readonly joinCodesRepo: JoinCodesRepo;
  private readonly sessionsRepo: CompanionSessionsRepo;
  private readonly volunteersRepo: CompanionVolunteersRepo;

  constructor(deps: CompanionSessionServiceDeps = {}) {
    this.joinCodesRepo = deps.joinCodesRepo ?? new JoinCodesRepo();
    this.sessionsRepo = deps.sessionsRepo ?? new CompanionSessionsRepo();
    this.volunteersRepo = deps.volunteersRepo ?? new CompanionVolunteersRepo();
  }

  /**
   * The guard every companion data endpoint calls: validates the device
   * session, that it belongs to the link's volunteer, and that the volunteer
   * is approved. Throws UnauthorizedError (no/invalid session — the gate
   * re-verifies), ForbiddenError (valid session, not approved) or
   * TooManyRequestsError (this device asked too often).
   */
  public async requireSession(
    sessionToken: string | null | undefined,
    link: { tenant_id: string; volunteer_person_id: string | null },
  ): Promise<void> {
    if (!link.volunteer_person_id) throw new UnauthorizedError('This link needs to be re-sent by your organizer.');
    if (!sessionToken) throw new UnauthorizedError('Verification required.');

    const session = await this.sessionsRepo.findByTokenHash(hashToken(sessionToken));
    if (!session || session.tenant_id !== link.tenant_id) throw new UnauthorizedError('Verification required.');
    if (session.revoked_at || session.expires_at < new Date()) throw new UnauthorizedError('Verification required.');
    assertDeviceWithinLimit(session.id);

    const volunteer = await this.volunteersRepo.findById({ tenant_id: link.tenant_id, id: session.volunteer_id });
    if (!volunteer || volunteer.person_id !== link.volunteer_person_id) {
      throw new UnauthorizedError('Verification required.');
    }
    if (volunteer.status !== 'approved') throw new ForbiddenError('Waiting for organizer approval.');

    await this.sessionsRepo.touchLastUsed({ tenant_id: link.tenant_id, id: session.id });
  }

  /**
   * The id of a person's volunteer record. It stays when the person is renamed, and when they are merged
   * into somebody who is not a volunteer. If both are volunteers, only the kept person's record stays.
   */
  public async volunteerIdOf(input: { tenant_id: string; person_id: string }): Promise<string | null> {
    return (await this.volunteersRepo.findByPerson(input))?.id ?? null;
  }

  /**
   * Identify the volunteer from their device session alone, with no capability link.
   *
   * `requireSession` answers "may the holder of this session open THIS link?" — it
   * needs a link to check against. Surfaces that exist before a link does (picking a
   * turf, switching turfs) need the other direction: "who is this, and what tenant
   * are they in?" The session row already carries `tenant_id` and `volunteer_id`, so
   * this is a lookup, not a new trust model — approval remains the trust decision and
   * an unapproved volunteer is still refused.
   *
   * Deliberately a sibling rather than a change to `requireSession`: every existing
   * `/t/:token` and `/r/:token` caller keeps its link-first check untouched.
   */
  public async resolveSession(sessionToken: string | null | undefined): Promise<ResolvedCompanionSession> {
    if (!sessionToken) throw new UnauthorizedError('Verification required.');

    const session = await this.sessionsRepo.findByTokenHash(hashToken(sessionToken));
    if (!session) throw new UnauthorizedError('Verification required.');
    if (session.revoked_at || session.expires_at < new Date()) throw new UnauthorizedError('Verification required.');
    assertDeviceWithinLimit(session.id);
    bindRequestTenant(session.tenant_id);

    const volunteer = await this.volunteersRepo.findById({
      tenant_id: session.tenant_id,
      id: session.volunteer_id,
    });
    if (!volunteer) throw new UnauthorizedError('Verification required.');
    if (volunteer.status !== 'approved') throw new ForbiddenError('Waiting for organizer approval.');

    await this.sessionsRepo.touchLastUsed({ tenant_id: session.tenant_id, id: session.id });

    // Only the QR path leaves a join code behind, so most sessions skip this read.
    const joinCode = volunteer.join_code_id
      ? await this.joinCodesRepo.findById({ tenant_id: session.tenant_id, id: volunteer.join_code_id })
      : null;

    return {
      tenant_id: session.tenant_id,
      volunteer_id: volunteer.id,
      person_id: volunteer.person_id,
      can_roam: volunteer.can_roam ?? null,
      join_campaign_id: joinCode?.campaign_id ?? null,
      joined_for_event: joinCode?.event_id != null,
      join_link_gone: volunteer.join_code_id != null && !joinCode,
    };
  }
}
