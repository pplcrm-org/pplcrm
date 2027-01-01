import type { Transaction } from 'kysely';
import * as QRCode from 'qrcode';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { joinLinkRequestLimit } from '../../../../../../../libs/common/src';
import { textableNumber } from '../../../lib/sms/phone';
import { runWithTenant } from '../../../lib/tenant-context';
import { hashToken } from '../../../lib/token-hash';
import { endedCampaignIds, turfAssignmentExpiry } from '../../../lib/volunteer-link-policy';
import { env } from '../../../../env';
import { assignmentExpired, generateTurfToken } from '../../canvassing/repositories/turf-assignments.repo';
import type { ResolvedJoinCode } from '../repositories/join-codes.repo';
import type { CompanionVolunteer } from '../repositories/companion-volunteers.repo';
import { CompanionAccessService } from './companion-access-service.base';

export const CODE_TTL_MS = 10 * 60 * 1000;

export const DAY_MS = 24 * 60 * 60 * 1000;

export function joinLinkFull(code: ResolvedJoinCode): boolean {
  return code.verified_count >= code.max_uses;
}

/** The URL a join QR encodes. Built server-side so the companion origin is never guessed. */
export function joinUrl(code: string): string {
  return `${env.companionUrl}/j/${code}`;
}

/**
 * The QR module matrix for a URL.
 *
 * Always a matrix, never an image: the client draws one `<svg>` from it, so nothing renders
 * a binary here, nothing is cached as a file, and the code scales to a projector without
 * going fuzzy.
 */
export function qrMatrix(url: string): boolean[][] {
  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const matrix: boolean[][] = [];
  for (let row = 0; row < modules.size; row++) {
    const cells: boolean[] = [];
    for (let col = 0; col < modules.size; col++) cells.push(modules.data[row * modules.size + col] === 1);
    matrix.push(cells);
  }
  return matrix;
}

export interface PersonContacts {
  first_name: string | null;
  email: string | null;
  /** E.164, already normalized — null when the mobile on file can't be normalized. */
  sms: string | null;
}

/** Lookups more than one companion-access service needs: contacts, join code state and labels, sessions, turf placement. */
export class CompanionAccessLookups extends CompanionAccessService {
  public async personContacts(
    tenant_id: string,
    person_id: string,
    trx?: Transaction<Models>,
  ): Promise<PersonContacts | null> {
    const row = await this.relatedRepo.findPersonContacts(tenant_id, person_id, trx);
    if (!row) return null;
    return {
      first_name: row.first_name,
      email: row.email,
      sms: textableNumber(row.mobile),
    };
  }

  /** Active and unexpired. Enough for someone who already signed up and takes no new slot. */
  public joinCodeLive(code: ResolvedJoinCode): boolean {
    if (code.status !== 'active') return false;
    return !code.expires_at || code.expires_at >= new Date();
  }

  /** A code sends verification codes while it is live and has sign-up requests left. */
  public joinCodeTakesRequests(code: ResolvedJoinCode): boolean {
    return this.joinCodeLive(code) && code.use_count < joinLinkRequestLimit(code.max_uses);
  }

  /**
   * Whether the campaign is archived. Its links take nobody new and put nobody on a turf, until it is
   * unarchived. False for a link without a campaign. Needs the request bound to the workspace.
   */
  public async campaignClosed(
    tenant_id: string,
    campaign_id: string | null,
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    if (!campaign_id) return false;
    return (await this.relatedRepo.findCampaignStatus(tenant_id, campaign_id, trx))?.status === 'archived';
  }

  /** "Maple Ward — turf 3" / the campaign name — what the scanner is signing up for. */
  public async joinCodeLabel(code: ResolvedJoinCode, trx?: Transaction<Models>): Promise<string | undefined> {
    if (code.event_id) {
      const event = await this.relatedRepo.findEvent(code.tenant_id, code.event_id, trx);
      return event?.name ? `Check-in for ${event.name}` : 'Event check-in';
    }
    if (code.turf_id) {
      const turf = await this.relatedRepo.findTurfName(code.tenant_id, code.turf_id, trx);
      if (turf?.name) return String(turf.name);
    }
    if (code.campaign_id) {
      const campaign = await this.relatedRepo.findCampaignName(code.tenant_id, code.campaign_id, trx);
      if (campaign?.name) return String(campaign.name);
    }
    return code.label ?? undefined;
  }

  /**
   * Idempotently put a volunteer on a turf: no-op result when the turf is gone or
   * retired or its campaign is archived or its last day is over, the existing assignment when they are already on it, a fresh one
   * otherwise. An expired assignment opens nothing, so it is replaced; extending it
   * would make the old link in the volunteer's messages work again. Shared by
   * approval-time placement and by `attachJoinCode`, so the two paths can never
   * disagree about what "being placed" means.
   *
   * A volunteer who ends up on the turf makes a draft turf active, as assigning one by hand does.
   *
   * No link is sent either way: the volunteer is already holding the app.
   */
  public async ensureTurfAssignment(
    input: { tenant_id: string; turf_id: string; volunteer_person_id: string; acting_user_id: string },
    trx: Transaction<Models>,
  ): Promise<{ created: boolean } | null> {
    const turf = await this.relatedRepo.findTurfStatus(input.tenant_id, input.turf_id, trx);
    if (!turf || String(turf.status) === 'retired') return null;
    if (await this.campaignClosed(input.tenant_id, turf.campaign_id, trx)) return null;

    const existing = await this.turfAssignmentsRepo.findActiveForVolunteer(
      { tenant_id: input.tenant_id, turf_id: input.turf_id, volunteer_person_id: input.volunteer_person_id },
      trx,
    );
    const draftTurf = { tenant_id: input.tenant_id, turf_id: input.turf_id, user_id: input.acting_user_id };
    if (existing && !assignmentExpired(existing)) {
      await this.relatedRepo.activateDraftTurf(draftTurf, trx);
      return { created: false };
    }
    if ((await endedCampaignIds(trx, input.tenant_id)).has(String(turf.campaign_id ?? ''))) return null;
    if (existing) {
      await this.turfAssignmentsRepo.revokeForVolunteer(
        {
          tenant_id: input.tenant_id,
          turf_id: input.turf_id,
          volunteer_person_id: input.volunteer_person_id,
          user_id: input.acting_user_id,
        },
        trx,
      );
    }

    await this.turfAssignmentsRepo.create(
      {
        tenant_id: input.tenant_id,
        turf_id: input.turf_id,
        team_id: null,
        token: generateTurfToken(),
        user_id: input.acting_user_id,
        volunteer_person_id: input.volunteer_person_id,
        expires_at: await turfAssignmentExpiry(trx, input.tenant_id, String(turf.campaign_id ?? '')),
      },
      trx,
    );
    await this.relatedRepo.activateDraftTurf(draftTurf, trx);
    return { created: true };
  }

  /** The session → volunteer lookup shared by the two link-free access states. */
  public async sessionVolunteer(
    sessionToken: string | null,
  ): Promise<{ tenant_id: string; volunteer: CompanionVolunteer } | null> {
    if (!sessionToken) return null;
    const session = await this.sessionsRepo.findByTokenHash(hashToken(sessionToken));
    if (!session || session.revoked_at || session.expires_at < new Date()) return null;
    // In the session's own workspace: the join code on the same request may be another one's, and the
    // callers compare the two.
    const volunteer = await runWithTenant(session.tenant_id, () =>
      this.volunteersRepo.findById({ tenant_id: session.tenant_id, id: session.volunteer_id }),
    );
    if (!volunteer || volunteer.status === 'revoked') return null;
    return { tenant_id: session.tenant_id, volunteer };
  }
}
