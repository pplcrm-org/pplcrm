import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { VerifySenderEmailPage } from './verify-sender-email-page';
import { SettingsService } from '../../experiences/settings/services/settings-service';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TRPCClientError } from '@trpc/client';

describe('VerifySenderEmailPage', () => {
  let component: VerifySenderEmailPage;
  let fixture: ComponentFixture<VerifySenderEmailPage>;

  let mockSettingsSvc: any;
  let mockRoute: any;

  beforeEach(async () => {
    mockSettingsSvc = {
      verifySenderEmail: vi.fn(),
    };

    mockRoute = {
      snapshot: {
        queryParamMap: {
          get: vi.fn().mockReturnValue('mock-jwt-token'),
        },
      },
    };

    await TestBed.configureTestingModule({
      imports: [VerifySenderEmailPage],
      providers: [
        provideRouter([]),
        { provide: SettingsService, useValue: mockSettingsSvc },
        { provide: ActivatedRoute, useValue: mockRoute },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VerifySenderEmailPage);
    component = fixture.componentInstance;
  });

  // ngOnInit kicks off async work without returning a promise, so trigger it
  // through change detection (inside the zone) and wait for stability.
  const runInit = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
  };

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should show error state if token is missing from URL', async () => {
    mockRoute.snapshot.queryParamMap.get.mockReturnValue(null);
    await runInit();

    expect(component['status']()).toBe('error');
    expect(component['errorMessage']()).toBe('This link is incomplete. Open the full link in your verification email.');
    expect(mockSettingsSvc.verifySenderEmail).not.toHaveBeenCalled();
  });

  it('should call verifySenderEmail and show success when token is valid', async () => {
    mockSettingsSvc.verifySenderEmail.mockResolvedValue({
      success: true,
      email: 'test@example.com',
    });

    await runInit();

    expect(mockSettingsSvc.verifySenderEmail).toHaveBeenCalledWith('mock-jwt-token');
    expect(component['status']()).toBe('success');
    expect(component['verifiedEmail']()).toBe('test@example.com');
  });

  it('should show error when verification returns false', async () => {
    mockSettingsSvc.verifySenderEmail.mockResolvedValue({
      success: false,
    });

    await runInit();

    expect(component['status']()).toBe('error');
    expect(component['errorMessage']()).toBe('This verification link no longer works.');
  });

  const refusal = (code: string, message: string) =>
    Object.assign(new TRPCClientError(message), { data: { code, httpStatus: 400 } });

  it('says why when the server refused the link, with no button to try again', async () => {
    mockSettingsSvc.verifySenderEmail.mockRejectedValue(refusal('BAD_REQUEST', 'Link expired'));

    await runInit();

    expect(component['status']()).toBe('error');
    expect(component['errorMessage']()).toBe('Link expired');
  });

  it.each([
    ['a server fault', refusal('INTERNAL_SERVER_ERROR', 'relation "settings" does not exist')],
    ['no connection', new TRPCClientError('Failed to fetch')],
  ])('offers to try again after %s, and then uses the same link', async (_name, error) => {
    mockSettingsSvc.verifySenderEmail.mockRejectedValueOnce(error);
    mockSettingsSvc.verifySenderEmail.mockResolvedValue({ success: true, email: 'test@example.com' });
    await runInit();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    expect(host.textContent).not.toMatch(/Verification failed|relation|Failed to fetch/);
    const retry = host.querySelector('button');
    expect(retry?.textContent).toContain('Try again');
    retry?.click();
    await fixture.whenStable();
    expect(mockSettingsSvc.verifySenderEmail).toHaveBeenCalledTimes(2);
    expect(component['status']()).toBe('success');
  });
});
