import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

import { STALL_ENTRIES_MAX_PER_BATCH, StallUploadEnvelopeObj } from '../../../../../../../libs/common/src';
import {
  PUBLIC_FAILURE_MESSAGE,
  httpStatusOf as statusOf,
  publicMessageOf as messageOf,
} from '../../../lib/public-route-errors';
import { isRateLimitedCountingAccepted } from '../../../lib/rate-limiter';
import type { StallController } from '../controller';

/**
 * The tablet's REST endpoints for sign-up sheet mode (`/api/stall`). The companion app never uses tRPC.
 *
 * The credential is the volunteer's device session in `X-Companion-Session`; the code in the address
 * only names the link. There is no bot check, because it cannot run with no connection and the
 * session already says who is uploading. 401 and 403 reach the tablet as they are, so its gate can
 * ask the volunteer to verify again; an unknown code is 404.
 */

/** The controller is built outside this module (`modules/stall.wiring.ts`) and handed over here. */
export interface StallPublicRouteOptions {
  controller: StallController;
}

const RATE_WINDOW_MS = 60_000;
/**
 * Requests one internet address may make in a minute. A tablet that comes back online with 100
 * entries makes four uploads, so this fits a venue with many tablets behind one address. What one
 * tablet and one link may upload is counted in the database by the controller, by entry.
 */
const RATE_MAX_PER_ADDRESS = 120;
/** A full batch of the longest answers allowed is far below this. */
const UPLOAD_BODY_LIMIT_BYTES = 512 * 1024;

function rateLimited(ip: string): boolean {
  return isRateLimitedCountingAccepted(`stall-public:${ip}`, RATE_MAX_PER_ADDRESS, RATE_WINDOW_MS);
}

function sessionTokenOf(req: FastifyRequest): string | null {
  const header = req.headers['x-companion-session'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  return null;
}

function sendFailure(reply: FastifyReply, err: unknown): FastifyReply {
  return reply.status(statusOf(err)).send({ error: messageOf(err, PUBLIC_FAILURE_MESSAGE) });
}

const stallPublicRoute: FastifyPluginCallback<StallPublicRouteOptions> = (fastify, opts, done) => {
  const { controller } = opts;

  // The form a stall link shows, for an approved volunteer's device.
  fastify.get('/:code', async (req: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    const { code } = req.params as { code: string };
    try {
      return reply.status(200).send(await controller.getConfig(String(code), sessionTokenOf(req)));
    } catch (err: unknown) {
      fastify.log.error(err, 'Failed to load a stall form');
      return sendFailure(reply, err);
    }
  });

  // Entries the tablet holds. Each is answered by its own id; see StallDeviceService.upload.
  fastify.post(
    '/:code/entries',
    { bodyLimit: UPLOAD_BODY_LIMIT_BYTES },
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (rateLimited(req.ip)) return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
      const { code } = req.params as { code: string };
      // Only what the request as a whole must be. The controller checks each entry by itself and
      // answers one that fails by its id, so one entry never holds back the others.
      const parsed = StallUploadEnvelopeObj.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: `Send at most ${STALL_ENTRIES_MAX_PER_BATCH} entries in one request, each with its own id.`,
        });
      }
      try {
        return reply.status(200).send(await controller.upload(String(code), sessionTokenOf(req), parsed.data));
      } catch (err: unknown) {
        fastify.log.error(err, 'Failed to save stall entries');
        return sendFailure(reply, err);
      }
    },
  );

  done();
};

export default stallPublicRoute;
