import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

import {
  CheckinOpObj,
  CheckinResultsEnvelopeObj,
  type CheckinOpAck,
  type CheckinOpType,
} from '../../../../../../../libs/common/src';
import { httpStatusOf, publicMessageOf } from '../../../lib/public-route-errors';
import { isRateLimitedCountingAccepted } from '../../../lib/rate-limiter';
import { EventCheckinService, type ResolveCheckinAccess } from '../services/event-checkin.service';

/**
 * Event check-in for the volunteer companion (`/c/:code` in apps/companion).
 *
 * Two credentials on every request: the CODE in the path names one event, and the
 * X-Companion-Session header proves who is asking: a verified device of a volunteer an admin
 * approved. `resolveAccess` checks both; the volunteer access layer provides it when the routes are
 * registered (`app/routes.ts`), because this module may not import that one.
 */
export interface CheckinRouteOptions {
  resolveAccess: ResolveCheckinAccess;
}

const RATE_WINDOW_MS = 60_000;
/** Everyone at one venue shares an address. Each device also has its own limit, checked with its session. */
const RATE_MAX_PER_ADDRESS = 600;

function rateLimited(ip: string): boolean {
  return isRateLimitedCountingAccepted(`checkin-public:${ip}`, RATE_MAX_PER_ADDRESS, RATE_WINDOW_MS);
}

function sessionTokenOf(req: FastifyRequest): string | null {
  const header = req.headers['x-companion-session'];
  return typeof header === 'string' && header.trim() ? header.trim() : null;
}

const INVALID_OP_REASON = 'This check-in is not in a form pplCRM can save.';

/** Plain reasons for the fields a volunteer can get wrong. Never the validator's own message. */
const INVALID_OP_FIELD_REASONS: Readonly<Record<string, string>> = {
  type: 'This kind of change is not one this version of pplCRM can save.',
  recorded_at: 'The time this was recorded cannot be read.',
  registration_id: 'The guest cannot be identified.',
  first_name: 'Enter a first name of up to 100 characters.',
  last_name: 'The last name is too long.',
  email: 'Enter a complete email address, or leave it empty.',
  mobile: 'The mobile number is too long.',
  ticket_type_id: 'The ticket type cannot be identified.',
};

function failingFieldOf(path: readonly PropertyKey[]): string | null {
  const field = path[0] === 'payload' ? path[1] : path[0];
  return typeof field === 'string' ? field : null;
}

interface ParsedResultsBody {
  valid: CheckinOpType[];
  /** Put the service's answers for `valid` back among the refusals, in the order the changes arrived. */
  mergeAcks: (applied: readonly CheckinOpAck[]) => CheckinOpAck[];
}

/**
 * Check a results body one change at a time. Null only when the request as a whole is malformed.
 * A change that fails becomes a `rejected` answer and the others go on, so one bad change never
 * holds the rest back.
 */
function parseResultsBody(body: unknown): ParsedResultsBody | null {
  const envelope = CheckinResultsEnvelopeObj.safeParse(body);
  if (!envelope.success) return null;

  const valid: CheckinOpType[] = [];
  const slots: (CheckinOpAck | null)[] = [];
  for (const raw of envelope.data.ops) {
    const parsed = CheckinOpObj.safeParse(raw);
    if (parsed.success) {
      valid.push(parsed.data);
      slots.push(null);
      continue;
    }
    const first = parsed.error.issues[0];
    const field = first ? failingFieldOf(first.path) : null;
    slots.push({
      op_id: raw.op_id,
      status: 'rejected',
      error: (field != null ? INVALID_OP_FIELD_REASONS[field] : undefined) ?? INVALID_OP_REASON,
    });
  }

  const mergeAcks = (applied: readonly CheckinOpAck[]): CheckinOpAck[] => {
    // An answer is matched by its id: the service leaves out a change that failed on our side.
    const byId = new Map(applied.map((ack) => [ack.op_id, ack]));
    const merged: CheckinOpAck[] = [];
    let next = 0;
    for (const slot of slots) {
      const ack = slot ?? byId.get(valid[next++]?.op_id ?? '');
      if (ack) merged.push(ack);
    }
    return merged;
  };
  return { valid, mergeAcks };
}

const checkinPublicRoute: FastifyPluginCallback<CheckinRouteOptions> = (fastify, opts, done) => {
  const service = new EventCheckinService(opts.resolveAccess);

  // The event and its guest list: names, ticket types, arrived or not.
  fastify.get('/:code', async (req: FastifyRequest, reply: FastifyReply) => {
    const { code } = req.params as { code: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      return reply.status(200).send(await service.getGuestList(String(code), sessionTokenOf(req)));
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply
        .status(httpStatusOf(err))
        .send({ error: publicMessageOf(err, 'We couldn’t load the guest list. Try again.') });
    }
  });

  // Check-ins, undos and walk-ins. The phone's queue is sent here, also long after it was recorded.
  fastify.post('/:code/results', async (req: FastifyRequest, reply: FastifyReply) => {
    const { code } = req.params as { code: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = parseResultsBody(req.body);
    if (!parsed) return reply.status(400).send({ error: 'Invalid check-in payload.' });
    try {
      // Called even when no change passed the check: a caller without access must get that answer.
      const result = await service.postResults(String(code), sessionTokenOf(req), parsed.valid);
      return reply.status(200).send({ acks: parsed.mergeAcks(result.acks) });
    } catch (err: unknown) {
      fastify.log.error(err);
      return reply
        .status(httpStatusOf(err))
        .send({ error: publicMessageOf(err, 'We couldn’t save these check-ins. Try again.') });
    }
  });

  done();
};

export default checkinPublicRoute;
