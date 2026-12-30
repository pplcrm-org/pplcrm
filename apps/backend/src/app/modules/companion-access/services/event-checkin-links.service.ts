import type { EventCheckinLink, IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError } from '../../../errors/app-errors';
import { volunteerAppIsOn } from '../../../lib/plan-gate';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { env } from '../../../../env';
import type { ResolvedJoinCode } from '../repositories/join-codes.repo';
import { CompanionAccessService } from './companion-access-service.base';
import { qrMatrix } from './companion-access-lookups.service';

/** The address a door volunteer opens. Built here so the companion's origin is never guessed. */
export function checkinUrl(code: string): string {
  return `${env.companionUrl}/c/${code}`;
}

const UNIQUE_VIOLATION = '23505';

/** Postgres refused a row because another one already holds a value that must be unique. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === UNIQUE_VIOLATION;
}

const EVENT_NOT_FOUND = 'We couldn’t find that event. It may have been deleted.';
/** One answer for an unknown code, a code that is not a check-in link, and a link that staff turned off. */
const LINK_OFF = 'This check-in link is not active. Ask your organizer for a new one.';

/**
 * Who is asking for an event's guest list, and with which link. The events module reads this to
 * decide what the volunteer may see and change; it holds no rule about sessions or approval.
 */
export interface EventCheckinAccess {
  tenant_id: string;
  event_id: string;
  link_id: string;
  /** When the link stops working: 12 hours after the event's end time. */
  ends_at: Date;
  /** The staff member who created the link. Their account is the actor of what the volunteer does. */
  actor_user_id: string;
  volunteer_id: string;
  volunteer_person_id: string;
  volunteer_name: string;
}

/**
 * An event's check-in link: a join code that names one event.
 *
 * Staff create, see and turn off the link on the event's page. A door volunteer who opens it passes
 * the same gate as every join code (sign-up, code, one-time approval, device session), and
 * `resolveAccess` then says which event that session may work on. The link names one event, so it
 * can never open another event's guest list.
 */
export class EventCheckinLinksService extends CompanionAccessService {
  public async getLink(auth: IAuthKeyPayload, eventId: string): Promise<EventCheckinLink | null> {
    await this.requireEvent(auth, eventId);
    const code = await this.joinCodesRepo.findActiveForEvent({ tenant_id: auth.tenant_id, event_id: eventId });
    return code ? this.toLink(code) : null;
  }

  /** Create the event's link, or return the one it has. An event has one active link at a time. */
  public async createLink(auth: IAuthKeyPayload, eventId: string): Promise<EventCheckinLink> {
    const event = await this.requireEvent(auth, eventId);
    const existing = await this.joinCodesRepo.findActiveForEvent({ tenant_id: auth.tenant_id, event_id: eventId });
    if (existing) return this.toLink(existing);
    if (event.ends_at < new Date()) {
      throw new BadRequestError('This event ended more than 12 hours ago, so a check-in link would not open.');
    }
    if (event.archived) {
      throw new BadRequestError('This event’s campaign is archived. Unarchive it to make a check-in link.');
    }

    let id: string;
    try {
      ({ id } = await this.joinCodesRepo.createCode({
        tenant_id: auth.tenant_id,
        campaign_id: event.campaign_id,
        turf_id: null,
        event_id: eventId,
        label: null,
        expires_at: null,
        user_id: auth.user_id,
      }));
    } catch (err: unknown) {
      // Somebody else created the link in the same moment. Theirs is the event's link.
      if (!isUniqueViolation(err)) throw err;
      const theirs = await this.joinCodesRepo.findActiveForEvent({ tenant_id: auth.tenant_id, event_id: eventId });
      if (!theirs) throw new ConflictError('We couldn’t create the check-in link. Try again.');
      return this.toLink(theirs);
    }
    await this.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'create',
      entity: 'events',
      entity_id: eventId,
      metadata: {
        action: 'checkin_link_created',
        entity_label: event.name,
        message: 'Created a check-in link for door volunteers',
      },
    });
    const created = await this.joinCodesRepo.findById({ tenant_id: auth.tenant_id, id });
    if (!created) throw new NotFoundError(EVENT_NOT_FOUND);
    return this.toLink({ ...created, created_at: new Date() });
  }

  /** Turn the event's link off. It stops working at once, on every phone. */
  public async revokeLink(auth: IAuthKeyPayload, eventId: string): Promise<void> {
    const event = await this.requireEvent(auth, eventId);
    const code = await this.joinCodesRepo.findActiveForEvent({ tenant_id: auth.tenant_id, event_id: eventId });
    if (!code) return;
    await this.joinCodesRepo.setStatus({
      tenant_id: auth.tenant_id,
      id: code.id,
      status: 'revoked',
      user_id: auth.user_id,
    });
    await this.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'events',
      entity_id: eventId,
      metadata: {
        action: 'checkin_link_revoked',
        entity_label: event.name,
        message: 'Turned off the check-in link for door volunteers',
      },
    });
  }

  /**
   * The volunteer and the event behind a check-in request.
   *
   * Refuses with 404 when the code is unknown, is not a check-in link, or was turned off; with 401
   * when the device has no usable session for this workspace (the gate asks who they are); with 403
   * while the volunteer waits for approval. Whether the link has ended is left to the caller, which
   * still takes check-ins that a phone recorded before the end.
   *
   * A link of an event in an archived campaign is refused like one that was turned off: archiving a
   * campaign ends its volunteers' access. Unarchiving opens the link again. So is every link of a
   * workspace without the Campaign add-on.
   */
  public async resolveAccess(code: string, sessionToken: string | null | undefined): Promise<EventCheckinAccess> {
    const joinCode = await this.joinCodesRepo.resolveByCode(code);
    if (!joinCode?.event_id || joinCode.status !== 'active' || !joinCode.expires_at) throw new NotFoundError(LINK_OFF);

    const session = await this.sessionService.resolveSession(sessionToken);
    if (session.tenant_id !== joinCode.tenant_id) throw new UnauthorizedError('Verification required.');
    if (!(await volunteerAppIsOn(joinCode.tenant_id))) throw new NotFoundError(LINK_OFF);
    if (await this.eventCampaignArchived(joinCode.tenant_id, joinCode.event_id)) throw new NotFoundError(LINK_OFF);

    const person = await this.relatedRepo.findPersonName(session.tenant_id, session.person_id);
    const name = [person?.first_name, person?.last_name].filter(Boolean).join(' ').trim();
    return {
      tenant_id: joinCode.tenant_id,
      event_id: joinCode.event_id,
      link_id: joinCode.id,
      ends_at: joinCode.expires_at,
      actor_user_id: joinCode.created_by,
      volunteer_id: session.volunteer_id,
      volunteer_person_id: session.person_id,
      volunteer_name: name || 'A volunteer',
    };
  }

  /** Read after the session is resolved, which binds the request to the workspace. */
  private async eventCampaignArchived(tenant_id: string, event_id: string): Promise<boolean> {
    const event = await this.relatedRepo.findEvent(tenant_id, event_id);
    if (!event) return false;
    const campaign = await this.relatedRepo.findCampaignStatus(tenant_id, String(event.campaign_id));
    return campaign?.status === 'archived';
  }

  /** The event, if this caller may work with it: in their workspace and, if limited to one, campaign. */
  private async requireEvent(
    auth: IAuthKeyPayload,
    eventId: string,
  ): Promise<{ name: string; campaign_id: string; ends_at: Date; archived: boolean }> {
    const event = await this.relatedRepo.findEvent(auth.tenant_id, eventId);
    const pin = pinnedCampaignId();
    if (!event || (pin !== null && String(event.campaign_id) !== pin)) throw new NotFoundError(EVENT_NOT_FOUND);
    const campaign = await this.relatedRepo.findCampaignStatus(auth.tenant_id, String(event.campaign_id));
    return {
      name: event.name,
      campaign_id: String(event.campaign_id),
      ends_at: new Date(String(event.end_time)),
      archived: campaign?.status === 'archived',
    };
  }

  private async toLink(code: ResolvedJoinCode & { created_at: Date }): Promise<EventCheckinLink> {
    const url = checkinUrl(code.code);
    const endsAt = code.expires_at ?? new Date(0);
    return {
      id: code.id,
      code: code.code,
      url,
      matrix: qrMatrix(url),
      created_at: code.created_at.toISOString(),
      ends_at: endsAt.toISOString(),
      ended: endsAt < new Date(),
      pending_count: await this.joinCodesRepo.countPending({ tenant_id: code.tenant_id, id: code.id }),
    };
  }
}
