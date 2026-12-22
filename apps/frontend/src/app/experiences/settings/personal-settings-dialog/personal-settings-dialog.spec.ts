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
