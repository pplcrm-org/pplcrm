import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenService } from '../../services/api/token-service';
import { leaveForSignIn } from '../../routing/session-end';
import { ErrorService } from '../../services/error.service';
import { AuthService } from '../auth-service';
import { CancelDeletionPage } from './cancel-deletion-page';

vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: vi.fn(), startRegistration: vi.fn() }));
vi.mock('../../routing/session-end', () => ({ leaveForSignIn: vi.fn() }));
vi.mock('../../services/api/trpc-refreshlink', () => ({
  silentRefresh: vi.fn(() => Promise.resolve(null)),
  refreshLink:
    () =>
    () =>
    ({ op, next }: any) =>
      next(op),
}));

const POLL_MS = 5000;
const USER = {
  id: 'u1',
  email: 'admin@example.com',
  role: 'admin',
  tenant_deletion_scheduled_at: '2027-01-01T00:00:00Z',
};

describe('CancelDeletionPage session poll', () => {
  let fixture: ComponentFixture<CancelDeletionPage>;
  let auth: AuthService;
  let currentUserQuery: ReturnType<typeof vi.fn>;
  let router: { navigate: ReturnType<typeof vi.fn>; url: string };
  let tokenSvc: { clearAll: ReturnType<typeof vi.fn> };
  let pageApi: { auth: { cancelTenantDeletion: { mutate: ReturnType<typeof vi.fn> } } };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.mocked(leaveForSignIn).mockClear();
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    currentUserQuery = vi.fn().mockResolvedValue(USER);
    router = { navigate: vi.fn(), url: '/cancel-deletion' };
    tokenSvc = { clearAll: vi.fn() };
    pageApi = { auth: { cancelTenantDeletion: { mutate: vi.fn().mockResolvedValue(undefined) } } };

    TestBed.configureTestingModule({
      providers: [
        AuthService,
        { provide: AlertService, useValue: { showWarn: vi.fn(), showError: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { choose: vi.fn() } },
        { provide: ErrorService, useValue: { handle: vi.fn() } },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
        {
          provide: TokenService,
          useValue: { ...tokenSvc, getAuthToken: vi.fn(), clearAll: tokenSvc.clearAll },
        },
      ],
    });
    TestBed.overrideComponent(CancelDeletionPage, { set: { imports: [], template: '' } });

    auth = TestBed.inject(AuthService);
    (auth as any).api = { auth: { currentUser: { query: currentUserQuery } } };
    (auth as any).user.set(USER);

    fixture = TestBed.createComponent(CancelDeletionPage);
    (fixture.componentInstance as any).api = pageApi;
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks the server who the user is once per 5 s interval and keeps the session while the user is returned', async () => {
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(currentUserQuery).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(currentUserQuery).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(currentUserQuery).toHaveBeenCalledTimes(3);

    expect(auth.getUser()).not.toBeNull();
    expect(tokenSvc.clearAll).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(leaveForSignIn).not.toHaveBeenCalled();
  });

  it('does not ask while the tab is hidden, and asks again within 5 s of it being shown', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(currentUserQuery).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(currentUserQuery).toHaveBeenCalledTimes(1);
  });

  it('stops polling when the page is destroyed', async () => {
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(currentUserQuery).toHaveBeenCalledTimes(1);

    fixture.destroy();
    currentUserQuery.mockClear();
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);

    expect(currentUserQuery).not.toHaveBeenCalled();
  });

  it('control: when the server says the session is gone (UNAUTHORIZED) the local session is discarded and the user goes to /signin', async () => {
    currentUserQuery.mockRejectedValue(
      TRPCClientError.from({
        error: { message: 'UNAUTHORIZED', code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401 } },
      } as any),
    );

    await vi.advanceTimersByTimeAsync(POLL_MS);

    expect(auth.getUser()).toBeNull();
    expect(tokenSvc.clearAll).toHaveBeenCalled();
    expect(leaveForSignIn).toHaveBeenCalledWith('signed-out');
  });

  it('cancelling the deletion refreshes the user and navigates to the dashboard', async () => {
    currentUserQuery.mockResolvedValue({ ...USER, tenant_deletion_scheduled_at: null });

    await (fixture.componentInstance as any).cancelViaAuth();

    expect(pageApi.auth.cancelTenantDeletion.mutate).toHaveBeenCalledTimes(1);
    expect(auth.getUser()?.tenant_deletion_scheduled_at).toBeNull();
    expect(router.navigate).toHaveBeenCalledWith(['/']);
  });

  // KNOWN DEFECT ADM-4 (REVIEW8.md / REVIEW10.md) — one failed poll request (a network drop) is treated
  // like a sign-out: the session is discarded and the user is sent to /signin. Asserts the correct
  // behaviour; expected to fail until fixed. When this starts failing because the code now passes,
  // change it.fails to it.
  it.fails('a transient network failure of the poll does not discard the session', async () => {
    currentUserQuery.mockRejectedValue(new TypeError('Failed to fetch'));

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(currentUserQuery).toHaveBeenCalledTimes(1); // the failure really happened

    expect(tokenSvc.clearAll).not.toHaveBeenCalled();
    expect(auth.getUser()).not.toBeNull();
    expect(leaveForSignIn).not.toHaveBeenCalled();
  });

  // KNOWN DEFECT ADM-4 (REVIEW8.md / REVIEW10.md) — the poll never backs off or stops (720 requests in an
  // hour, 8,640 in 12). The review's fix stops after 10 minutes (at most 120 requests at 5 s). Asserts
  // the correct behaviour; expected to fail until fixed. When this starts failing because the code now
  // passes, change it.fails to it.
  it.fails('does not poll more than 120 times in an hour while the account is healthy', async () => {
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    expect(currentUserQuery.mock.calls.length).toBeLessThanOrEqual(120);
  });
});
