import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

import {
  CompanionClaimSegmentObj,
  CompanionLocationPingObj,
  CompanionOpObj,
  CompanionResultsEnvelopeObj,
  type CompanionOpAck,
  type CompanionOpType,
} from '../../../../../../../libs/common/src';
import { CanvassingController } from '../controller';
import { isRateLimitedCountingAccepted } from '../../../lib/rate-limiter';
import { publicMessageOf as messageOf } from '../../../lib/public-route-errors';

/**
 * Public Canvass Companion API (§13.4 / COMPANION-APPS-PLAN.md §5 B3) — the
 * volunteer-facing surface behind the companion access layer.
 *
 * Two credentials on every data request: the assignment TOKEN (in the path)
 * scopes WHAT may be touched — one turf, its doors, nothing else — and the
 * X-Companion-Session header proves WHO is touching it (a verified, admin-
 * approved device; see modules/companion-access). The token resolves the
 * tenant, exactly like the tokenised-access model of the public form pages;
 * every read/write is then scoped to the resolved tenant + turf inside the
 * controller.
 */

const controller = new CanvassingController();

const RATE_WINDOW_MS = 60_000;
/**
 * Everyone at a launch on one venue's wifi shares an address. A phone with its turf open sends about
 * two requests a minute, plus those that open a turf and send results, so this fits well over 100
 * phones. One phone has its own, lower limit, which CompanionSessionService checks with its session.
 */
const RATE_MAX_PER_ADDRESS = 600;
/** Refused requests are not counted: with too many phones on one address, only the excess is refused. */
function rateLimited(ip: string): boolean {
  return isRateLimitedCountingAccepted(`canvass-public:${ip}`, RATE_MAX_PER_ADDRESS, RATE_WINDOW_MS);
}

/** Narrow an unknown thrown value to an HTTP status without leaking internals. */
function statusOf(err: unknown): number {
  if (err && typeof err === 'object') {
    const candidate =
      (err as { status?: unknown; statusCode?: unknown }).status ??
      (err as { status?: unknown; statusCode?: unknown }).statusCode;
    if (typeof candidate === 'number') return candidate;
  }
  return 500;
}

function sessionTokenOf(req: FastifyRequest): string | null {
  const header = req.headers['x-companion-session'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  return null;
}

/** What the volunteer is told about an op that failed validation, when no field-specific reason fits. */
const INVALID_OP_REASON = 'This result is not in a form pplCRM can save.';

/**
 * Plain reasons for the op fields a volunteer can actually get wrong, keyed by the field's name.
 *
 * Deliberately a fixed list written here, never the validator's own message: that message names
 * schema internals ("expected string, received undefined"), and this text is shown on a phone
 * to a volunteer who is not signed in to the CRM.
 */
const INVALID_OP_FIELD_REASONS: Readonly<Record<string, string>> = {
  type: 'This kind of result is not one this version of pplCRM can save.',
  recorded_at: 'The time this result was recorded cannot be read.',
  household_id: 'The door this result was recorded at cannot be identified.',
  person_id: 'The person this result was recorded for cannot be identified.',
  notes: 'The note is too long.',
  note: 'The note is too long.',
  contact_email: 'The email address is not one pplCRM can accept.',
  contact_phone: 'The phone number is too long.',
  issues: 'One of the issues picked is not valid, or too many were picked.',
  name: 'The name is missing or too long.',
  reason: 'The reason is missing or too long.',
};

/** The first failing field of an op, as a field name: `['payload', 'notes']` reads as `notes`. */
function failingFieldOf(path: readonly PropertyKey[]): string | null {
  const field = path[0] === 'payload' ? path[1] : path[0];
  return typeof field === 'string' ? field : null;
}

/** A results body split into the ops the controller may apply and the ones refused up front. */
interface ParsedResultsBody {
  /** Ops that passed validation, in the order they arrived. */
  valid: CompanionOpType[];
  /** Fold the controller's acks for `valid` back in with the refusals, in the original order. */
  mergeAcks: (applied: readonly CompanionOpAck[]) => CompanionOpAck[];
  /** Per refused op: its id and which fields failed with which code — values are never logged. */
  refused: { op_id: string; issues: { path: string; code: string }[] }[];
}

/**
 * Validate a results body op by op.
 *
 * Returns null only when the request as a whole is malformed (not a list, empty, over the batch
 * cap, or an entry with no usable `op_id`), which stays a 400. Otherwise every op is validated
 * on its own: one that fails becomes a `rejected` ack — the same shape the controller already
 * answers a refused op with, and the phone already shows — and the rest go on to the controller.
 * Rejecting the whole body for one op kept every other door in that batch off the server and
 * had the phone re-send the same batch without end (REVIEW10 CMP-1).
 */
function parseResultsBody(body: unknown): ParsedResultsBody | null {
  const envelope = CompanionResultsEnvelopeObj.safeParse(body);
  if (!envelope.success) return null;

  const valid: CompanionOpType[] = [];
  const refused: ParsedResultsBody['refused'] = [];
  // One slot per op as sent: a refusal, or null where the controller's ack belongs.
  const slots: (CompanionOpAck | null)[] = [];
  for (const raw of envelope.data.ops) {
    const parsed = CompanionOpObj.safeParse(raw);
    if (parsed.success) {
      valid.push(parsed.data);
      slots.push(null);
      continue;
    }
    const issues = parsed.error.issues;
    const field = issues[0] ? failingFieldOf(issues[0].path) : null;
    slots.push({
      op_id: raw.op_id,
      status: 'rejected',
      error: (field != null ? INVALID_OP_FIELD_REASONS[field] : undefined) ?? INVALID_OP_REASON,
    });
    refused.push({ op_id: raw.op_id, issues: issues.map((i) => ({ path: i.path.join('.'), code: i.code })) });
  }

  const mergeAcks = (applied: readonly CompanionOpAck[]): CompanionOpAck[] => {
    let next = 0;
    const merged: CompanionOpAck[] = [];
    for (const slot of slots) {
      const ack = slot ?? applied[next++];
      if (ack) merged.push(ack);
    }
    return merged;
  };
  return { valid, mergeAcks, refused };
}

const canvassPublicRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  // The full spec-§3 turf payload for a verified companion device.
  fastify.get('/t/:token', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = req.params as { token: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      const turf = await controller.getCompanionTurf(String(token), sessionTokenOf(req));
      return reply.status(200).send(turf);
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t load this turf. Try again.') });
    }
  });

  // Batched, idempotent results sync — the offline queue drains through here.
  fastify.post('/t/:token/results', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = req.params as { token: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = parseResultsBody(req.body);
    if (!parsed) return reply.status(400).send({ error: 'Invalid results payload.' });
    try {
      // Called even when no op passed validation: the link and the session are checked in
      // there, and a caller who fails either must get that answer, not a list of refusals.
      const result = await controller.postCompanionResults(String(token), sessionTokenOf(req), parsed.valid);
      if (parsed.refused.length > 0) fastify.log.warn({ refused: parsed.refused }, 'companion ops refused');
      return reply.status(200).send({ acks: parsed.mergeAcks(result.acks) });
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply
        .status(statusOf(err))
        .send({ error: messageOf(err, 'We couldn’t record these results. Try again.') });
    }
  });

  // ---- session-first (no capability link) ----------------------------------
  // The link bootstraps the device; from there the session identifies the volunteer
  // and the turf id names the work. Turf tokens are hashed, so the turfs a volunteer
  // already holds can never be listed back to them as links — these routes are how
  // switching turfs is possible at all.

  // Which turfs this volunteer can walk, and (when roaming is allowed) claim.
  fastify.get('/my-turfs', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      return reply.status(200).send(await controller.getMyTurfs(sessionTokenOf(req)));
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t load your turfs. Try again.') });
    }
  });

  // Self-claim. Refused server-side when the volunteer may not roam — the picker
  // hiding the option is a courtesy, not the control.
  fastify.post('/claim', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const body = req.body as { turf_id?: unknown } | null;
    const turfId = body?.turf_id;
    if (typeof turfId !== 'string' || !turfId.trim()) {
      return reply.status(400).send({ error: 'Pick a turf to start on.' });
    }
    try {
      return reply.status(200).send(await controller.claimTurf(sessionTokenOf(req), turfId.trim()));
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t start on that turf. Try again.') });
    }
  });

  fastify.get('/turf/:turfId', async (req: FastifyRequest, reply: FastifyReply) => {
    const { turfId } = req.params as { turfId: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      const turf = await controller.getCompanionTurfBySession(sessionTokenOf(req), String(turfId));
      return reply.status(200).send(turf);
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t load this turf. Try again.') });
    }
  });

  // Advisory street claims — "I'm on Scott Blvd", so the rest of the group can split the
  // turf. Session-first only: every claiming device already holds a session, and there is
  // nothing here a capability link needs to reach. Nothing downstream treats a claim as
  // permission, so a failure here costs the group a label and never a knock.
  fastify.post('/turf/:turfId/segment', async (req: FastifyRequest, reply: FastifyReply) => {
    const { turfId } = req.params as { turfId: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionClaimSegmentObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid street.' });
    try {
      return reply.status(200).send(await controller.claimSegment(sessionTokenOf(req), String(turfId), parsed.data));
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t update your street. Try again.') });
    }
  });

  // One location broadcast while a shift is open — or {denied:true} when the browser
  // permission is off, so the live board can say "Location off". Fire-and-forget on the
  // client; a lost or duplicated ping costs one dot on a trail that is purged at midnight.
  fastify.post('/turf/:turfId/location', async (req: FastifyRequest, reply: FastifyReply) => {
    const { turfId } = req.params as { turfId: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionLocationPingObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid location payload.' });
    try {
      return reply
        .status(200)
        .send(await controller.postLocationPing(sessionTokenOf(req), String(turfId), parsed.data));
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply
        .status(statusOf(err))
        .send({ error: messageOf(err, 'We couldn’t record your location. Try again.') });
    }
  });

  // The volunteer tapped Finish. Called by the companion BEFORE it revokes the device
  // session, so the shift's end time is the tap, not a 30-minute timeout later.
  fastify.post('/shift/end', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      return reply.status(200).send(await controller.finishCompanionShift(sessionTokenOf(req)));
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t end your shift. Try again.') });
    }
  });

  fastify.post('/turf/:turfId/results', async (req: FastifyRequest, reply: FastifyReply) => {
    const { turfId } = req.params as { turfId: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = parseResultsBody(req.body);
    if (!parsed) return reply.status(400).send({ error: 'Invalid results payload.' });
    try {
      // Called even when no op passed validation — see the link-first handler above.
      const result = await controller.postCompanionResultsBySession(sessionTokenOf(req), String(turfId), parsed.valid);
      if (parsed.refused.length > 0) fastify.log.warn({ refused: parsed.refused }, 'companion ops refused');
      return reply.status(200).send({ acks: parsed.mergeAcks(result.acks) });
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply
        .status(statusOf(err))
        .send({ error: messageOf(err, 'We couldn’t record these results. Try again.') });
    }
  });

  done();
};

export default canvassPublicRoute;
