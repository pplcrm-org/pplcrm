import { Service, inject } from '@angular/core';

import type {
  AddJoinCodeType,
  EventCheckinLink,
  JoinCodePhoneSendResult,
  JoinCodeQr,
  JoinCodeRow,
  UpdateJoinCodeType,
} from '../../../../../../../libs/common/src';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { TRPCService } from '../../../services/api/trpc-service';

/**
 * `silent` suppresses the shared tRPC link's error toast for callers where a
 * failure is an acceptable answer (the print sheet's best-effort QR) — the
 * promise still rejects, so the caller decides what silence means.
 */
export interface JoinCodeCallOpts {
  silent?: boolean;
}

const QUIET = { context: { skipErrorHandler: true } };

function trpcOpts(opts?: JoinCodeCallOpts): { context: { skipErrorHandler: boolean } } | undefined {
  return opts?.silent ? { context: { skipErrorHandler: true } } : undefined;
}

/**
 * QR join codes — the staff half of the volunteer front door.
 *
 * Codes belong to a campaign context the same way forms and lists do, so the active
 * context is applied here rather than at every call site (Campaigns §15).
 */
@Service()
export class JoinCodesService extends TRPCService<'campaign_join_codes'> {
  private readonly campaignContext = inject(CampaignContextService);

  /**
   * `campaignId` overrides the active context when the caller knows which campaign the code
   * really belongs to — the walk sheet passes its TURF's campaign, because filing the code
   * under whatever campaign happened to be selected minted duplicate live codes for one turf
   * and attached redeeming volunteers to the wrong campaign (REVIEW7 E4).
   */
  public async getForCampaign(opts?: JoinCodeCallOpts, campaignId?: string | null): Promise<JoinCodeRow[]> {
    const campaign_id = await this.campaignFor(campaignId, opts);
    return this.api.joinCodes.getForCampaign.query({ campaign_id }, trpcOpts(opts)) as Promise<JoinCodeRow[]>;
  }

  public async create(
    input: Omit<AddJoinCodeType, 'campaign_id'>,
    opts?: JoinCodeCallOpts,
    campaignId?: string | null,
  ): Promise<JoinCodeRow> {
    const campaign_id = await this.campaignFor(campaignId);
    return this.api.joinCodes.create.mutate({ ...input, campaign_id }, trpcOpts(opts)) as Promise<JoinCodeRow>;
  }

  public update(id: string, data: UpdateJoinCodeType): Promise<JoinCodeRow> {
    return this.api.joinCodes.update.mutate({ id, data }) as Promise<JoinCodeRow>;
  }

  /** Let one step more people join. `currentLimit` is the limit on screen; a stale one is refused. */
  public raiseLimit(id: string, currentLimit: number): Promise<JoinCodeRow> {
    return this.api.joinCodes.raiseLimit.mutate({ id, current_limit: currentLimit }) as Promise<JoinCodeRow>;
  }

  public qr(id: string, opts?: JoinCodeCallOpts): Promise<JoinCodeQr> {
    return this.api.joinCodes.qr.query({ id }, trpcOpts(opts)) as Promise<JoinCodeQr>;
  }

  /**
   * Text yourself the organizer page for this code — the QR to hold up, plus the people
   * who scanned it waiting to be let in. Only ever goes to the mobile on your own profile;
   * `no_mobile` is a real answer, not a failure, so the caller narrates it.
   */
  public sendToMyPhone(id: string): Promise<JoinCodePhoneSendResult> {
    return this.api.joinCodes.sendToMyPhone.mutate({ id }) as Promise<JoinCodePhoneSendResult>;
  }

  /** Retires the current code and mints a replacement — anything printed stops working. */
  public rotate(id: string): Promise<JoinCodeRow> {
    return this.api.joinCodes.rotate.mutate({ id }) as Promise<JoinCodeRow>;
  }

  public revoke(id: string): Promise<void> {
    return this.api.joinCodes.revoke.mutate({ id }) as Promise<void>;
  }

  /**
   * An event's check-in link for door volunteers, or null when it has none. The three calls below
   * show no toast of their own: the event page reports a failure in its own words.
   */
  public eventCheckinLink(eventId: string): Promise<EventCheckinLink | null> {
    return this.api.joinCodes.eventCheckinLink.query({ event_id: eventId }, QUIET) as Promise<EventCheckinLink | null>;
  }

  /** Creates the event's link, or returns the one it has. */
  public createEventCheckinLink(eventId: string): Promise<EventCheckinLink> {
    return this.api.joinCodes.createEventCheckinLink.mutate({ event_id: eventId }, QUIET) as Promise<EventCheckinLink>;
  }

  /** Turns the event's link off. It stops working at once on every phone. */
  public revokeEventCheckinLink(eventId: string): Promise<void> {
    return this.api.joinCodes.revokeEventCheckinLink.mutate({ event_id: eventId }, QUIET) as Promise<void>;
  }

  /**
   * The campaign a caller named, else the one the user is working in. Waits for that one to load: right
   * after a page load it is still null, which would list no links and offer to create a duplicate.
   */
  private async campaignFor(campaignId: string | null | undefined, opts?: JoinCodeCallOpts): Promise<string | null> {
    if (campaignId !== undefined) return campaignId;
    await this.campaignContext.ensureLoaded({ silent: opts?.silent });
    return this.campaignContext.activeCampaignId();
  }
}
