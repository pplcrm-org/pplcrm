import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

import {
  CompanionAccessQueryObj,
  CompanionApprovalDecisionObj,
  CompanionJoinAttachObj,
  CompanionJoinStartObj,
  CompanionOrganizerDecisionObj,
  CompanionVerifyConfirmObj,
  CompanionVerifyStartObj,
} from '../../../../../../../libs/common/src';
import { CompanionAccessController } from '../controller';
import { isRateLimitedCountingAccepted } from '../../../lib/rate-limiter';
import {
  PUBLIC_FAILURE_MESSAGE,
  httpStatusOf as statusOf,
  isLinkRefusal,
  publicMessageOf as messageOf,
} from '../../../lib/public-route-errors';

/**
 * Public companion access API (COMPANION-APPS-PLAN.md §4 A2) — the verify +
 * approve gate in front of both volunteer companions. No account: the
 * capability token names the assignment, and these endpoints establish WHO is
 * holding it. The device session they mint is carried on data requests via the
 * X-Companion-Session header.
 */

const controller = new CompanionAccessController();

// Per-IP fixed-window rate limit (same shape as deliveries-public.route.ts).
const RATE_WINDOW_MS = 60_000;
/**
 * Everyone at a launch on one venue's wifi shares an address, and each phone waiting for approval
 * asks for its status 3 times a minute. This fits about 100 phones. Sending and guessing codes have
 * their own, tighter limits in the controller.
 */
const RATE_MAX = 300;
/**
 * Refused requests are not counted, because a waiting phone keeps asking: with too many phones on one
 * address only the excess is refused. An address still gets no more than RATE_MAX answers a minute.
 */
function rateLimited(ip: string): boolean {
  return isRateLimitedCountingAccepted(`companion-public:${ip}`, RATE_MAX, RATE_WINDOW_MS);
}

/**
 * A link that was refused answers the uniform dead state, never why. A failure on our side says
 * nothing about the link, so it keeps its error status and the page offers to try again.
 */
function sendLinkFailure(reply: FastifyReply, err: unknown): FastifyReply {
  if (isLinkRefusal(err)) return reply.status(200).send({ state: 'dead' });
  return reply.status(statusOf(err)).send({ error: messageOf(err, PUBLIC_FAILURE_MESSAGE) });
}

function sessionTokenOf(req: FastifyRequest): string | null {
  const header = req.headers['x-companion-session'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  return null;
}

const companionPublicRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  // What should the gate render for this link (+ optional device session)?
  fastify.get('/access', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionAccessQueryObj.safeParse(req.query);
    if (!parsed.success) return reply.status(200).send({ state: 'dead' });
    try {
      const payload = await controller.getAccess(parsed.data.kind, parsed.data.token ?? null, sessionTokenOf(req));
      return reply.status(200).send(payload);
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to resolve companion access');
      return sendLinkFailure(reply, err);
    }
  });

  // Send a one-time code to the volunteer's email or SMS on file.
  fastify.post('/verify/start', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionVerifyStartObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid request.' });
    try {
      const result = await controller.verifyStart(parsed.data.kind, parsed.data.token, parsed.data.channel);
      return reply.status(200).send(result);
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to start companion verification');
      return reply
        .status(statusOf(err))
        .send({ error: messageOf(err, 'We couldn’t send a code. Try again in a few minutes.') });
    }
  });

  // Confirm the code; mint the device session.
  fastify.post('/verify/confirm', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionVerifyConfirmObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Enter the 6-digit code.' });
    try {
      const result = await controller.verifyConfirm(
        parsed.data.kind,
        parsed.data.token,
        parsed.data.code,
        typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      );
      return reply.status(200).send(result);
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to confirm companion verification');
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t check that code. Try again.') });
    }
  });

  // End the shift on this device: revoke the session the header carries, so the token
  // is dead server-side rather than merely deleted from one browser. Answers 200 for a
  // missing/expired/unknown token too — it must not double as a "is this token live?"
  // probe — and the client clears its local copy either way.
  fastify.post('/session/end', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      await controller.endSession(sessionTokenOf(req));
    } catch (err: unknown) {
      // Logged, not surfaced: the phone has already dropped its copy of the token, and a
      // volunteer handing a device back cannot act on a server-side failure here.
      fastify.log.error(err, 'Failed to end a companion device session');
    }
    return reply.status(200).send({ ok: true });
  });

  // ---- QR join ------------------------------------------------------------
  // The one public endpoint that can write into `persons`. Every refusal answers with
  // the controller's single uniform message, so this cannot be probed for which codes
  // exist or who is already in the database.
  fastify.post('/join/start', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionJoinStartObj.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Check the details you entered.' });
    }
    try {
      return reply.status(200).send(await controller.joinStart(parsed.data, req.ip));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to start a companion join');
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t sign you up. Try again.') });
    }
  });

  // An already-approved volunteer opened a join link: place them on the turf it names
  // (a stranger gets this at approval instead) and answer which turf the app should
  // open. Session-first — the code alone grants nothing; 401/403 reach the gate
  // exactly like the data endpoints.
  fastify.post('/join/attach', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionJoinAttachObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid request.' });
    try {
      return reply.status(200).send(await controller.attachJoinCode(parsed.data.code, sessionTokenOf(req)));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to attach a companion join code');
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t open that link. Try again.') });
    }
  });

  // ---- approve by text ----------------------------------------------------
  // The admin taps a link from an SMS with no session in hand, so the token is the
  // credential. GET shows who is asking; POST is the decision.
  fastify.get('/approve/:token', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = req.params as { token: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      return reply.status(200).send(await controller.getApprovalRequest(String(token)));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to resolve a companion approval request');
      return sendLinkFailure(reply, err);
    }
  });

  fastify.post('/approve/:token', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = req.params as { token: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionApprovalDecisionObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid request.' });
    try {
      return reply.status(200).send(await controller.actOnApprovalRequest(String(token), parsed.data.decision));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to act on a companion approval request');
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t save that decision. Try again.') });
    }
  });

  // ---- the organizer's mobile page ----------------------------------------
  // Same bearer model as /approve/:token, one step wider: this one names a join code
  // rather than a single volunteer, so it can show the QR and approve everyone who
  // scanned that poster — and nobody else in the workspace.
  fastify.get('/organizer/:token', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = req.params as { token: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    try {
      return reply.status(200).send(await controller.getOrganizerPage(String(token)));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to resolve a companion organizer page');
      return sendLinkFailure(reply, err);
    }
  });

  fastify.post('/organizer/:token/decide', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = req.params as { token: string };
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const parsed = CompanionOrganizerDecisionObj.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid request.' });
    try {
      return reply.status(200).send(await controller.decideOnOrganizerPage(String(token), parsed.data));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to decide from a companion organizer page');
      return reply.status(statusOf(err)).send({ error: messageOf(err, 'We couldn’t save that decision. Try again.') });
    }
  });

  done();
};

export default companionPublicRoute;
