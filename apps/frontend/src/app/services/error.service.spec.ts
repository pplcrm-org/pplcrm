import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GENERAL_ERROR_HOLD_MS } from '@uxcommon/components/alerts/held-errors';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JSendServerError } from '../../../../../libs/common/src';
import { ApiError } from './api/api-error';
import { TokenService } from './api/token-service';
import { SERVER_UNREACHABLE_MESSAGE } from './api/user-message';
import { STALE_BUNDLE_MESSAGE } from '../routing/stale-bundle';
import { leaveForSignIn } from '../routing/session-end';
import { ErrorService, registerSessionDiscard } from './error.service';

vi.mock('../routing/session-end', () => ({ leaveForSignIn: vi.fn() }));

const FALLBACK = 'Something went wrong, please try again';

function unauthorizedClientError(): TRPCClientError<any> {
  return TRPCClientError.from({
    error: { message: 'UNAUTHORIZED', code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401 } },
  } as any);
}

function badRequestClientError(message = 'Name is required'): TRPCClientError<any> {
  return TRPCClientError.from({
    error: { message, code: -32600, data: { code: 'BAD_REQUEST', httpStatus: 400 } },
  } as any);
}

describe('ErrorService', () => {
  let service: ErrorService;
  let mockAlerts: { showError: ReturnType<typeof vi.fn>; muteErrorsFor: ReturnType<typeof vi.fn> };
  let mockRouter: { url: string };
  let mockTokenSvc: { clearAll: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.mocked(leaveForSignIn).mockClear();
    // The 3s redirect de-dupe compares against lastRedirect = 0, so the mocked
    // clock must start beyond 3000ms or the very first redirect is suppressed.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);

    mockAlerts = { showError: vi.fn(), muteErrorsFor: vi.fn() };
    mockRouter = { url: '/persons/42' };
    mockTokenSvc = { clearAll: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        ErrorService,
        { provide: AlertService, useValue: mockAlerts },
        { provide: Router, useValue: mockRouter },
        { provide: TokenService, useValue: mockTokenSvc },
      ],
    });

    service = TestBed.inject(ErrorService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Nobody else reports the failure, so the general message is shown once the wait is over. */
  function report(error: unknown): void {
    service.handle(error);
    vi.advanceTimersByTime(GENERAL_ERROR_HOLD_MS);
  }

  describe('JSendServerError', () => {
    it('shows the server message for a non-401 error and stays put', () => {
      report(new JSendServerError('Upstream unavailable', undefined, 502));

      expect(mockAlerts.showError).toHaveBeenCalledWith('Upstream unavailable');
      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    });

    it('signs the user out on a 401: clears tokens, leaves for /signin, no toast', () => {
      report(new JSendServerError('Unauthorized', undefined, 401));

      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
      expect(leaveForSignIn).toHaveBeenCalledWith('expired');
      expect(mockAlerts.showError).not.toHaveBeenCalled();
      // Mute the misleading "Failed to load …" toasts the other failing queries would raise.
      expect(mockAlerts.muteErrorsFor).toHaveBeenCalledTimes(1);
    });
  });

  describe('TRPCClientError', () => {
    it('redirects to sign-in on UNAUTHORIZED without a toast', () => {
      report(unauthorizedClientError());

      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
      expect(leaveForSignIn).toHaveBeenCalledWith('expired');
      expect(mockAlerts.showError).not.toHaveBeenCalled();
    });

    it('shows the error message for any non-auth code', () => {
      report(badRequestClientError('Name is required'));

      expect(mockAlerts.showError).toHaveBeenCalledWith('Name is required');
      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    });

    it('adds the reference to an unexpected server error, and only to that', () => {
      const data = { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, requestId: '3F2A9C1B7D4E' };
      report(TRPCClientError.from({ error: { message: FALLBACK, code: -32603, data } } as any));
      expect(mockAlerts.showError).toHaveBeenCalledWith(`${FALLBACK}. Reference: 3F2A9C1B7D4E`);

      const refused = { code: 'BAD_REQUEST', httpStatus: 400, requestId: '3F2A9C1B7D4E' };
      report(TRPCClientError.from({ error: { message: 'Name is required', code: -32600, data: refused } } as any));
      expect(mockAlerts.showError).toHaveBeenLastCalledWith('Name is required');
    });

    it('translates a data-less TRPCClientError (backend unreachable) into the outage message — no sign-out', () => {
      report(new TRPCClientError('Failed to fetch'));

      expect(mockAlerts.showError).toHaveBeenCalledWith(SERVER_UNREACHABLE_MESSAGE);
      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    });
  });

  describe('ApiError', () => {
    it('redirects when the wrapped original error is UNAUTHORIZED', () => {
      report(new ApiError('Failed to load persons', unauthorizedClientError()));

      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
      expect(leaveForSignIn).toHaveBeenCalledWith('expired');
      expect(mockAlerts.showError).not.toHaveBeenCalled();
    });

    it("shows the wrapper's message (not the inner one) for a wrapped non-auth error", () => {
      report(new ApiError('Could not save your changes', badRequestClientError('inner detail')));

      expect(mockAlerts.showError).toHaveBeenCalledWith('Could not save your changes');
      expect(leaveForSignIn).not.toHaveBeenCalled();
    });

    it('shows the message of a plain ApiError with no original error', () => {
      report(new ApiError('Export failed'));

      expect(mockAlerts.showError).toHaveBeenCalledWith('Export failed');
    });

    it('shows the outage message when the wrapped original error is a network-level failure', () => {
      report(new ApiError('Failed to load persons', new TRPCClientError('Failed to fetch')));

      expect(mockAlerts.showError).toHaveBeenCalledWith(SERVER_UNREACHABLE_MESSAGE);
      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    });
  });

  describe('unknown errors', () => {
    it('never leaks internals: a TypeError shows the generic fallback', () => {
      report(new TypeError("Cannot read properties of undefined (reading 'id')"));

      expect(mockAlerts.showError).toHaveBeenCalledWith(FALLBACK);
    });

    it('shows app-authored copy from a plain Error', () => {
      report(new Error('Pick a campaign first'));

      expect(mockAlerts.showError).toHaveBeenCalledWith('Pick a campaign first');
    });

    it('names the real problem for a chunk that would not import — "try again" would never work', () => {
      report(new TypeError('Failed to fetch dynamically imported module: /chunk-BJHSTgRT.js'));

      expect(mockAlerts.showError).toHaveBeenCalledWith(STALE_BUNDLE_MESSAGE);
    });
  });

  describe('401 redirect de-dupe', () => {
    it('suppresses a second redirect within 3s and stays silent — no duplicate toast', () => {
      report(new JSendServerError('Unauthorized', undefined, 401));
      vi.advanceTimersByTime(1000);
      report(new JSendServerError('Unauthorized', undefined, 401));

      expect(leaveForSignIn).toHaveBeenCalledTimes(1);
      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
      expect(mockAlerts.showError).not.toHaveBeenCalled();
    });

    it('redirects again once the 3s window has passed', () => {
      report(new JSendServerError('Unauthorized', undefined, 401));
      vi.advanceTimersByTime(3001);
      report(new JSendServerError('Unauthorized', undefined, 401));

      expect(leaveForSignIn).toHaveBeenCalledTimes(2);
      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(2);
    });
  });

  describe('session discard on 401 (REVIEW5 T1-4)', () => {
    // AuthService registers this hook at construction; ErrorService cannot reach the user signal
    // directly (it sits below AuthService in the dependency graph). Clearing tokens alone left the
    // stale user in place, so the login guard read a dead session as live and bounced it back into
    // the app — this pins that the sign-out path also drops the in-memory user.
    let discardSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      discardSpy = vi.fn();
      registerSessionDiscard(discardSpy);
    });

    it('clears the stale signed-in user alongside the tokens on a 401', () => {
      report(new JSendServerError('Unauthorized', undefined, 401));

      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
      expect(discardSpy).toHaveBeenCalledTimes(1);
    });

    it('does NOT clear the signed-in user for a non-401 error', () => {
      report(badRequestClientError('Name is required'));

      expect(discardSpy).not.toHaveBeenCalled();
    });

    it('clears it via the public redirectToSignIn() entry point too', () => {
      service.redirectToSignIn();

      expect(discardSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('public routes', () => {
    it('does not evict a guest from /signin on a 401 — surfaces the error instead', () => {
      mockRouter.url = '/signin';
      report(new JSendServerError('Unauthorized', undefined, 401));

      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
      expect(mockAlerts.showError).toHaveBeenCalledWith('Unauthorized');
    });

    it('treats prefix-family routes with query params as public (/f/:slug)', () => {
      mockRouter.url = '/f/abc?x=1';
      report(unauthorizedClientError());

      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
      expect(mockAlerts.showError).toHaveBeenCalledWith('UNAUTHORIZED');
    });

    it('redirectToSignIn() no-ops on a public page', () => {
      mockRouter.url = '/resetpassword';
      service.redirectToSignIn();

      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    });

    it('redirectToSignIn() signs out from a private page', () => {
      service.redirectToSignIn();

      expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
      expect(leaveForSignIn).toHaveBeenCalledWith('expired');
    });
  });

  describe('when the page reports the same failure in its own words', () => {
    /** The real messages: what the person reads after the page has said that the file was not deleted. */
    function shownFor(code: string, httpStatus: number, message: string): string[] {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          { provide: Router, useValue: mockRouter },
          { provide: TokenService, useValue: mockTokenSvc },
        ],
      });
      const alerts = TestBed.inject(AlertService);
      const data = { code, httpStatus };
      TestBed.inject(ErrorService).handle(
        new ApiError(message, TRPCClientError.from({ error: { message, code: -32000, data } } as any)),
      );
      alerts.showError('We couldn’t delete the file. Try again.');
      vi.advanceTimersByTime(GENERAL_ERROR_HOLD_MS);
      return alerts.getAlerts().map((a) => a.text);
    }

    it.each([
      ['FORBIDDEN', 403],
      ['BAD_REQUEST', 400],
      ['CONFLICT', 409],
    ])('gives one message with the server’s reason for %s', (code, status) => {
      const reason = 'Only admins can delete files.';
      expect(shownFor(code, status, reason)).toEqual([`We couldn’t delete the file. ${reason}`]);
    });

    it('leaves out the general text of an unexpected server error', () => {
      expect(shownFor('INTERNAL_SERVER_ERROR', 500, FALLBACK)).toEqual(['We couldn’t delete the file. Try again.']);
    });
  });
});
