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
  const add = vi.fn();
  const close = vi.fn();
  const saved = vi.fn();
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const settings = { load: vi.fn(), getValue: vi.fn() };
  let myRole: string;
  let campaigns: { id: string; name: string; kind: string; status: string }[];

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  /** The input or menu with this label. */
  const field = (label: string): HTMLInputElement | HTMLSelectElement => {
    const found = [...page().querySelectorAll('label')].find((l) => l.textContent?.trim().startsWith(label));
    const control =
      found?.querySelector<HTMLInputElement>('input, select') ??
      page().querySelector<HTMLInputElement>(`#${found?.htmlFor || 'none'}`);
    if (!control) throw new Error(`no field "${label}"`);
    return control;
  };
  const enter = (label: string, value: string): void => {
    const control = field(label);
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
  };
  const send = async (): Promise<void> => {
    page()
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  const open = async (): Promise<void> => {
    fixture.componentInstance.open();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  const enterPerson = (): void => {
    enter('Email', ' new@example.com ');
    enter('First name', 'New');
    enter('Last name', 'Person');
  };

  beforeEach(() => {
    vi.resetAllMocks();
    myRole = 'admin';
    campaigns = [
      { id: '1', name: 'Office', kind: 'office', status: 'active' },
      { id: '7', name: 'Election', kind: 'election', status: 'active' },
      { id: '8', name: 'Old election', kind: 'election', status: 'archived' },
    ];
    add.mockResolvedValue({});
    settings.load.mockResolvedValue({});
    TestBed.configureTestingModule({
      imports: [InviteUserDialog],
      providers: [
        { provide: UserAdminService, useValue: { add } },
        { provide: AuthService, useValue: { getUser: () => ({ id: '1', role: myRole }) } },
        { provide: SettingsService, useValue: settings },
        { provide: AlertService, useValue: alerts },
        {
          provide: CampaignContextService,
          useValue: { campaigns: () => campaigns, ensureLoaded: () => Promise.resolve() },
        },
      ],
    });
    fixture = TestBed.createComponent(InviteUserDialog);
    fixture.componentInstance.saved.subscribe(saved);
    fixture.detectChanges();
    // The test browser has no dialogs.
    const dialog = page().querySelector('dialog');
    if (dialog) Object.assign(dialog, { showModal: () => dialog.setAttribute('open', ''), close });
  });

  it('invites an editor to the campaign that was chosen, once, and closes', async () => {
    await open();
    enterPerson();
    enter('Campaign', '7');
    await send();
    expect(add.mock.calls).toEqual([
      [{ email: 'new@example.com', first_name: 'New', last_name: 'Person', role: 'user', campaign_id: '7' }],
    ]);
    expect(alerts.showSuccess).toHaveBeenCalledWith('Invitation sent to new@example.com');
    expect(saved).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('states the price of a user past the included seats, and sends that it was agreed to', async () => {
    fixture.componentRef.setInput('seatUsage', {
      plan: 'movement',
      seatLimit: 5,
      seatsUsed: 5,
      nextSeatCost: '$20 a month',
    });
    await open();
    expect(page().textContent).toContain('This user adds $20 a month');
    expect(page().textContent).toContain('Add user for $20 a month');
    enterPerson();
    await send();
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ confirm_extra_seat: true }));
  });

  it('ties an admin to no campaign, also when one was chosen before the role', async () => {
    await open();
    enterPerson();
    enter('Campaign', '7');
    enter('Role', 'admin');
    await send();
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role: 'admin', campaign_id: null }));
  });

  it('offers no archived campaign', async () => {
    await open();
    expect([...(field('Campaign') as HTMLSelectElement).options].map((o) => o.text.trim())).toEqual([
      'Office',
      'Election',
    ]);
  });

  it.each([
    ['admin', false],
    ['owner', true],
  ])('lets an %s invite an owner: %s', async (role, offered) => {
    myRole = role;
    fixture = TestBed.createComponent(InviteUserDialog);
    fixture.detectChanges();
    expect([...(field('Role') as HTMLSelectElement).options].some((o) => o.value === 'owner')).toBe(offered);
  });

  it.each([
    ['no email address', 'Email', ''],
    ['an email address that is not one', 'Email', 'new@'],
    ['no first name', 'First name', ''],
  ])('sends nothing with %s', async (_case, label, value) => {
    await open();
    enterPerson();
    enter(label, value);
    await send();
    expect(add).not.toHaveBeenCalled();
  });

  it('stays open with what was typed, and can be sent again, when the invitation is refused', async () => {
    add.mockRejectedValueOnce(new Error('offline'));
    await open();
    enterPerson();
    await send();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(saved).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(field('First name').value).toBe('New');
    await send();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('starts empty for the next person', async () => {
    await open();
    enterPerson();
    enter('Role', 'admin');
    await send();
    await open();
    expect([field('Email').value, field('First name').value, field('Role').value]).toEqual(['', '', 'user']);
  });

  it.each([
    ['viewer', 'viewer'],
    ['superuser', 'user'],
  ])('starts with the role of the workspace settings: %s gives %s', async (stored, shown) => {
    settings.getValue.mockReturnValue(stored);
    await open();
    expect(field('Role').value).toBe(shown);
  });

  it('keeps the role that was chosen before the settings arrived', async () => {
    let arrive = (): void => undefined;
    settings.load.mockReturnValue(new Promise<void>((resolve) => (arrive = resolve)));
    settings.getValue.mockReturnValue('admin');
    await open();
    enterPerson();
    enter('Role', 'viewer');
    arrive();
    await new Promise((resolve) => setTimeout(resolve));
    await send();
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role: 'viewer' }));
  });
});

describe('InviteUserDialog, leaving it', () => {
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
