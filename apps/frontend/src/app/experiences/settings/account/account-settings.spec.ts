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
  const readStatus = vi.fn();
  const change = { pauseTenant: vi.fn(), resumeTenant: vi.fn(), cancelTenantDeletion: vi.fn() };

  async function open(
    role: string,
    overrides: Record<string, unknown> = {},
    firstReadFails?: Error,
  ): Promise<HTMLElement> {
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
    readStatus.mockReset().mockResolvedValue({ ...status, ...overrides });
    if (firstReadFails) readStatus.mockRejectedValueOnce(firstReadFails);
    Object.defineProperty(fixture.componentInstance, 'api', {
      value: {
        auth: {
          getTenantAccountStatus: { query: readStatus },
          scheduleTenantDeletion: { mutate: schedule },
          pauseTenant: { mutate: change.pauseTenant },
          resumeTenant: { mutate: change.resumeTenant },
          cancelTenantDeletion: { mutate: change.cancelTenantDeletion },
        },
      },
    });
    fixture.autoDetectChanges();
    await vi.waitFor(() => expect(fixture.nativeElement.querySelector('button, h3')).not.toBeNull());
    return fixture.nativeElement as HTMLElement;
  }

  const buttons = (page: HTMLElement): string[] =>
    Array.from(page.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());

  const press = async (page: HTMLElement, label: string): Promise<void> => {
    const button = Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`no button "${label}"`);
    button.click();
    await new Promise((resolve) => setTimeout(resolve));
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    Object.values(change).forEach((send) => send.mockReset());
  });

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

  it('says when the status could not be read, and reads it on Try again', async () => {
    const page = await open('owner', {}, new Error('offline'));
    expect(page.textContent).toContain('We couldn’t load your account status.');
    expect(buttons(page)).toEqual(['Try again']);

    page.querySelector('button')?.click();
    await vi.waitFor(() => expect(buttons(page)).toEqual(['Pause account', 'Delete account permanently']));
  });

  it('still lets an admin reactivate a paused account and cancel a deletion', async () => {
    const soon = new Date(Date.now() + 3_600_000);
    const page = await open('admin', { paused_at: new Date(), deletion_scheduled_at: soon });
    expect(buttons(page)).toEqual(['Reactivate account', 'Cancel deletion']);
  });

  it.each(['delete', 'yes', '', null])('schedules nothing when "%s" is typed instead of DELETE', async (typed) => {
    const page = await open('owner');
    const dialog = TestBed.inject(ConfirmDialogService);
    vi.mocked(dialog.confirm).mockResolvedValue(true);
    vi.mocked(dialog.prompt).mockResolvedValue(typed);
    await press(page, 'Delete account permanently');
    expect(dialog.prompt).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(ReauthService).request()).toBeNull();
    expect(schedule).not.toHaveBeenCalled();
    expect(TestBed.inject(AuthService).signOut).not.toHaveBeenCalled();
  });

  const paused = { paused_at: '2026-05-01T12:00:00Z' };
  const ending = { deletion_scheduled_at: '2026-06-01T12:00:00Z' };

  describe.each([
    ['Pause account', 'pauseTenant', {}],
    ['Reactivate account', 'resumeTenant', paused],
    ['Cancel deletion', 'cancelTenantDeletion', ending],
  ] as const)('%s', (label, request, state) => {
    it('asks first, and is sent once', async () => {
      const page = await open('owner', state);
      const { confirm } = TestBed.inject(ConfirmDialogService);
      vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValue(true);
      await press(page, label);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(change[request], 'the question was refused').not.toHaveBeenCalled();
      await press(page, label);
      const sent = Object.entries(change).filter(([, send]) => send.mock.calls.length > 0);
      expect(sent.map(([name, send]) => [name, send.mock.calls.length])).toEqual([[request, 1]]);
    });

    it('neither signs out nor reports success when the server refuses it, and can be tried again', async () => {
      const page = await open('owner', state);
      vi.mocked(TestBed.inject(ConfirmDialogService).confirm).mockResolvedValue(true);
      change[request].mockRejectedValue(new Error('offline'));
      await press(page, label);
      const alerts = TestBed.inject(AlertService);
      expect(alerts.showError).toHaveBeenCalledTimes(1);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(TestBed.inject(AuthService).signOut).not.toHaveBeenCalled();
      await press(page, label);
      expect(change[request]).toHaveBeenCalledTimes(2);
    });
  });

  it('signs out after a pause, because nobody has access any more', async () => {
    const page = await open('owner');
    vi.mocked(TestBed.inject(ConfirmDialogService).confirm).mockResolvedValue(true);
    await press(page, 'Pause account');
    expect(TestBed.inject(AuthService).signOut).toHaveBeenCalledTimes(1);
  });
});
