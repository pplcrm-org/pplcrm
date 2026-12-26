import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { SettingsService } from '../../settings/services/settings-service';
import { UserAdminService } from '../services/useradmin-service';
import { InviteUserDialog } from './invite-user-dialog';

describe('InviteUserDialog', () => {
  let fixture: ComponentFixture<InviteUserDialog>;
  const confirm = vi.fn();

  const dialog = (): HTMLDialogElement => fixture.nativeElement.querySelector('dialog');
  const role = (): HTMLSelectElement => fixture.nativeElement.querySelector('select');

  async function cancel(): Promise<void> {
    await fixture.whenStable();
    [...dialog().querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Cancel')?.click();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    stubDialogMethods();
    confirm.mockReset();
    TestBed.configureTestingModule({
      imports: [InviteUserDialog],
      providers: [
        { provide: UserAdminService, useValue: {} },
        { provide: AuthService, useValue: { getUser: () => ({ id: '1', role: 'owner' }) } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        // The workspace invites new people as viewers.
        { provide: SettingsService, useValue: { load: () => Promise.resolve({}), getValue: () => 'viewer' } },
        { provide: CampaignContextService, useValue: { campaigns: signal([]), ensureLoaded: () => Promise.resolve() } },
      ],
    });
    fixture = TestBed.createComponent(InviteUserDialog);
    fixture.autoDetectChanges();
    fixture.componentInstance.open();
    await vi.waitFor(() => expect(role().value).toBe('viewer'));
  });

  it('closes without a question when nothing was entered, also after the default role arrived', async () => {
    await cancel();
    expect(confirm).not.toHaveBeenCalled();
    expect(dialog().open).toBe(false);
  });

  it('asks before it drops what was typed, and keeps it when the person stays', async () => {
    const email = dialog().querySelector('input');
    if (!email) throw new Error('No email field');
    email.value = 'ada@example.org';
    email.dispatchEvent(new Event('input'));

    confirm.mockResolvedValue(false);
    await cancel();
    expect(confirm).toHaveBeenCalledOnce();
    expect(dialog().open).toBe(true);
    expect(email.value).toBe('ada@example.org');

    confirm.mockResolvedValue(true);
    await cancel();
    await vi.waitFor(() => expect(dialog().open).toBe(false));
  });
});
