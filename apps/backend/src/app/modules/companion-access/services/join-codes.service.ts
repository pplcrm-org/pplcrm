import { checkDurableRateLimit } from '../../../lib/durable-rate-limiter';
import type {
  AddJoinCodeType,
  JoinCodePhoneSendResult,
  JoinCodeQr,
  JoinCodeRow,
  RaiseJoinCodeLimitType,
  UpdateJoinCodeType,
  IAuthKeyPayload,
} from '../../../../../../../libs/common/src';
import { BadRequestError, ConflictError, NotFoundError, TooManyRequestsError } from '../../../errors/app-errors';
import { JOIN_LINK_MAX_LIMIT } from '../../../../../../../libs/common/src';
import { publicOrgName } from '../../../lib/public-tenant';
import { maskPhone, textableNumber } from '../../../lib/sms/phone';
import { smsLimitMessage } from '../../../lib/sms/sms-limits';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { generateToken } from '../../../lib/token-hash';
import { env } from '../../../../env';
import type { ResolvedJoinCode } from '../repositories/join-codes.repo';
import { CompanionAccessService } from './companion-access-service.base';
import type { CompanionAccessDeps } from './companion-access-service.base';
import type { CompanionAccessLookups } from './companion-access-lookups.service';
import { joinUrl, qrMatrix } from './companion-access-lookups.service';

/**
 * How long the organizer's phone link lives.
 *
 * The length of a canvass launch, not of a campaign. It is a bearer credential in an SMS
 * that can approve everyone who scans one poster, so it is deliberately the shortest
 * lifetime that still covers "text it to myself at 9am, use it all morning". Re-sending is
 * one tap from the CRM; a link that outlived the event would be a standing grant nobody
 * remembers holding.
 */
const ORGANIZER_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
/** Sends per admin per window — this texts a real phone and costs real money. */
const ORGANIZER_SEND_LIMIT = 5;
const ORGANIZER_SEND_WINDOW_MS = 60 * 60 * 1000;

const DEMO_NO_TEXTS =
  'Your workspace is in demo mode, so we can’t send text messages. Remove the demo data and choose a plan first.';
const SUSPENDED_NO_TEXTS = 'Your workspace is suspended, so we can’t send text messages. Contact support.';

/** An unselected `<select>` sends '' — that means "none", not "leave it alone". */
function emptyToNull(value: string | null | undefined): string | null {
  return value == null || value === '' ? null : value;
}

function toDateOrNull(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Staff management of join codes: list, create, edit, raise the limit, rotate, revoke, QR and send-to-phone. */
export class JoinCodesService extends CompanionAccessService {
  constructor(
    deps: CompanionAccessDeps,
    private readonly lookups: CompanionAccessLookups,
  ) {
    super(deps);
  }

  public async getJoinCodes(auth: IAuthKeyPayload, campaignId: string | null): Promise<JoinCodeRow[]> {
    const scopes = (await this.joinCodeScopes(auth.tenant_id)) ?? [campaignId];
    const rows = await Promise.all(
      scopes.map((campaign_id) => this.joinCodesRepo.getForCampaign({ tenant_id: auth.tenant_id, campaign_id })),
    );
    return rows.flat().map((r) => ({ ...r, url: joinUrl(r.code) }));
  }

  /**
   * Which campaigns' codes someone limited to one campaign may see (§15), or null for no limit.
   * A code with no campaign is the workspace's own, so it belongs to the office campaign.
   */
  private async joinCodeScopes(tenant_id: string): Promise<(string | null)[] | null> {
    const pin = pinnedCampaignId();
    if (pin === null) return null;
    const campaign = await this.relatedRepo.findCampaignKind(tenant_id, pin);
    return campaign?.kind === 'office' ? [pin, null] : [pin];
  }

  public async createJoinCode(auth: IAuthKeyPayload, input: AddJoinCodeType): Promise<JoinCodeRow> {
    // A turf-scoped code belongs to the TURF's campaign, whatever the client sent: the client's
    // value is its currently selected context, and filing the code under that minted duplicate
    // live codes per turf across contexts and attached redeeming volunteers to a campaign that
    // does not own the turf (REVIEW7 E4). This also validates the turf is the tenant's own.
    let campaignId = emptyToNull(input.campaign_id);
    const turfId = emptyToNull(input.turf_id);
    if (turfId) {
      const turf = await this.relatedRepo.findTurfCampaign(auth.tenant_id, turfId);
      if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
      campaignId = turf.campaign_id != null ? String(turf.campaign_id) : null;
      const scopes = await this.joinCodeScopes(auth.tenant_id);
      if (scopes !== null && !scopes.includes(campaignId))
        throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
    } else {
      // An editor's link is always for the campaign they are assigned to, also when they named none.
      campaignId = pinnedCampaignId() ?? campaignId;
    }
    // Its links take nobody new, so a new poster would only turn people away.
    if (await this.lookups.campaignClosed(auth.tenant_id, campaignId)) {
      throw new BadRequestError(
        'This campaign is archived, so it takes no new volunteers. Unarchive it to make a link.',
      );
    }
    const { id } = await this.joinCodesRepo.createCode({
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
      turf_id: turfId,
      label: input.label ?? null,
      expires_at: toDateOrNull(input.expires_at),
      user_id: auth.user_id,
    });
    await this.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'create',
      entity: 'campaign_join_codes',
      entity_id: id,
      metadata: { action: 'join_code_created', turf_id: emptyToNull(input.turf_id), message: 'Created a join code' },
    });
    return this.requireJoinCodeRow(auth, id);
  }

  public async updateJoinCode(auth: IAuthKeyPayload, id: string, input: UpdateJoinCodeType): Promise<JoinCodeRow> {
    const existing = await this.requireJoinCode(auth, id);
    await this.joinCodesRepo.setDetails({
      tenant_id: auth.tenant_id,
      id,
      label: input.label ?? existing.label,
      expires_at: input.expires_at === undefined ? existing.expires_at : toDateOrNull(input.expires_at),
      user_id: auth.user_id,
    });
    if (input.status && input.status !== existing.status) {
      await this.joinCodesRepo.setStatus({
        tenant_id: auth.tenant_id,
        id,
        status: input.status,
        user_id: auth.user_id,
      });
    }
    return this.requireJoinCodeRow(auth, id);
  }

  /**
   * "Allow 100 more": raise a link's limit by one step, up to 500.
   *
   * Only happens if the limit is still the one the admin saw, so a double click, or two admins
   * answering the same notification, raises it once.
   */
  public async raiseJoinCodeLimit(auth: IAuthKeyPayload, input: RaiseJoinCodeLimitType): Promise<JoinCodeRow> {
    const existing = await this.requireJoinCode(auth, input.id);
    if (existing.status !== 'active') throw new BadRequestError('This link is turned off. Create a new one.');

    await this.joinCodesRepo.transaction().execute(async (trx) => {
      const raised = await this.joinCodesRepo.raiseLimit(
        { tenant_id: auth.tenant_id, id: input.id, current_limit: input.current_limit, user_id: auth.user_id },
        trx,
      );
      if (raised === null) {
        const now = await this.joinCodesRepo.findById({ tenant_id: auth.tenant_id, id: input.id }, trx);
        if (now && now.max_uses === input.current_limit && now.max_uses >= JOIN_LINK_MAX_LIMIT) {
          throw new BadRequestError(
            `${JOIN_LINK_MAX_LIMIT} volunteers is the maximum for one link. Create another link.`,
          );
        }
        throw new ConflictError(
          `Someone already changed this link. Its limit is now ${now?.max_uses ?? existing.max_uses}.`,
        );
      }
      await this.activityRepo.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'campaign_join_codes',
          entity_id: input.id,
          metadata: {
            action: 'join_code_limit_raised',
            previous_limit: input.current_limit,
            limit: raised,
            message: `Raised a join link's limit from ${input.current_limit} to ${raised} volunteers`,
          },
        },
        trx,
      );
    });
    return this.requireJoinCodeRow(auth, input.id);
  }

  /**
   * Retire a code and mint its replacement with the same name and expiry, and the starting limit.
   *
   * Destructive in a way that is invisible from the CRM: any poster, flyer or screenshot
   * carrying the old code stops working the moment this returns. The confirm dialog on
   * the button is what makes that visible — see the Volunteer access page.
   */
  public async rotateJoinCode(auth: IAuthKeyPayload, id: string): Promise<JoinCodeRow> {
    const existing = await this.requireJoinCode(auth, id);

    const created = await this.joinCodesRepo.transaction().execute(async (trx) => {
      await this.joinCodesRepo.setStatus(
        { tenant_id: auth.tenant_id, id, status: 'revoked', user_id: auth.user_id },
        trx,
      );
      // The poster and the phone link that was texted alongside it have to die together —
      // otherwise the printed code stops working while the credential handed out with it
      // keeps approving people.
      await this.organizerTokensRepo.revokeForJoinCode({ tenant_id: auth.tenant_id, join_code_id: id }, trx);
      return this.joinCodesRepo.createCode(
        {
          tenant_id: auth.tenant_id,
          campaign_id: existing.campaign_id,
          turf_id: existing.turf_id,
          label: existing.label,
          expires_at: existing.expires_at,
          user_id: auth.user_id,
        },
        trx,
      );
    });

    await this.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'campaign_join_codes',
      entity_id: created.id,
      metadata: { action: 'join_code_rotated', replaced_id: id, message: 'Rotated a join code' },
    });
    return this.requireJoinCodeRow(auth, created.id);
  }

  public async revokeJoinCode(auth: IAuthKeyPayload, id: string): Promise<void> {
    await this.requireJoinCode(auth, id);
    await this.joinCodesRepo.transaction().execute(async (trx) => {
      await this.joinCodesRepo.setStatus(
        { tenant_id: auth.tenant_id, id, status: 'revoked', user_id: auth.user_id },
        trx,
      );
      await this.organizerTokensRepo.revokeForJoinCode({ tenant_id: auth.tenant_id, join_code_id: id }, trx);
    });
    await this.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'campaign_join_codes',
      entity_id: id,
      metadata: { action: 'join_code_revoked', message: 'Revoked a join code' },
    });
  }

  /**
   * The QR bitmap for a code.
   *
   * Returns the module matrix, never an image: the client draws one `<svg>` from it, so
   * nothing renders a binary here, nothing is cached as a file, and the QR scales to a
   * projector without going fuzzy.
   */
  public async joinCodeQr(auth: IAuthKeyPayload, id: string): Promise<JoinCodeQr> {
    const existing = await this.requireJoinCode(auth, id);
    const url = joinUrl(existing.code);
    return { code: existing.code, url, matrix: qrMatrix(url) };
  }

  /**
   * "Send to my phone" — text the caller the organizer link for this code.
   *
   * To *themselves*, never to a number they type: this mints a credential that can approve
   * volunteers, and a free-text destination would turn one admin's session into a way to
   * hand that credential to anyone. The only destination is the mobile already on their own
   * profile.
   *
   * No mobile on file returns `no_mobile` rather than throwing. The admin did nothing wrong,
   * and the useful answer is "add one in Personal settings", which is a sentence on the
   * screen and not a red toast (§3).
   */
  public async sendJoinCodeToPhone(auth: IAuthKeyPayload, id: string): Promise<JoinCodePhoneSendResult> {
    // Durable (Postgres-backed) limiter: this guards a paid Twilio send, so the ceiling must
    // survive deploys and hold across replicas — same rule as verifyStart above.
    await checkDurableRateLimit(
      `companion-organizer-send:${auth.user_id}`,
      ORGANIZER_SEND_LIMIT,
      ORGANIZER_SEND_WINDOW_MS,
    );

    const code = await this.requireJoinCode(auth, id);
    if (code.status !== 'active') throw new BadRequestError('That code has been revoked. Create a new one first.');

    const profile = await this.relatedRepo.findProfileMobile(auth.tenant_id, auth.user_id);
    const to = textableNumber(profile?.mobile ?? null);
    if (!to) return { status: 'no_mobile' };

    const token = generateToken();
    const orgName = await publicOrgName(auth.tenant_id);
    const label = (await this.lookups.joinCodeLabel(code)) ?? orgName;

    await this.volunteersRepo.transaction().execute(async (trx) => {
      await this.organizerTokensRepo.create(
        {
          tenant_id: auth.tenant_id,
          join_code_id: id,
          admin_user_id: auth.user_id,
          token,
          expires_at: new Date(Date.now() + ORGANIZER_TOKEN_TTL_MS),
        },
        trx,
      );
      const text = await this.smsService.enqueueSms(
        {
          to,
          body: `${orgName}: sign-up page for ${label}. ${env.companionUrl}/o/${token}`,
          tenant_id: auth.tenant_id,
        },
        trx,
      );
      if (text.status === 'limit') throw new TooManyRequestsError(smsLimitMessage(text));
      // Also undoes the new link, which nobody would receive.
      if (text.status === 'withheld') {
        throw new BadRequestError(text.reason === 'suspended' ? SUSPENDED_NO_TEXTS : DEMO_NO_TEXTS);
      }
    });

    await this.activityRepo.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'campaign_join_codes',
      entity_id: id,
      metadata: { action: 'join_code_sent_to_phone', message: 'Texted themselves the organizer link' },
    });
    return { status: 'sent', masked: maskPhone(to) };
  }

  /** A code this caller may work with: in their workspace and, if they are limited to one, campaign. */
  private async requireJoinCode(auth: IAuthKeyPayload, id: string): Promise<ResolvedJoinCode> {
    const code = await this.joinCodesRepo.findById({ tenant_id: auth.tenant_id, id });
    const scopes = await this.joinCodeScopes(auth.tenant_id);
    // An event's check-in link is managed on the event's page only. Replacing it here would make a
    // code without an event, which is a general link into the campaign.
    if (!code || code.event_id !== null || (scopes !== null && !scopes.includes(code.campaign_id))) {
      throw new NotFoundError('We couldn’t find that join link.');
    }
    return code;
  }

  /** Re-read a code as the admin list shows it, so create/update/rotate all answer the same shape. */
  private async requireJoinCodeRow(auth: IAuthKeyPayload, id: string): Promise<JoinCodeRow> {
    const code = await this.joinCodesRepo.findById({ tenant_id: auth.tenant_id, id });
    if (!code) throw new NotFoundError('We couldn’t find that join link.');
    const rows = await this.getJoinCodes(auth, code.campaign_id);
    const row = rows.find((r) => r.id === id);
    if (!row) throw new NotFoundError('We couldn’t find that join link.');
    return row;
  }
}
