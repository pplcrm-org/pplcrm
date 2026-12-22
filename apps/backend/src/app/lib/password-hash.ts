import argon2 from 'argon2';
import { TooManyRequestsError } from '../errors/app-errors';

const ARGON2_OPTIONS: argon2.HashOptions = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MB
  timeCost: 3,
  parallelism: 4,
};

/**
 * Each hash or check holds 64 MB while it runs, and the API process has about 1 GB, so only a few run
 * at once and the others wait their turn.
 */
const MAX_CONCURRENT_HASHES = 3;
/** Above this many waiting, a caller is refused at once instead of waiting past its own timeout. */
const MAX_WAITING_HASHES = 100;

let running = 0;
const waiting: (() => void)[] = [];

async function withHashSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running < MAX_CONCURRENT_HASHES) {
    running++;
  } else {
    if (waiting.length >= MAX_WAITING_HASHES) {
      throw new TooManyRequestsError('The server is busy. Try again in a minute.');
    }
    // The finishing call hands its slot over, so `running` does not change here.
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

export async function hashPassword(password: string): Promise<string> {
  return withHashSlot(() => argon2.hash(password, ARGON2_OPTIONS));
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return withHashSlot(() => argon2.verify(hash, password));
}

// A valid argon2id hash computed once and reused to equalize verify timing for the
// no-such-user case. Lazily initialized so the first sign-in (not module load) pays the
// one-time hashing cost.
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('argon2-timing-equalizer-not-a-real-password').catch((err: unknown) => {
      // Not kept after a failure, or every later sign-in with an unknown email would fail too.
      dummyHashPromise = null;
      throw err;
    });
  }
  return dummyHashPromise;
}

/**
 * Verify a candidate password against a stored hash that may be absent (the account does not
 * exist). When `hash` is null/undefined this still runs a full argon2 verify against a dummy
 * hash so a non-existent account costs the same as a wrong password, then returns false — the
 * caller can throw one uniform error and the timing can't be used to enumerate registered emails.
 */
export async function verifyPasswordConstantTime(password: string, hash: string | null | undefined): Promise<boolean> {
  const target = hash ?? (await getDummyHash());
  const valid = await verifyPassword(password, target);
  return hash != null && valid;
}
