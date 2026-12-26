import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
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

  // F1:ADM-16: each save sent every switch as shown, so the next one stored the refused value.
  it('does not store a refused switch with the save of another switch', async () => {
    const stored: Record<string, boolean> = { task_due: true, export_ready: true };
    let refuse: (reason: Error) => void = () => undefined;
    users.updateUserProfile
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = reject)))
      .mockImplementation(async (_id: string, change: { notification_preferences: Record<string, boolean> }) => {
        Object.assign(stored, change.notification_preferences);
      });

    dialog.toggle('task_due');
    dialog.toggle('export_ready');
    await vi.waitFor(() => expect(users.updateUserProfile).toHaveBeenCalled());
    refuse(new Error('Could not reach the server'));
    await vi.waitFor(() => expect(stored['export_ready']).toBe(false));

    expect(dialog.isOn('export_ready')).toBe(false);
    expect(dialog.isOn('task_due')).toBe(true);
    expect(stored['task_due']).toBe(true);
  });

  it('does not store a switch before its own save, because that save can still be refused', async () => {
    const sent: Record<string, boolean>[] = [];
    users.updateUserProfile.mockImplementation(
      async (_id: string, change: { notification_preferences: Record<string, boolean> }) => {
        if (sent.push(change.notification_preferences) === 2) throw new Error('refused');
      },
    );

    dialog.toggle('task_due');
    dialog.toggle('export_ready');
    await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledWith('refused'));

    expect(sent[0]).toMatchObject({ task_due: false, export_ready: true });
    expect(dialog.isOn('task_due')).toBe(false);
    expect(dialog.isOn('export_ready')).toBe(true);
  });

  it('leaves a switch where the person put it last when an earlier save of it is refused', async () => {
    users.updateUserProfile.mockRejectedValueOnce(new Error('refused')).mockResolvedValue(undefined);

    dialog.toggle('task_due'); // off, refused
    dialog.toggle('task_due'); // on
    dialog.toggle('task_due'); // off
    await vi.waitFor(() => expect(users.updateUserProfile).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(dialog.savedJustNow()).toBe(true));

    expect(users.updateUserProfile.mock.calls.at(-1)?.[1].notification_preferences.task_due).toBe(false);
    expect(dialog.isOn('task_due')).toBe(false);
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
      expect(fixture.nativeElement.textContent).toContain('We couldn’t load your settings');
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
    expect(fixture.nativeElement.textContent).not.toContain('We couldn’t load your settings');
    switches()[0]?.click();
    await vi.waitFor(() => expect(users.updateUserProfile).toHaveBeenCalledTimes(1));
  });

  // F1:ADM-16: the profile was read once and never again.
  it('takes the missing mobile number note away once a number is on the profile', async () => {
    auth.getCurrentUser.mockResolvedValue({ id: '1' });
    users.getProfileById.mockResolvedValueOnce({ id: '1', mobile: null, notification_preferences: {} });
    users.getProfileById.mockResolvedValueOnce({ id: '1', mobile: '+16135550100', notification_preferences: {} });
    const { fixture } = openDialog();
    const text = () => {
      fixture.detectChanges();
      return String(fixture.nativeElement.textContent);
    };
    await vi.waitFor(() => expect(text()).toContain('Text alerts need a mobile number.')); // control

    fixture.componentRef.setInput('open', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('open', true);
    await vi.waitFor(() => expect(text()).not.toContain('Text alerts need a mobile number.'));
  });

  it('offers a Viewer no alert about work that only an editor does', async () => {
    TestBed.overrideProvider(CAN_WRITE, { useValue: signal(false) });
    auth.getCurrentUser.mockResolvedValue({ id: '1' });
    users.getProfileById.mockResolvedValue({ id: '1', mobile: null, notification_preferences: {} });
    const { fixture, switches } = openDialog();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(switches().every((box) => !box.disabled)).toBe(true);
    });
    const text = String(fixture.nativeElement.textContent);
    expect(text).toContain('Task assigned');
    expect(text).not.toContain('Volunteer waiting for approval');
    expect(text).not.toContain('Text alerts need a mobile number.');
  });

  it('reads the profile after a save that is still running, so the reopened dialog shows the new value', async () => {
    auth.getCurrentUser.mockResolvedValue({ id: '1' });
    let taskDue = true;
    let finish: () => void = () => undefined;
    users.getProfileById.mockImplementation(async () => ({ id: '1', notification_preferences: { task_due: taskDue } }));
    users.updateUserProfile.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            taskDue = false;
            resolve();
          };
        }),
    );
    const { fixture } = openDialog();
    const dialog: any = fixture.componentInstance;
    await vi.waitFor(() => expect(dialog.canEditNotifications()).toBe(true));

    dialog.toggle('task_due');
    fixture.componentRef.setInput('open', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish();
    await vi.waitFor(() => expect(users.getProfileById).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(dialog.canEditNotifications()).toBe(true));
    expect(dialog.isOn('task_due')).toBe(false);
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
