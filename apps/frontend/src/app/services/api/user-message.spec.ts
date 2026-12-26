import { describe, it, expect, afterEach } from 'vitest';
import { TRPCClientError } from '@trpc/client';
import { JSendServerError } from '../../../../../../libs/common/src';
import { ApiError, NoReplyError } from './api-error';
import {
  getServerErrorCode,
  getServerRequestId,
  getUserErrorMessage,
  isServerUnreachable,
  loadFailureReason,
  noReplyMessage,
  OFFLINE_MESSAGE,
  OFFLINE_WRITE_UNCONFIRMED_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  WRITE_UNCONFIRMED_MESSAGE,
  withSupportReference,
} from './user-message';

const FALLBACK = 'Something went wrong, please try again';

/** A tRPC error that actually came from the server always carries a `data` payload with a code. */
function serverAuthoredTRPCError(message: string, code = 'UNAUTHORIZED', httpStatus = 401): TRPCClientError<never> {
  const err = new TRPCClientError(message);
  (err as unknown as { data: unknown }).data = { code, httpStatus };
  return err;
}

/**
 * tRPC's client re-wraps whatever our errorLink throws into a fresh, data-less TRPCClientError,
 * keeping the original underneath as `cause`. This mirrors what reaches the sign-in page.
 */
function reWrappedError(inner: unknown): TRPCClientError<never> {
  const outer = new TRPCClientError('Check your email and password, then try again.');
  (outer as unknown as { cause: unknown }).cause = inner;
  return outer;
}

describe('getServerErrorCode', () => {
  it('reads the server-authored code, including through the ApiError wrapper chain', () => {
    const server = serverAuthoredTRPCError('A connection of this type already exists.', 'CONFLICT', 409);
    expect(getServerErrorCode(server)).toBe('CONFLICT');
    expect(getServerErrorCode(new ApiError('wrapped copy', server))).toBe('CONFLICT');
    expect(getServerErrorCode(reWrappedError(new ApiError('wrapped copy', server)))).toBe('CONFLICT');
  });

  it('returns null when nothing in the chain carries a server code — message text is never consulted', () => {
    expect(getServerErrorCode(new Error('this thing already exists'))).toBeNull();
    expect(getServerErrorCode(new TRPCClientError('Failed to fetch'))).toBeNull();
    expect(getServerErrorCode(null)).toBeNull();
    expect(getServerErrorCode('already exists')).toBeNull();
  });
});

describe('withSupportReference', () => {
  const REQUEST_ID = '3F2A9C1B7D4E';

  /** A server-authored error whose data carries the id the server gave the request. */
  function serverErrorWithId(message: string, code: string, requestId: unknown = REQUEST_ID): TRPCClientError<never> {
    const err = new TRPCClientError(message);
    (err as unknown as { data: unknown }).data = { code, requestId };
    return err;
  }

  it('adds the reference to an unexpected server error', () => {
    const err = serverErrorWithId(FALLBACK, 'INTERNAL_SERVER_ERROR');
    expect(withSupportReference(FALLBACK, err)).toBe(`${FALLBACK}. Reference: ${REQUEST_ID}`);
    expect(getServerRequestId(err)).toBe(REQUEST_ID);
  });

  it('does not double the full stop of a message that already ends a sentence', () => {
    const err = serverErrorWithId('Could not load.', 'INTERNAL_SERVER_ERROR');
    expect(withSupportReference('Could not load.', err)).toBe(`Could not load. Reference: ${REQUEST_ID}`);
  });

  it('finds the id through the ApiError wrapper and tRPC’s own re-wrap', () => {
    const wrapped = reWrappedError(new ApiError(FALLBACK, serverErrorWithId(FALLBACK, 'INTERNAL_SERVER_ERROR')));
    expect(withSupportReference(FALLBACK, wrapped)).toBe(`${FALLBACK}. Reference: ${REQUEST_ID}`);
  });

  it('adds the reference once when the same failure is reported twice', () => {
    const err = serverErrorWithId(FALLBACK, 'INTERNAL_SERVER_ERROR');
    const once = withSupportReference(FALLBACK, err);
    expect(withSupportReference(once, err)).toBe(once);
  });

  it.each(['BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'TOO_MANY_REQUESTS'])(
    'leaves the message of an expected %s error as it is',
    (code) => {
      const message = 'That name is already taken.';
      expect(withSupportReference(message, serverErrorWithId(message, code))).toBe(message);
    },
  );

  it.each([null, 42, '', 'short', 'has space 12345', '<b>12345678</b>', 'x'.repeat(65)])(
    'adds nothing when the id is %s',
    (requestId) => {
      const err = serverErrorWithId(FALLBACK, 'INTERNAL_SERVER_ERROR', requestId);
      expect(withSupportReference(FALLBACK, err)).toBe(FALLBACK);
      expect(getServerRequestId(err)).toBeNull();
    },
  );

  it('adds nothing when the server never answered', () => {
    expect(withSupportReference(FALLBACK, new TRPCClientError('Failed to fetch'))).toBe(FALLBACK);
    expect(withSupportReference(FALLBACK, new Error('boom'))).toBe(FALLBACK);
  });
});

describe('getUserErrorMessage', () => {
  it('shows an ApiError message as-is (backend-sanitized copy)', () => {
    expect(getUserErrorMessage(new ApiError('Could not save the person'), FALLBACK)).toBe('Could not save the person');
  });

  it('says what failed, with the reference, for an unexpected server error', () => {
    const server = serverAuthoredTRPCError(FALLBACK, 'INTERNAL_SERVER_ERROR', 500);
    Object.assign(server.data as object, { requestId: '3F2A9C1B7D4E' });
    const linked = new ApiError(`${FALLBACK}. Reference: 3F2A9C1B7D4E`, server);
    const page = 'We couldn’t save the household. Try again.';
    for (const error of [server, linked, reWrappedError(linked)]) {
      expect(getUserErrorMessage(error, page)).toBe(`${page} Reference: 3F2A9C1B7D4E`);
    }
    // A caller without words of its own still gets a sentence.
    expect(getUserErrorMessage(linked, '')).toBe(`${FALLBACK}. Reference: 3F2A9C1B7D4E`);
  });

  it('falls back when an ApiError has an empty message', () => {
    expect(getUserErrorMessage(new ApiError(''), FALLBACK)).toBe(FALLBACK);
  });

  it('shows a server-authored TRPCClientError message as-is', () => {
    expect(getUserErrorMessage(serverAuthoredTRPCError('Duplicate name', 'CONFLICT', 409), FALLBACK)).toBe(
      'Duplicate name',
    );
  });

  it('shows the unreachable copy for a data-less tRPC error — the request never reached the server', () => {
    expect(getUserErrorMessage(new TRPCClientError('Failed to fetch'), FALLBACK)).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('shows a JSendServerError messageText', () => {
    expect(getUserErrorMessage(new JSendServerError('Upstream unavailable', undefined, 502), FALLBACK)).toBe(
      'Upstream unavailable',
    );
  });

  it('falls back when a JSendServerError has an empty messageText', () => {
    expect(getUserErrorMessage(new JSendServerError('', undefined, 500), FALLBACK)).toBe(FALLBACK);
  });

  it('shows a plain Error message (app-authored copy)', () => {
    expect(getUserErrorMessage(new Error('Pick a campaign first'), FALLBACK)).toBe('Pick a campaign first');
  });

  it('falls back for Error subclasses like TypeError — internals must never leak to the UI', () => {
    expect(getUserErrorMessage(new TypeError("Cannot read properties of undefined (reading 'id')"), FALLBACK)).toBe(
      FALLBACK,
    );
    expect(getUserErrorMessage(new RangeError('Invalid array length'), FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for a plain Error with an empty message', () => {
    expect(getUserErrorMessage(new Error(''), FALLBACK)).toBe(FALLBACK);
  });

  it('falls back for non-Error values', () => {
    expect(getUserErrorMessage(null, FALLBACK)).toBe(FALLBACK);
    expect(getUserErrorMessage(undefined, FALLBACK)).toBe(FALLBACK);
    expect(getUserErrorMessage('raw string error', FALLBACK)).toBe(FALLBACK);
    expect(getUserErrorMessage({ message: 'not a real Error' }, FALLBACK)).toBe(FALLBACK);
    expect(getUserErrorMessage(42, FALLBACK)).toBe(FALLBACK);
  });

  it('shows the server message for a re-wrapped 401, not the unreachable copy', () => {
    // tRPC re-wraps the errorLink's error into a data-less outer TRPCClientError; the server-
    // authored 401 survives as its cause. This is exactly a wrong-password sign-in.
    const err = reWrappedError(serverAuthoredTRPCError('Check your email and password, then try again.'));
    expect(getUserErrorMessage(err, FALLBACK)).toBe('Check your email and password, then try again.');
  });
});

describe('isServerUnreachable', () => {
  it('is true for a data-less tRPC error with no server-authored cause (real outage)', () => {
    expect(isServerUnreachable(new TRPCClientError('Failed to fetch'))).toBe(true);
  });

  it('is false when a server-authored error is present directly', () => {
    expect(isServerUnreachable(serverAuthoredTRPCError('Check your email and password, then try again.'))).toBe(false);
  });

  it('is false when the server-authored error survives under a re-wrapping outer error', () => {
    const err = reWrappedError(serverAuthoredTRPCError('Check your email and password, then try again.'));
    expect(isServerUnreachable(err)).toBe(false);
  });

  it('is false when the server error is wrapped in an ApiError (errorLink output)', () => {
    const err = new ApiError('Check your email and password, then try again.', serverAuthoredTRPCError('bad'));
    expect(isServerUnreachable(err)).toBe(false);
  });

  it('is true for a non-tRPC error', () => {
    expect(isServerUnreachable(new Error('boom'))).toBe(false);
    expect(isServerUnreachable(null)).toBe(false);
  });
});

// The CRM previously had no notion of connectivity at all, so a dropped wifi connection and a
// backend outage produced the same guess ("check your internet connection"). When the browser
// already knows it is offline, say so.
describe('offline vs unreachable', () => {
  const FALLBACK = 'Something went wrong.';
  const unreachable = new TRPCClientError('Failed to fetch');
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine');

  function setOnLine(value: boolean): void {
    Object.defineProperty(globalThis.navigator, 'onLine', { value, configurable: true });
  }

  afterEach(() => {
    if (original) Object.defineProperty(globalThis.navigator, 'onLine', original);
  });

  it('names the offline state when the browser reports no connection', () => {
    setOnLine(false);
    expect(getUserErrorMessage(unreachable, FALLBACK)).toBe(OFFLINE_MESSAGE);
  });

  it('falls back to the outage wording when the browser is online', () => {
    setOnLine(true);
    expect(getUserErrorMessage(unreachable, FALLBACK)).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('does not hijack a real server-authored error while offline', () => {
    setOnLine(false);
    const serverError = new TRPCClientError('That name is already taken.');
    (serverError as { data?: unknown }).data = { code: 'CONFLICT' };
    expect(getUserErrorMessage(serverError, FALLBACK)).toBe('That name is already taken.');
  });

  it.each([
    [false, true, OFFLINE_MESSAGE],
    [true, true, SERVER_UNREACHABLE_MESSAGE],
    [false, false, OFFLINE_WRITE_UNCONFIRMED_MESSAGE],
    [true, false, WRITE_UNCONFIRMED_MESSAGE],
  ])('online=%s, read=%s', (online, isRead, expected) => {
    setOnLine(online);
    expect(noReplyMessage(!isRead)).toBe(expected);
  });

  it('keeps the message chosen when the request failed, even after the connection returns', () => {
    setOnLine(false);
    const failure = new NoReplyError(noReplyMessage(true), unreachable);
    setOnLine(true);
    expect(getUserErrorMessage(failure, FALLBACK)).toBe(OFFLINE_WRITE_UNCONFIRMED_MESSAGE);
    expect(getUserErrorMessage(new ApiError('Could not save', failure), FALLBACK)).toBe(
      OFFLINE_WRITE_UNCONFIRMED_MESSAGE,
    );
  });
});

describe('loadFailureReason', () => {
  it('gives the reason of a refusal, and none for an unexpected fault', () => {
    const refused = serverAuthoredTRPCError('This list belongs to another campaign.', 'FORBIDDEN', 403);
    expect(loadFailureReason(new ApiError('wrapped copy', refused))).toBe('wrapped copy');
    expect(loadFailureReason(refused)).toBe('This list belongs to another campaign.');
    expect(
      loadFailureReason(serverAuthoredTRPCError('General sentence', 'INTERNAL_SERVER_ERROR', 500)),
    ).toBeUndefined();
    expect(loadFailureReason(new TypeError('x is undefined'))).toBeUndefined();
  });
});
