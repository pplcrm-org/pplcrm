import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ResetPasswordPage } from './reset-password-page';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('ResetPasswordPage', () => {
  let component: ResetPasswordPage;
  let fixture: ComponentFixture<ResetPasswordPage>;

  let mockAuthSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;

  beforeEach(async () => {
    mockAuthSvc = {
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      alertList: vi.fn().mockReturnValue([]),
    };

    await TestBed.configureTestingModule({
      imports: [ResetPasswordPage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: AlertService, useValue: mockAlertSvc },
      ],
    }).compileComponents();

    mockRouter = TestBed.inject(Router);
    vi.spyOn(mockRouter, 'navigateByUrl').mockResolvedValue(true as any);

    fixture = TestBed.createComponent(ResetPasswordPage);
    component = fixture.componentInstance;
  });

  it('should block submit and show error if email is empty', async () => {
    await component.submit();
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Enter a valid email address.');
    expect(mockAuthSvc.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('should block submit and show error if email is invalid format', async () => {
    component.email.value.set('invalid');
    await component.submit();
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Enter a valid email address.');
    expect(mockAuthSvc.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('stays on the page and says to check the email', async () => {
    component.email.value.set('test@example.com');
    await component.submit();
    fixture.detectChanges();

    expect(mockAuthSvc.sendPasswordResetEmail).toHaveBeenCalledWith({ email: 'test@example.com' });
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('h1')?.textContent).toBe('Check your email');
    expect(page.querySelector('a[href="/signin"]')).not.toBeNull();
  });

  it('should handle service rejection gracefully', async () => {
    const errorMsg = 'We couldn’t find that user. They may have been deleted.';
    mockAuthSvc.sendPasswordResetEmail.mockRejectedValue(new Error(errorMsg));

    component.email.value.set('test@example.com');
    await component.submit();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(errorMsg);
  });
});
