import { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import type { Transaction } from 'kysely';

import {
  STALL_CLOCK_AHEAD_MS,
  STALL_ENTRY_MAX_AGE_DAYS,
  STALL_GRACE_DAYS,
  STALL_ENTRIES_PER_DEVICE_PER_HOUR,
  STALL_ENTRIES_PER_LINK_PER_DAY,
  StallEntryObj,
  type StallAck,
  type StallConfig,
  type StallEntryType,
  type StallLinkState,
  type StallReviewReason,
  type StallUploadEnvelopeType,
  type StallUploadResult,
} from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError, NotFoundError, TooManyRequestsError, UnauthorizedError } from '../../../errors/app-errors';
import { consumeRateLimit, peekRateLimit } from '../../../lib/durable-rate-limiter';
import { hasPlanFeature } from '../../../lib/plan-gate';
import { EntryAlreadyAppliedError } from '../../../lib/stall-origin';
import { publicClientMessageOf } from '../../../lib/public-route-errors';
import { publicOrgName, resolveTenantById } from '../../../lib/public-tenant';
import { bindRequestTenant } from '../../../lib/tenant-context';
import { hashToken } from '../../../lib/token-hash';
import { logger } from '../../../logger';
import type {
  StallFormsPort,
  StallJoinCodesPort,
  StallNotificationsPort,
  StallSessionsPort,
  StallVolunteersPort,
} from '../ports';
import type { StallForm, StallLink, StallRepo } from '../repositories/stall.repo';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const GRACE_MS = STALL_GRACE_DAYS * DAY_MS;
const ENTRY_MAX_AGE_MS = STALL_ENTRY_MAX_AGE_DAYS * DAY_MS;

const HTTP_SERVER_ERROR_MIN = 500;
const HTTP_TOO_MANY_REQUESTS = 429;

/** One message for every link the tablet may not use, so the endpoint does not say which codes exist. */
const LINK_REFUSAL = 'This sign-up sheet link is not active. Ask your organizer for a new one.';
const VERIFY_FIRST = 'Verify this device first.';
const WAITING_FOR_APPROVAL = 'Waiting for your organizer to approve you.';
const TOO_MANY_UPLOADS = 'This tablet has uploaded a lot in a short time. It will try again by itself.';

const REASON_ACCESS_ENDED = 'The volunteer’s access ended before the tablet uploaded this entry.';
const REASON_LINK_REVOKED = 'This entry was made after the sign-up sheet link was turned off.';
const REASON_FORM_NOT_PUBLISHED = 'The form was not published when the tablet uploaded this entry.';
const REASON_REFUSED_FALLBACK = 'The form did not accept this entry.';

/** Why an entry that fails `StallEntryObj` is refused, by the part of it that failed. */
const INVALID_ENTRY_REASONS: Readonly<Record<string, string>> = {
  answers: 'An answer of this entry is longer than a form accepts, or it has too many answers.',
  submitted_at: 'This entry has no valid time.',
};
const INVALID_ENTRY_REASON = 'This entry is not in a form the server can read.';

/** One of the two counts of uploaded entries. */
interface EntryLimit {
  key: string;
  max: number;
  windowMs: number;
}

export interface StallDeviceDeps {
  repo: StallRepo;
  joinCodesRepo: StallJoinCodesPort;
  sessionsRepo: StallSessionsPort;
  volunteersRepo: StallVolunteersPort;
  notificationsRepo: StallNotificationsPort;
  webForms: StallFormsPort;
}

/** The tablet that is asking, as far as the server could tell. */
interface StallDevice {
  session_id: string;
  volunteer_id: string;
  volunteer_person_id: string;
  approved: boolean;
  /** When this device's access ended: its session was ended or ran out, or the volunteer was removed. */
  ended_at: Date | null;
}

interface StallContext {
  link: StallLink;
  form: StallForm;
  device: StallDevice;
  now: Date;
}

/** The HTTP status an error of the submission logic stands for. */
function statusOf(err: unknown): number {
  if (err instanceof TRPCError) return getHTTPStatusCodeFromError(err);
  if (typeof err === 'object' && err !== null) {
    const { status, statusCode } = err as { status?: unknown; statusCode?: unknown };
    const candidate = statusCode ?? status;
    if (typeof candidate === 'number') return candidate;
  }
  return HTTP_SERVER_ERROR_MIN;
}

/** Whether the form refused the entry for what it contains, as opposed to a failure that may pass. */
function isRefusal(err: unknown): boolean {
  const status = statusOf(err);
  return status < HTTP_SERVER_ERROR_MIN && status !== HTTP_TOO_MANY_REQUESTS;
}

/** The answer for one entry: what became of it, and for an entry that cannot be read, why. */
type EntryOutcome = Pick<StallAck, 'status' | 'reason'>;

/**
 * Counts `entries` uploaded entries against each limit, or refuses them all. The limits are checked
 * before anything is counted, so a batch that is refused uses up none of what is left: the tablet
 * sends it again later. The shared limiter counts one at a time, so each entry is one call.
 */
async function countUploadedEntries(entries: number, limits: readonly EntryLimit[]): Promise<void> {
  if (entries === 0) return;
  for (const limit of limits) {
    const counted = await peekRateLimit(limit.key, limit.windowMs);
    if (counted + entries > limit.max) throw new TooManyRequestsError(TOO_MANY_UPLOADS);
  }
  for (const limit of limits) {
    for (let entry = 0; entry < entries; entry++) await consumeRateLimit(limit.key, limit.max, limit.windowMs);
  }
}

/**
 * The time the person submitted, as the tablet says. A tablet's clock can be wrong, so a time in the
 * future becomes now, and a time older than any tablet can hold an entry becomes that oldest time.
 */
export function entryTime(submittedAt: string, now: Date): Date {
  const claimed = new Date(submittedAt);
  if (Number.isNaN(claimed.getTime()) || claimed.getTime() > now.getTime() + STALL_CLOCK_AHEAD_MS) return now;
  const oldest = new Date(now.getTime() - ENTRY_MAX_AGE_MS);
  return claimed < oldest ? oldest : claimed;
}

/**
 * The tablet side of sign-up sheet mode: the form a stall link shows, and the upload of the entries a
 * tablet holds. The volunteer's device session is the credential; there is no bot check.
 *
 * An entry becomes a form response through `submitFormPublic`, the same code a web submission runs.
 * This service only decides whether the entry may run through it, and what happens when it may not.
 */
export class StallDeviceService {
  constructor(private readonly deps: StallDeviceDeps) {}

  /** GET /api/stall/:code — what the tablet shows. Needs an approved volunteer's live session. */
  public async getConfig(code: string, sessionToken: string | null): Promise<StallConfig> {
    const { link, form } = await this.resolveLink(code);
    const device = await this.resolveDevice(sessionToken, link.tenant_id);
    if (device.ended_at) throw new UnauthorizedError(VERIFY_FIRST);
    if (!device.approved) throw new ForbiddenError(WAITING_FOR_APPROVAL);

    const orgName = await publicOrgName(link.tenant_id);
    if ((await this.linkState(link, form)) === 'closed') return { link: 'closed', org_name: orgName, form: null };
    const page = await this.deps.webForms.getPublicFormBySlug(form.slug, link.tenant_id);
    if (page.status !== 'open') return { link: 'closed', org_name: orgName, form: null };
    const { name, description, submit_label, thanks_title, thanks_body, fields } = page.form;
    return {
      link: 'open',
      org_name: orgName,
      form: { name, description, submit_label, thanks_title, thanks_body, fields },
    };
  }

  /**
   * POST /api/stall/:code/entries — the tablet hands over entries it holds and says how many remain.
   *
   * Every entry is answered by its own id. The tablet deletes an entry only for `accepted`,
   * `duplicate` and `review`: in all three the server has it. A whole-request refusal (401, 403, 404,
   * 429) leaves everything on the tablet.
   *
   * `body` has passed the envelope check only. Each entry is checked by itself here, and one that
   * fails is answered `refused` with the reason while the others of the request are saved.
   */
  public async upload(
    code: string,
    sessionToken: string | null,
    body: StallUploadEnvelopeType,
  ): Promise<StallUploadResult> {
    const { link, form } = await this.resolveLink(code);
    const device = await this.resolveDevice(sessionToken, link.tenant_id);
    const now = new Date();
    if (device.ended_at) {
      // After the days of grace the tablet keeps what it holds and tells the volunteer.
      if (now.getTime() - device.ended_at.getTime() > GRACE_MS) throw new UnauthorizedError(VERIFY_FIRST);
    } else if (!device.approved) {
      throw new ForbiddenError(WAITING_FOR_APPROVAL);
    }

    // Entries, not requests: a tablet with a connection sends each entry in a request of its own.
    await countUploadedEntries(body.entries.length, [
      {
        key: `stall-entries:device:${link.tenant_id}:${device.session_id}`,
        max: STALL_ENTRIES_PER_DEVICE_PER_HOUR,
        windowMs: HOUR_MS,
      },
      { key: `stall-entries:link:${link.tenant_id}:${link.id}`, max: STALL_ENTRIES_PER_LINK_PER_DAY, windowMs: DAY_MS },
    ]);

    await this.deps.repo.reportWaiting({
      tenant_id: link.tenant_id,
      stall_link_id: link.id,
      session_id: device.session_id,
      waiting: body.waiting,
    });

    const context: StallContext = { link, form, device, now };
    const heldBefore = device.ended_at
      ? await this.deps.repo.countPendingReview({ tenant_id: link.tenant_id, stall_link_id: link.id })
      : 0;
    const acks: StallAck[] = [];
    // One after the other: two entries of one person in the same batch must not race for the person row.
    for (const raw of body.entries) acks.push({ op_id: raw.op_id, ...(await this.applyRawEntry(context, raw)) });

    const held = acks.filter((ack) => ack.status === 'review').length;
    if (device.ended_at && held > 0 && heldBefore === 0) await this.tellAdminsOfHeldEntries(context, held);

    return { acks, link: device.ended_at ? 'closed' : await this.linkState(link, form) };
  }

  /**
   * Checks one entry by itself before anything is done with it. One that fails is `refused`: the
   * tablet keeps it and shows the volunteer that it was not taken, and goes on with the others.
   */
  private async applyRawEntry(
    context: StallContext,
    raw: StallUploadEnvelopeType['entries'][number],
  ): Promise<EntryOutcome> {
    const parsed = StallEntryObj.safeParse(raw);
    if (parsed.success) return { status: await this.applyEntry(context, parsed.data) };
    const failed = parsed.error.issues[0]?.path[0];
    const reason = (typeof failed === 'string' ? INVALID_ENTRY_REASONS[failed] : undefined) ?? INVALID_ENTRY_REASON;
    return { status: 'refused', reason };
  }

  /** What becomes of one entry. Never throws: a failure is `retry`, and the tablet keeps the entry. */
  private async applyEntry(context: StallContext, entry: StallEntryType): Promise<StallAck['status']> {
    const { link, form, device, now } = context;
    const submittedAt = entryTime(entry.submitted_at, now);
    try {
      if (device.ended_at)
        return await this.holdForReview(context, entry, submittedAt, 'access_ended', REASON_ACCESS_ENDED);
      if (link.revoked_at) {
        if (now.getTime() - link.revoked_at.getTime() > GRACE_MS) return 'refused';
        if (submittedAt > link.revoked_at) {
          return await this.holdForReview(context, entry, submittedAt, 'link_revoked', REASON_LINK_REVOKED);
        }
      }
      if (form.status !== 'published') {
        return await this.holdForReview(context, entry, submittedAt, 'rejected', REASON_FORM_NOT_PUBLISHED);
      }
      return await this.submit(context, entry, submittedAt);
    } catch (err: unknown) {
      logger.error({ err, tenantId: link.tenant_id, stallLinkId: link.id }, 'Failed to save a stall entry');
      return 'retry';
    }
  }

  /** Runs the entry through the public form submission. A refusal by the form is held for staff. */
  private async submit(context: StallContext, entry: StallEntryType, submittedAt: Date): Promise<StallAck['status']> {
    const { link, form, device } = context;
    const tenant = await resolveTenantById(link.tenant_id);
    if (!tenant) throw new NotFoundError(LINK_REFUSAL);
    try {
      await this.deps.webForms.submitFormPublic(tenant, form.slug, entry.answers, '', {
        fromSignUpSheet: true,
        skipBotCheck: true,
        origin: {
          submittedAt,
          stallLinkId: link.id,
          sessionId: device.session_id,
          volunteerPersonId: device.volunteer_person_id,
          claim: (trx: Transaction<Models>) =>
            this.deps.repo.claimOp(trx, { tenant_id: link.tenant_id, op_id: entry.op_id }),
        },
      });
      return 'accepted';
    } catch (err: unknown) {
      if (err instanceof EntryAlreadyAppliedError) return 'duplicate';
      if (!isRefusal(err)) throw err;
      return this.holdForReview(
        context,
        entry,
        submittedAt,
        'rejected',
        publicClientMessageOf(err, REASON_REFUSED_FALLBACK),
      );
    }
  }

  /** Stores the entry for a staff decision. The same ledger row as a submission makes a retry do nothing. */
  private async holdForReview(
    context: StallContext,
    entry: StallEntryType,
    submittedAt: Date,
    reasonCode: StallReviewReason,
    reason: string,
  ): Promise<StallAck['status']> {
    const { link, form, device } = context;
    return this.deps.repo.transaction().execute(async (trx) => {
      const claimed = await this.deps.repo.claimOp(trx, { tenant_id: link.tenant_id, op_id: entry.op_id });
      if (!claimed) return 'duplicate';
      await this.deps.repo.insertReview(trx, {
        tenant_id: link.tenant_id,
        stall_link_id: link.id,
        form_id: form.id,
        op_id: entry.op_id,
        answers: entry.answers,
        submitted_at: submittedAt,
        reason_code: reasonCode,
        reason,
        session_id: device.session_id,
        volunteer_person_id: device.volunteer_person_id,
      });
      return 'review';
    });
  }

  /**
   * A bell entry for every admin and owner, once per link while it has entries waiting: entries of a
   * volunteer whose access ended are not in the form's responses until someone accepts them. A
   * failure here must not undo the upload.
   */
  private async tellAdminsOfHeldEntries(context: StallContext, held: number): Promise<void> {
    const { link, form } = context;
    try {
      await this.deps.repo.transaction().execute(async (trx) => {
        const admins = await this.deps.repo.findActiveAdminIds(trx, link.tenant_id);
        for (const admin of admins) {
          await this.deps.notificationsRepo.pushNotification(
            {
              tenant_id: link.tenant_id,
              user_id: admin,
              title: 'Sign-up sheet entries need review',
              message:
                held === 1
                  ? `A tablet uploaded 1 entry for "${form.name}" after its volunteer’s access ended. Accept or discard it.`
                  : `A tablet uploaded ${held} entries for "${form.name}" after its volunteer’s access ended. Accept or discard them.`,
              type: 'stall_entries_held',
              link: `/forms/${form.id}`,
            },
            trx,
          );
        }
      });
    } catch (err: unknown) {
      logger.error({ err, tenantId: link.tenant_id }, 'Failed to tell admins about held stall entries');
    }
  }

  /** Whether the link takes new entries now. */
  private async linkState(link: StallLink, form: StallForm): Promise<StallLinkState> {
    if (link.revoked_at || form.status !== 'published') return 'closed';
    const db = this.deps.repo.db;
    if (!(await hasPlanFeature(db, link.tenant_id, 'companions'))) return 'closed';
    const closed = await this.deps.webForms.isClosedToVisitors({
      tenant_id: link.tenant_id,
      campaign_id: form.campaign_id ?? '',
    });
    return closed ? 'closed' : 'open';
  }

  private async resolveLink(code: string): Promise<{ link: StallLink; form: StallForm }> {
    const joinCode = await this.deps.joinCodesRepo.resolveByCode(code);
    if (!joinCode) throw new NotFoundError(LINK_REFUSAL);
    bindRequestTenant(joinCode.tenant_id);
    const link = await this.deps.repo.findByJoinCode({ tenant_id: joinCode.tenant_id, join_code_id: joinCode.id });
    if (!link) throw new NotFoundError(LINK_REFUSAL);
    const form = await this.deps.repo.findForm({ tenant_id: link.tenant_id, form_id: link.form_id });
    if (!form) throw new NotFoundError(LINK_REFUSAL);
    return { link, form };
  }

  /**
   * Who holds the tablet. Unlike the guard of the other companion endpoints this also recognises a
   * session that has ended, because such a tablet may still hold entries: the caller decides what an
   * ended device may do. Unknown session, or one of another workspace: 401.
   */
  private async resolveDevice(sessionToken: string | null, tenantId: string): Promise<StallDevice> {
    if (!sessionToken) throw new UnauthorizedError(VERIFY_FIRST);
    const session = await this.deps.sessionsRepo.findByTokenHash(hashToken(sessionToken));
    if (!session || session.tenant_id !== tenantId) throw new UnauthorizedError(VERIFY_FIRST);
    const volunteer = await this.deps.volunteersRepo.findById({ tenant_id: tenantId, id: session.volunteer_id });
    if (!volunteer) throw new UnauthorizedError(VERIFY_FIRST);

    const now = new Date();
    let endedAt = session.revoked_at;
    if (!endedAt && session.expires_at < now) endedAt = session.expires_at;
    // Removing a volunteer ends their sessions in the same step; this covers a row that step missed.
    if (!endedAt && volunteer.status === 'revoked') endedAt = now;
    return {
      session_id: session.id,
      volunteer_id: volunteer.id,
      volunteer_person_id: volunteer.person_id,
      approved: volunteer.status === 'approved',
      ended_at: endedAt,
    };
  }
}
