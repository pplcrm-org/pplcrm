import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ThemeService } from '../../../layout/theme/theme-service';
import { UserService } from '../../../services/user.service';
import { PersonalSettingsDialog } from './personal-settings-dialog';

describe('PersonalSettingsDialog notification switches', () => {
  const users = { getProfileById: vi.fn(), updateUserProfile: vi.fn() };
  const alerts = { showError: vi.fn() };
  let dialog: any;

  beforeEach(async () => {
    vi.resetAllMocks();
    users.getProfileById.mockResolvedValue({ id: '1', notification_preferences: { task_due: true } });
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { getCurrentUser: vi.fn().mockResolvedValue({ id: '1' }) } },
        { provide: UserService, useValue: users },
        { provide: AlertService, useValue: alerts },
        { provide: ThemeService, useValue: {} },
      ],
    });
    TestBed.overrideComponent(PersonalSettingsDialog, { set: { template: '', imports: [] } });
    dialog = TestBed.createComponent(PersonalSettingsDialog).componentInstance;
    await dialog.load();
  });

  it('puts the switch back when the save fails', async () => {
    users.updateUserProfile.mockRejectedValue(new Error('Could not reach the server'));

    dialog.toggle('task_due');
    expect(dialog.isOn('task_due')).toBe(false);

    await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledWith('Could not reach the server'));
    expect(dialog.isOn('task_due')).toBe(true);
  });

  it('keeps the switch where it is when the save succeeds', async () => {
    users.updateUserProfile.mockResolvedValue(undefined);

    dialog.toggle('task_due');
    await vi.waitFor(() => expect(dialog.savedJustNow()).toBe(true));
    expect(dialog.isOn('task_due')).toBe(false);
  });
});

// frontend-a-11: getCurrentUser() answers null on a failed request, and the switches then moved on
// screen without saving anything.
describe('PersonalSettingsDialog when the user record does not load', () => {
  const auth = { getCurrentUser: vi.fn() };
  const users = { getProfileById: vi.fn(), updateUserProfile: vi.fn() };
  const alerts = { showError: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    users.getProfileById.mockResolvedValue({ id: '1', notification_preferences: { task_due: true } });
    users.updateUserProfile.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: UserService, useValue: users },
        { provide: AlertService, useValue: alerts },
        { provide: ThemeService, useValue: { getPreference: () => 'light' } },
      ],
    });
    TestBed.overrideComponent(PersonalSettingsDialog, { set: { imports: [], schemas: [NO_ERRORS_SCHEMA] } });
  });

  function openDialog() {
    const fixture = TestBed.createComponent(PersonalSettingsDialog);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    const switches = (): HTMLInputElement[] =>
      Array.from(fixture.nativeElement.querySelectorAll('input[type="checkbox"]'));
    return { fixture, switches };
  }

  it('says so, disables the switches, and loads again on the next opening', async () => {
    auth.getCurrentUser.mockResolvedValueOnce(null);
    const { fixture, switches } = openDialog();
    expect(switches().length).toBeGreaterThan(0);
    expect(switches().every((box) => box.disabled)).toBe(true);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("Couldn't load your settings");
    });
    expect(switches().every((box) => box.disabled)).toBe(true);
    // A failure must not start another request by itself.
    expect(auth.getCurrentUser).toHaveBeenCalledTimes(1);

    auth.getCurrentUser.mockResolvedValue({ id: '1' });
    fixture.componentRef.setInput('open', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(switches().every((box) => !box.disabled)).toBe(true);
    });

    expect(auth.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.textContent).not.toContain("Couldn't load your settings");
    switches()[0]?.click();
    await vi.waitFor(() => expect(users.updateUserProfile).toHaveBeenCalledTimes(1));
  });

  it('keeps the switches disabled while the load is running', async () => {
    let answer: (user: unknown) => void = () => undefined;
    auth.getCurrentUser.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { fixture, switches } = openDialog();
    expect(switches().every((box) => box.disabled)).toBe(true);

    answer({ id: '1' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(switches().every((box) => !box.disabled)).toBe(true);
    });
  });
});
