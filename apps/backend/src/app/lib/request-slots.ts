import { AsyncLocalStorage } from 'async_hooks';

import { TRPCError } from '@trpc/server';

import { TooManyRequestsError } from '../errors/app-errors';
import { KeyedLimiter } from './keyed-limiter';

/**
 * How many API calls of one workspace run at the same time. The others wait their turn, so the slow
 * lists and reports of one workspace cannot take the database from the others. A page sends some tens
 * of calls of a few milliseconds each, so waiting is not noticed.
 */
export const REQUESTS_AT_ONCE = 4;
/** About what a few dozen people send who all open the app in the same second. */
export const MAX_WAITING_REQUESTS = 200;
export const MAX_REQUEST_WAIT_MS = 15_000;

const slots = new KeyedLimiter({
  running: REQUESTS_AT_ONCE,
  waiting: MAX_WAITING_REQUESTS,
  waitMs: MAX_REQUEST_WAIT_MS,
  refusal: () =>
    new TooManyRequestsError(
      'Your workspace has too many requests running at the same time. Wait a few seconds and try again.',
    ),
});

interface HeldSlot {
  readonly tenantId: string;
  ended: boolean;
  /** Null while the slot is lent out, see {@link withoutRequestSlot}. */
  giveBack: (() => void) | null;
}

const storage = new AsyncLocalStorage<HeldSlot>();

/**
 * Runs `work` as one of the workspace's {@link REQUESTS_AT_ONCE} calls, once there is a place. When
 * `signal` is aborted first (the caller has gone), `work` does not run. A caller that goes away later
 * keeps the place until `work` ends, because its queries run on.
 */
export async function inRequestSlot<T>(
  tenantId: string,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  // Called from a call that has a place: waiting for a second one could mean waiting for itself.
  const held = storage.getStore();
  if (held?.tenantId === tenantId && held.giveBack) return work();

  const slot: HeldSlot = { tenantId, ended: false, giveBack: await takeSlot(tenantId, signal) };
  try {
    return await storage.run(slot, work);
  } finally {
    slot.ended = true;
    slot.giveBack?.();
    slot.giveBack = null;
  }
}

async function takeSlot(tenantId: string, signal: AbortSignal | undefined): Promise<() => void> {
  try {
    return await slots.take(tenantId, signal);
  } catch (err) {
    // Nobody receives this answer. The code keeps it from being reported as a fault of the server.
    if (signal?.aborted) throw new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', cause: err });
    throw err;
  }
}

/**
 * Runs `work`, which waits long for an outside service and does not use the database, while the call's
 * place is free for another call of the workspace. The call goes on afterwards without waiting again,
 * so there can be one more than {@link REQUESTS_AT_ONCE} for a moment. Outside a call, as in a
 * background job, it only runs `work`.
 */
export async function withoutRequestSlot<T>(work: () => Promise<T>): Promise<T> {
  const slot = storage.getStore();
  if (!slot?.giveBack) return work();
  slot.giveBack();
  slot.giveBack = null;
  try {
    return await work();
  } finally {
    if (!slot.ended) slot.giveBack = slots.takeAtOnce(slot.tenantId);
  }
}
