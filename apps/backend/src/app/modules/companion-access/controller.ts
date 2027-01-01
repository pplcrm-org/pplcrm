import type {
  AddJoinCodeType,
  JoinCodePhoneSendResult,
  JoinCodeQr,
  JoinCodeRow,
  RaiseJoinCodeLimitType,
  UpdateJoinCodeType,
  CompanionAccessKind,
  CompanionAccessPayload,
  CompanionApprovalPayload,
  CompanionJoinAttachResult,
  CompanionJoinStartResult,
  CompanionJoinStartType,
  CompanionLinkKind,
  CompanionOrganizerDecisionType,
  CompanionOrganizerPayload,
  CompanionVerifyChannel,
  CompanionVerifyConfirmResult,
  CompanionVerifyKind,
  CompanionVerifyStartResult,
  CompanionVolunteerRow,
  EventCheckinLink,
  IAuthKeyPayload,
} from '../../../../../../libs/common/src';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { SmsService } from '../../lib/sms/sms.service';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { TurfAssignmentsRepo } from '../canvassing/repositories/turf-assignments.repo';
import { NotificationsRepo } from '../notifications/repositories/notifications.repo';
import { ApprovalTokensRepo } from './repositories/approval-tokens.repo';
import { CompanionRelatedRecordsRepo } from './repositories/companion-related-records.repo';
import { CompanionSessionsRepo } from './repositories/companion-sessions.repo';
import { JoinCodesRepo } from './repositories/join-codes.repo';
import { OrganizerTokensRepo } from './repositories/organizer-tokens.repo';
import { CompanionVolunteersRepo } from './repositories/companion-volunteers.repo';
import { CompanionSessionService, type ResolvedCompanionSession } from './services/companion-session.service';
import { AccessSessionService, type ResolvedLink } from './services/access-session.service';
import { CompanionAccessLookups } from './services/companion-access-lookups.service';
import type { CompanionAccessDeps } from './services/companion-access-service.base';
import { EventCheckinLinksService, type EventCheckinAccess } from './services/event-checkin-links.service';
import { JoinCodesService } from './services/join-codes.service';
import { JoinService } from './services/join.service';
import { VolunteerApprovalService } from './services/volunteer-approval.service';

export type { ResolvedCompanionSession } from './services/companion-session.service';

/**
 * The companion access layer (COMPANION-APPS-PLAN.md §2). The capability token
 * says WHAT may be touched (one turf / one route); the companion session says
 * WHO is touching it. Both are required on every companion data request —
 * `requireSession()` is the guard the canvass/deliveries public controllers
 * call. Nothing here ever reveals whether a contact exists beyond masked
 * values for the link's own volunteer.
 */
export class CompanionAccessController {
  private readonly activityRepo = new UserActivityRepo();
  private readonly approvalTokensRepo = new ApprovalTokensRepo();
  private readonly joinCodesRepo = new JoinCodesRepo();
  private readonly mailService = new TransactionalEmailService({ defaultAudience: 'account' });
  private readonly notificationsRepo = new NotificationsRepo();
  private readonly organizerTokensRepo = new OrganizerTokensRepo();
  private readonly relatedRepo = new CompanionRelatedRecordsRepo();
  private readonly sessionsRepo = new CompanionSessionsRepo();
  private readonly smsService = new SmsService();
  private readonly turfAssignmentsRepo = new TurfAssignmentsRepo();
  private readonly volunteersRepo = new CompanionVolunteersRepo();

  // The session checks other modules call live in the service; it shares this controller's repositories.
  private readonly sessionService = new CompanionSessionService({
    joinCodesRepo: this.joinCodesRepo,
    sessionsRepo: this.sessionsRepo,
    volunteersRepo: this.volunteersRepo,
  });

  private readonly deps: CompanionAccessDeps = {
    activityRepo: this.activityRepo,
    approvalTokensRepo: this.approvalTokensRepo,
    joinCodesRepo: this.joinCodesRepo,
    mailService: this.mailService,
    notificationsRepo: this.notificationsRepo,
    organizerTokensRepo: this.organizerTokensRepo,
    relatedRepo: this.relatedRepo,
    sessionsRepo: this.sessionsRepo,
    smsService: this.smsService,
    turfAssignmentsRepo: this.turfAssignmentsRepo,
    volunteersRepo: this.volunteersRepo,
    sessionService: this.sessionService,
  };
  private readonly lookups = new CompanionAccessLookups(this.deps);
  private readonly accessSession = new AccessSessionService(this.deps, this.lookups);
  private readonly join = new JoinService(this.deps, this.lookups);
  private readonly joinCodes = new JoinCodesService(this.deps, this.lookups);
  private readonly checkinLinks = new EventCheckinLinksService(this.deps);
  private readonly volunteerApproval = new VolunteerApprovalService(this.deps, this.lookups);

  /** GET /api/companion/access — tell the gate UI what to render. */
  public async getAccess(
    kind: CompanionAccessKind,
    token: string | null,
    sessionToken: string | null,
  ): Promise<CompanionAccessPayload> {
    return this.accessSession.getAccess(kind, token, sessionToken);
  }

  /** POST /api/companion/verify/start — send a one-time code to a contact on file. */
  public async verifyStart(
    kind: CompanionVerifyKind,
    token: string,
    channel: CompanionVerifyChannel,
  ): Promise<CompanionVerifyStartResult> {
    return this.accessSession.verifyStart(kind, token, channel);
  }

  /** POST /api/companion/verify/confirm — check the code, mint a device session. */
  public async verifyConfirm(
    kind: CompanionVerifyKind,
    token: string,
    code: string,
    userAgent: string | null,
  ): Promise<CompanionVerifyConfirmResult> {
    return this.accessSession.verifyConfirm(kind, token, code, userAgent);
  }

  public async requireSession(
    sessionToken: string | null | undefined,
    link: { tenant_id: string; volunteer_person_id: string | null },
  ): Promise<void> {
    return this.accessSession.requireSession(sessionToken, link);
  }

  public async endSession(sessionToken: string | null | undefined): Promise<void> {
    return this.accessSession.endSession(sessionToken);
  }

  public async resolveSession(sessionToken: string | null | undefined): Promise<ResolvedCompanionSession> {
    return this.accessSession.resolveSession(sessionToken);
  }

  public async resolveLink(kind: CompanionLinkKind, token: string): Promise<ResolvedLink | null> {
    return this.accessSession.resolveLink(kind, token);
  }

  public async joinStart(input: CompanionJoinStartType, ip: string): Promise<CompanionJoinStartResult> {
    return this.join.joinStart(input, ip);
  }

  public async attachJoinCode(codeValue: string, sessionToken: string | null): Promise<CompanionJoinAttachResult> {
    return this.join.attachJoinCode(codeValue, sessionToken);
  }

  public async getApprovalRequest(token: string): Promise<CompanionApprovalPayload> {
    return this.volunteerApproval.getApprovalRequest(token);
  }

  public async actOnApprovalRequest(token: string, decision: 'approve' | 'decline'): Promise<CompanionApprovalPayload> {
    return this.volunteerApproval.actOnApprovalRequest(token, decision);
  }

  public async getJoinCodes(auth: IAuthKeyPayload, campaignId: string | null): Promise<JoinCodeRow[]> {
    return this.joinCodes.getJoinCodes(auth, campaignId);
  }

  public async createJoinCode(auth: IAuthKeyPayload, input: AddJoinCodeType): Promise<JoinCodeRow> {
    return this.joinCodes.createJoinCode(auth, input);
  }

  public async updateJoinCode(auth: IAuthKeyPayload, id: string, input: UpdateJoinCodeType): Promise<JoinCodeRow> {
    return this.joinCodes.updateJoinCode(auth, id, input);
  }

  public async raiseJoinCodeLimit(auth: IAuthKeyPayload, input: RaiseJoinCodeLimitType): Promise<JoinCodeRow> {
    return this.joinCodes.raiseJoinCodeLimit(auth, input);
  }

  public async rotateJoinCode(auth: IAuthKeyPayload, id: string): Promise<JoinCodeRow> {
    return this.joinCodes.rotateJoinCode(auth, id);
  }

  public async revokeJoinCode(auth: IAuthKeyPayload, id: string): Promise<void> {
    return this.joinCodes.revokeJoinCode(auth, id);
  }

  public async joinCodeQr(auth: IAuthKeyPayload, id: string): Promise<JoinCodeQr> {
    return this.joinCodes.joinCodeQr(auth, id);
  }

  public async sendJoinCodeToPhone(auth: IAuthKeyPayload, id: string): Promise<JoinCodePhoneSendResult> {
    return this.joinCodes.sendJoinCodeToPhone(auth, id);
  }

  public async getEventCheckinLink(auth: IAuthKeyPayload, eventId: string): Promise<EventCheckinLink | null> {
    return this.checkinLinks.getLink(auth, eventId);
  }

  public async createEventCheckinLink(auth: IAuthKeyPayload, eventId: string): Promise<EventCheckinLink> {
    return this.checkinLinks.createLink(auth, eventId);
  }

  public async revokeEventCheckinLink(auth: IAuthKeyPayload, eventId: string): Promise<void> {
    return this.checkinLinks.revokeLink(auth, eventId);
  }

  /** Who is asking for an event's guest list. The check-in routes call this on every request. */
  public async resolveEventCheckinAccess(
    code: string,
    sessionToken: string | null | undefined,
  ): Promise<EventCheckinAccess> {
    return this.checkinLinks.resolveAccess(code, sessionToken);
  }

  public async getOrganizerPage(token: string): Promise<CompanionOrganizerPayload> {
    return this.volunteerApproval.getOrganizerPage(token);
  }

  public async decideOnOrganizerPage(
    token: string,
    input: CompanionOrganizerDecisionType,
  ): Promise<CompanionOrganizerPayload> {
    return this.volunteerApproval.decideOnOrganizerPage(token, input);
  }

  public async getAllVolunteers(tenant_id: string): Promise<CompanionVolunteerRow[]> {
    return this.volunteerApproval.getAllVolunteers(tenant_id);
  }

  public async pendingCount(tenant_id: string): Promise<number> {
    return this.volunteerApproval.pendingCount(tenant_id);
  }

  public async approveVolunteer(auth: IAuthKeyPayload, id: string): Promise<void> {
    return this.volunteerApproval.approveVolunteer(auth, id);
  }

  public async setVolunteerRoam(auth: IAuthKeyPayload, id: string, canRoam: boolean | null): Promise<void> {
    return this.volunteerApproval.setVolunteerRoam(auth, id, canRoam);
  }

  public async revokeVolunteer(auth: IAuthKeyPayload, id: string): Promise<void> {
    return this.volunteerApproval.revokeVolunteer(auth, id);
  }
}
