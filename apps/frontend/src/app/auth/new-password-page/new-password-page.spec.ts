import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { TRPCClientError } from '@trpc/client';
import { NewPasswordPage } from './new-password-page';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { ApiError } from 'apps/frontend/src/app/services/api/api-error';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/** The shape the page receives: the server's error wrapped by the error link, then by tRPC. */
function serverError(code: string, message: string): Error {
  const original = TRPCClientError.from({ error: { message, code: -32000, data: { code } } } as any);
  return TRPCClientError.from(new ApiError(message, original));
}

describe('NewPasswordPage', () => {
  let component: NewPasswordPage;
  let fixture: ComponentFixture<NewPasswordPage>;

  let mockAuthSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockRoute: any;

  beforeEach(async () => {
    mockAuthSvc = {
      resetPassword: vi.fn().mockResolvedValue(null), // returns null on success
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      alertList: vi.fn().mockReturnValue([]),
    };

    mockRoute = {
      snapshot: {
        queryParamMap: {
          get: vi.fn().mockReturnValue('mock-reset-code'),
        },
      },
    };

    await TestBed.configureTestingModule({
      imports: [NewPasswordPage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivatedRoute, useValue: mockRoute },
      ],
    }).compileComponents();

    mockRouter = TestBed.inject(Router);
    vi.spyOn(mockRouter, 'navigateByUrl').mockResolvedValue(true as any);

    fixture = TestBed.createComponent(NewPasswordPage);
    component = fixture.componentInstance;
  });

  it('should extract code from URL on init', async () => {
    await component.ngOnInit();
    expect(component['code']).toBe('mock-reset-code');
    expect(component['error']()).toBe(false);
  });

  it('offers a new link instead of the form when the link has no code', async () => {
    mockRoute.snapshot.queryParamMap.get.mockReturnValue(null);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('input')).toBeNull();
    expect(page.textContent).toContain('Request a new link');
  });

  it('says at the field what is missing, moves the cursor there and sends nothing', async () => {
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();

    await component.submit();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));

    const field: HTMLInputElement = fixture.nativeElement.querySelector('input[type="password"]');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.textContent).toContain('Choose a password with at least 8 characters.');
    expect(document.activeElement).toBe(field);
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    expect(mockAuthSvc.resetPassword).not.toHaveBeenCalled();
    fixture.nativeElement.remove();
  });

  it('should submit new password, show success, and navigate', async () => {
    await component.ngOnInit(); // to set the code
    component.form.password().value.set('validPassword123');

    await component.submit();

    expect(mockAuthSvc.resetPassword).toHaveBeenCalledWith({
      code: 'mock-reset-code',
      password: 'validPassword123',
    });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Password reset. Sign in with your new password.');
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('signin');
  });

  it('asks for a new link when the server says the link is dead', async () => {
    await component.ngOnInit();
    mockAuthSvc.resetPassword.mockRejectedValue(
      serverError('PRECONDITION_FAILED', 'This password reset link is invalid or has expired. Request a new one.'),
    );

    component.form.password().value.set('validPassword123');
    await component.submit();

    expect(component['error']()).toBe(true);
    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
  });

  it('keeps the form after a rejected password and accepts a better one with the same code', async () => {
    const message = 'This password has appeared in a known data breach. Choose a different password.';
    mockAuthSvc.resetPassword.mockRejectedValueOnce(serverError('BAD_REQUEST', message));
    fixture.detectChanges();

    component.form.password().value.set('breachedPassword1');
    await component.submit();
    fixture.detectChanges();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(message);
    expect(fixture.nativeElement.querySelector('input[type="password"]')).not.toBeNull();

    component.form.password().value.set('betterPassword456');
    await component.submit();

    expect(mockAuthSvc.resetPassword).toHaveBeenLastCalledWith({
      code: 'mock-reset-code',
      password: 'betterPassword456',
    });
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('signin');
  });

  it('keeps the form when the server cannot be reached', async () => {
    await component.ngOnInit();
    mockAuthSvc.resetPassword.mockRejectedValue(new TRPCClientError('Failed to fetch'));

    component.form.password().value.set('validPassword123');
    await component.submit();

    expect(component['error']()).toBe(false);
  });
});
