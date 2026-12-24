import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { authGuard } from './auth-guard';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('AuthGuard', () => {
  let mockAuthSvc: any;
  let mockRouter: any;

  beforeEach(() => {
    mockAuthSvc = {
      getUser: vi.fn(),
      isSessionUnknown: vi.fn(() => false),
    };

    mockRouter = {
      navigateByUrl: vi.fn(),
      parseUrl: vi.fn((url: string) => url),
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: Router, useValue: mockRouter },
      ],
    });
  });

  it('should allow access if user is authenticated', () => {
    mockAuthSvc.getUser.mockReturnValue({ id: 'user-123', email_verified: true });

    TestBed.runInInjectionContext(() => {
      const result = authGuard({} as any, {} as any);
      expect(result).toBe(true);
      expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
    });
  });

  it('should redirect to signin if user is NOT authenticated', () => {
    mockAuthSvc.getUser.mockReturnValue(null);

    TestBed.runInInjectionContext(() => {
      void authGuard({} as any, {} as any);
      expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/signin');
    });
  });

  it('shows the unavailable page, not sign-in, when the server gave no answer about the session', () => {
    mockAuthSvc.getUser.mockReturnValue(null);
    mockAuthSvc.isSessionUnknown.mockReturnValue(true);

    const result = TestBed.runInInjectionContext(() => authGuard({} as any, {} as any));

    expect(result).toMatchObject({
      redirectTo: '/unavailable',
      navigationBehaviorOptions: { skipLocationChange: true },
    });
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
  });

  function run(user: unknown): unknown {
    mockAuthSvc.getUser.mockReturnValue(user);
    return TestBed.runInInjectionContext(() => authGuard({} as any, {} as any));
  }

  it('sends an unverified email to sign-in with the address URL-encoded (+ becomes %2B)', () => {
    run({ id: 'u1', email: 'jo+tag@example.com', email_verified: false });

    expect(mockRouter.navigateByUrl).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith(
      '/signin?verificationPending=true&email=jo%2Btag%40example.com',
    );
  });

  it('sends a tenant scheduled for deletion to /cancel-deletion', () => {
    run({ id: 'u1', email: 'a@b.com', email_verified: true, tenant_deletion_scheduled_at: '2026-12-01T00:00:00Z' });

    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/cancel-deletion');
  });

  it('sends a paused tenant to /resume-account', () => {
    run({ id: 'u1', email: 'a@b.com', email_verified: true, tenant_paused_at: '2026-12-01T00:00:00Z' });

    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/resume-account');
  });

  it('checks deletion before pause when a tenant is both scheduled for deletion and paused', () => {
    run({
      id: 'u1',
      email: 'a@b.com',
      email_verified: true,
      tenant_deletion_scheduled_at: '2026-12-01T00:00:00Z',
      tenant_paused_at: '2026-11-01T00:00:00Z',
    });

    expect(mockRouter.navigateByUrl).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/cancel-deletion');
  });

  it('checks email verification before the tenant state', () => {
    run({
      id: 'u1',
      email: 'a@b.com',
      email_verified: false,
      tenant_deletion_scheduled_at: '2026-12-01T00:00:00Z',
      tenant_paused_at: '2026-11-01T00:00:00Z',
    });

    expect(mockRouter.navigateByUrl).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith(expect.stringContaining('/signin?verificationPending=true'));
  });

  // G1-2: a page reload sent this user to sign-in, away from "Undo change", and with a mistyped address
  // there was no way back.
  it('lets in a user whose changed email waits for confirmation', () => {
    const user = { id: 'u1', email: 'mistyped@example.com', email_verified: false, role: 'viewer' };

    expect(run({ ...user, previous_email: 'right@example.com' })).toBe(true);
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
  });

  it('still sends that user to the page of a paused workspace', () => {
    run({ id: 'u1', email_verified: false, previous_email: 'right@example.com', tenant_paused_at: '2026-12-01' });

    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/resume-account');
  });
});
