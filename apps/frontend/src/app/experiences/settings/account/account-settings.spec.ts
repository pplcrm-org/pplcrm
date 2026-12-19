import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ReauthService } from '../../../auth/reauth/reauth.service';
import { AccountSettingsComponent } from './account-settings';

describe('AccountSettingsComponent', () => {
  const status = { deletion_scheduled_at: null, suspended_at: null, paused_at: null };

  const schedule = vi.fn().mockResolvedValue({ success: true });

  async function open(role: string, overrides: Record<string, unknown> = {}): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [AccountSettingsComponent],
      providers: [
        {
          provide: AuthService,
          useValue: { getUserSignal: () => signal({ role }), signOut: vi.fn().mockResolvedValue({}) },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), prompt: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(AccountSettingsComponent);
    Object.defineProperty(fixture.componentInstance, 'api', {
      value: {
        auth: {
          getTenantAccountStatus: { query: vi.fn().mockResolvedValue({ ...status, ...overrides }) },
          scheduleTenantDeletion: { mutate: schedule },
        },
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const buttons = (page: HTMLElement): string[] =>
    Array.from(page.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());

  beforeEach(() => TestBed.resetTestingModule());

  it('lets the owner pause and delete the account', async () => {
    expect(buttons(await open('owner'))).toEqual(['Pause account', 'Delete account permanently']);
  });

  it('tells an admin that only the owner can do either', async () => {
    const page = await open('admin');
    expect(buttons(page)).toEqual([]);
    expect(page.textContent).toContain('Only the workspace owner can pause this account.');
    expect(page.textContent).toContain('Only the workspace owner can delete this account.');
  });

  it('asks the owner for a proof before it schedules the deletion', async () => {
    const page = await open('owner');
    const dialog = TestBed.inject(ConfirmDialogService);
    vi.mocked(dialog.confirm).mockResolvedValue(true);
    vi.mocked(dialog.prompt).mockResolvedValue('DELETE');
    const reauth = TestBed.inject(ReauthService);
    const deleteButton = Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.includes('Delete'));

    deleteButton?.click();
    await vi.waitFor(() => expect(reauth.request()).not.toBeNull());
    expect(schedule).not.toHaveBeenCalled();

    const proof = { method: 'password', password: 'pw' } as const;
    await reauth.request()?.attempt(proof);
    expect(schedule).toHaveBeenCalledWith({ reauth: proof }, { context: { skipErrorHandler: true } });
    await vi.waitFor(() => expect(TestBed.inject(AuthService).signOut).toHaveBeenCalled());
  });

  it('still lets an admin reactivate a paused account and cancel a deletion', async () => {
    const soon = new Date(Date.now() + 3_600_000);
    const page = await open('admin', { paused_at: new Date(), deletion_scheduled_at: soon });
    expect(buttons(page)).toEqual(['Reactivate account', 'Cancel deletion']);
  });
});
