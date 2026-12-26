import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GENERAL_ERROR_HOLD_MS } from '@uxcommon/components/alerts/held-errors';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JSendServerError } from '../../../../../libs/common/src';
import { TokenService } from './api/token-service';
import { leaveForSignIn } from '../routing/session-end';
import { ErrorService, registerSessionDiscard } from './error.service';

vi.mock('../routing/session-end', () => ({ leaveForSignIn: vi.fn() }));

// Project rule: 401/UNAUTHORIZED means "not signed in" and signs the user out; 403/FORBIDDEN means
// "not allowed" and must never sign them out.

function trpcError(code: string, httpStatus: number, message: string): TRPCClientError<any> {
  return TRPCClientError.from({ error: { message, code: -32000, data: { code, httpStatus } } } as any);
}

describe('ErrorService: FORBIDDEN versus UNAUTHORIZED', () => {
  let service: ErrorService;
  let mockAlerts: { showError: ReturnType<typeof vi.fn>; muteErrorsFor: ReturnType<typeof vi.fn> };
  let mockRouter: { url: string };
  let mockTokenSvc: { clearAll: ReturnType<typeof vi.fn> };
  let discardHook: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.mocked(leaveForSignIn).mockClear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);

    mockAlerts = { showError: vi.fn(), muteErrorsFor: vi.fn() };
    mockRouter = { url: '/persons/42' };
    mockTokenSvc = { clearAll: vi.fn() };
    discardHook = vi.fn();
    registerSessionDiscard(discardHook);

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
    registerSessionDiscard(() => undefined);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Nobody else reports the failure, so the general message is shown once the wait is over. */
  function report(error: unknown): void {
    service.handle(error);
    vi.advanceTimersByTime(GENERAL_ERROR_HOLD_MS);
  }

  it('a tRPC FORBIDDEN keeps the session: no token clear, no user discard, no redirect, shows a toast', () => {
    report(trpcError('FORBIDDEN', 403, 'You do not have permission to do that'));

    expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    expect(discardHook).not.toHaveBeenCalled();
    expect(leaveForSignIn).not.toHaveBeenCalled();
    expect(mockAlerts.muteErrorsFor).not.toHaveBeenCalled();
    expect(mockAlerts.showError).toHaveBeenCalledWith('You do not have permission to do that');
  });

  it('a JSend 403 keeps the session and shows the server message', () => {
    report(new JSendServerError('Forbidden by role', undefined, 403));

    expect(mockTokenSvc.clearAll).not.toHaveBeenCalled();
    expect(discardHook).not.toHaveBeenCalled();
    expect(leaveForSignIn).not.toHaveBeenCalled();
    expect(mockAlerts.showError).toHaveBeenCalledWith('Forbidden by role');
  });

  it('a FORBIDDEN right after an UNAUTHORIZED sign-out still shows its own toast (not swallowed as a duplicate)', () => {
    report(trpcError('UNAUTHORIZED', 401, 'UNAUTHORIZED'));
    report(trpcError('FORBIDDEN', 403, 'Not allowed'));

    expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
    expect(mockAlerts.showError).toHaveBeenCalledWith('Not allowed');
  });

  it('control: a tRPC UNAUTHORIZED signs the user out (tokens cleared, user discarded, redirect, no toast)', () => {
    report(trpcError('UNAUTHORIZED', 401, 'UNAUTHORIZED'));

    expect(mockTokenSvc.clearAll).toHaveBeenCalledTimes(1);
    expect(discardHook).toHaveBeenCalledTimes(1);
    expect(leaveForSignIn).toHaveBeenCalledWith('expired');
    expect(mockAlerts.showError).not.toHaveBeenCalled();
  });
});
