import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import type { SmsService } from '../../../lib/sms/sms.service';
import type { TurfAssignmentsRepo } from '../../canvassing/repositories/turf-assignments.repo';
import type { NotificationsRepo } from '../../notifications/repositories/notifications.repo';
import type { ApprovalTokensRepo } from '../repositories/approval-tokens.repo';
import type { CompanionRelatedRecordsRepo } from '../repositories/companion-related-records.repo';
import type { CompanionSessionsRepo } from '../repositories/companion-sessions.repo';
import type { CompanionVolunteersRepo } from '../repositories/companion-volunteers.repo';
import type { JoinCodesRepo } from '../repositories/join-codes.repo';
import type { OrganizerTokensRepo } from '../repositories/organizer-tokens.repo';
import type { CompanionSessionService } from './companion-session.service';

/** The repositories and services every companion-access service works with; the controller builds one set. */
export interface CompanionAccessDeps {
  activityRepo: UserActivityRepo;
  approvalTokensRepo: ApprovalTokensRepo;
  joinCodesRepo: JoinCodesRepo;
  mailService: TransactionalEmailService;
  notificationsRepo: NotificationsRepo;
  organizerTokensRepo: OrganizerTokensRepo;
  relatedRepo: CompanionRelatedRecordsRepo;
  sessionsRepo: CompanionSessionsRepo;
  smsService: SmsService;
  turfAssignmentsRepo: TurfAssignmentsRepo;
  volunteersRepo: CompanionVolunteersRepo;
  sessionService: CompanionSessionService;
}

/** Base of the companion-access services: holds the shared dependencies under the names the code uses. */
export abstract class CompanionAccessService {
  protected readonly activityRepo: UserActivityRepo;
  protected readonly approvalTokensRepo: ApprovalTokensRepo;
  protected readonly joinCodesRepo: JoinCodesRepo;
  protected readonly mailService: TransactionalEmailService;
  protected readonly notificationsRepo: NotificationsRepo;
  protected readonly organizerTokensRepo: OrganizerTokensRepo;
  protected readonly relatedRepo: CompanionRelatedRecordsRepo;
  protected readonly sessionsRepo: CompanionSessionsRepo;
  protected readonly smsService: SmsService;
  protected readonly turfAssignmentsRepo: TurfAssignmentsRepo;
  protected readonly volunteersRepo: CompanionVolunteersRepo;
  protected readonly sessionService: CompanionSessionService;

  constructor(deps: CompanionAccessDeps) {
    this.activityRepo = deps.activityRepo;
    this.approvalTokensRepo = deps.approvalTokensRepo;
    this.joinCodesRepo = deps.joinCodesRepo;
    this.mailService = deps.mailService;
    this.notificationsRepo = deps.notificationsRepo;
    this.organizerTokensRepo = deps.organizerTokensRepo;
    this.relatedRepo = deps.relatedRepo;
    this.sessionsRepo = deps.sessionsRepo;
    this.smsService = deps.smsService;
    this.turfAssignmentsRepo = deps.turfAssignmentsRepo;
    this.volunteersRepo = deps.volunteersRepo;
    this.sessionService = deps.sessionService;
  }
}
