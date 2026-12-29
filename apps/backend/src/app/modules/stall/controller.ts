import type {
  AcceptStallReviewType,
  AddStallLinkType,
  IAuthKeyPayload,
  StallConfig,
  StallLinkRow,
  StallReviewRow,
  StallUploadEnvelopeType,
  StallUploadResult,
} from '../../../../../../libs/common/src';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import type { StallDependencies } from './ports';
import { StallRepo } from './repositories/stall.repo';
import { StallDeviceService } from './services/stall-device.service';
import { StallLinksService } from './services/stall-links.service';

/**
 * Sign-up sheet mode of the volunteer companion: a tablet at a stall shows one published form to one
 * member of the public after another, also with no connection, and uploads the entries later.
 *
 * Two callers. The tablet (REST, `routes/stall-public.route.ts`) is identified by a volunteer's device
 * session. Staff (tRPC, `trpc.router.ts`) make and turn off links and decide on entries the server
 * could not turn into a response.
 *
 * It is built by `modules/stall.wiring.ts`, which hands it the parts of web-forms, companion-access
 * and notifications it calls; this module may not import them (see `ports.ts`).
 */
export class StallController {
  private readonly device: StallDeviceService;
  private readonly links: StallLinksService;

  constructor(deps: StallDependencies) {
    const repo = new StallRepo();
    this.device = new StallDeviceService({
      repo,
      joinCodesRepo: deps.joinCodesRepo,
      sessionsRepo: deps.sessionsRepo,
      volunteersRepo: deps.volunteersRepo,
      notificationsRepo: deps.notificationsRepo,
      webForms: deps.webForms,
    });
    this.links = new StallLinksService({
      repo,
      joinCodesRepo: deps.joinCodesRepo,
      organizerTokensRepo: deps.organizerTokensRepo,
      activityRepo: new UserActivityRepo(),
      webForms: deps.webForms,
    });
  }

  public getConfig(code: string, sessionToken: string | null): Promise<StallConfig> {
    return this.device.getConfig(code, sessionToken);
  }

  public upload(code: string, sessionToken: string | null, body: StallUploadEnvelopeType): Promise<StallUploadResult> {
    return this.device.upload(code, sessionToken, body);
  }

  public list(auth: IAuthKeyPayload, formId: string): Promise<StallLinkRow[]> {
    return this.links.list(auth, formId);
  }

  public create(auth: IAuthKeyPayload, input: AddStallLinkType): Promise<StallLinkRow> {
    return this.links.create(auth, input);
  }

  public revoke(auth: IAuthKeyPayload, id: string): Promise<void> {
    return this.links.revoke(auth, id);
  }

  public reviewList(auth: IAuthKeyPayload, formId: string): Promise<StallReviewRow[]> {
    return this.links.reviewList(auth, formId);
  }

  public acceptReview(auth: IAuthKeyPayload, input: AcceptStallReviewType): Promise<void> {
    return this.links.acceptReview(auth, input);
  }

  public discardReview(auth: IAuthKeyPayload, id: string): Promise<void> {
    return this.links.discardReview(auth, id);
  }

  public waitingForVolunteer(auth: IAuthKeyPayload, volunteerId: string): Promise<number> {
    return this.links.waitingForVolunteer(auth, volunteerId);
  }
}
