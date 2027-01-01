import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceAddressCheck, WorkspaceAddressDetail } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../services/settings-service';
import { WorkspaceAddress } from './workspace-address';

const DETAIL: WorkspaceAddressDetail = { slug: 'grace-chapel', baseDomain: 'pplforms.com', former: [], changesLeft: 3 };

describe('WorkspaceAddress', () => {
  let fixture: ComponentFixture<WorkspaceAddress>;
  const settings = {
    getWorkspaceAddress: vi.fn<() => Promise<WorkspaceAddressDetail>>(),
    checkWorkspaceAddress: vi.fn<(slug: string) => Promise<WorkspaceAddressCheck>>(),
    changeWorkspaceAddress: vi.fn<(slug: string) => Promise<WorkspaceAddressDetail>>(),
    refresh: vi.fn(),
  };
  const auth = { getCurrentUser: vi.fn() };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn<(options: { title: string; message: string }) => Promise<boolean>>() };

  const page = (): HTMLElement => fixture.nativeElement;
  const box = (): HTMLInputElement => {
    const input = page().querySelector('input');
    if (!input) throw new Error('No address box');
    return input;
  };
  const button = (): HTMLButtonElement => {
    const found = Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.includes('Change address'));
    if (!found) throw new Error('No Change address button');
    return found;
  };
  const status = (): string => page().querySelector('[data-testid="address-status"]')?.textContent?.trim() ?? '';
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const type = (value: string): void => {
    box().value = value;
    box().dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };
  /** Opens the block and waits for the address to load. */
  const open = async (detail: WorkspaceAddressDetail = DETAIL): Promise<void> => {
    settings.getWorkspaceAddress.mockResolvedValue(detail);
    fixture = TestBed.createComponent(WorkspaceAddress);
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    settings.checkWorkspaceAddress.mockImplementation((slug) => Promise.resolve({ available: true, slug }));
    settings.changeWorkspaceAddress.mockImplementation((slug) =>
      Promise.resolve({ ...DETAIL, slug, former: ['grace-chapel'], changesLeft: 2 }),
    );
    settings.refresh.mockResolvedValue({});
    auth.getCurrentUser.mockResolvedValue(null);
    dialogs.confirm.mockResolvedValue(true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [WorkspaceAddress],
      providers: [
        { provide: SettingsService, useValue: settings },
        { provide: AuthService, useValue: auth },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
      ],
    });
  });

  it('shows the address in use, with nothing to change yet', async () => {
    await open();

    expect(box().value).toBe('grace-chapel');
    expect(page().textContent).toContain('.pplforms.com');
    expect(button().disabled).toBe(true);
    expect(status()).toBe('');
    expect(page().querySelector('[data-testid="former-addresses"]')).toBeNull();
    expect(page().querySelector('[data-testid="address-limit"]')).toBeNull();
  });

  it('offers to try again when the address cannot be loaded', async () => {
    settings.getWorkspaceAddress.mockRejectedValue(new Error('offline'));
    fixture = TestBed.createComponent(WorkspaceAddress);
    fixture.detectChanges();
    await settle();

    expect(page().textContent).toContain('We couldn’t load your web address.');
    expect(page().querySelector('input')).toBeNull();
  });

  it('says what is wrong with the writing and does not offer the change', async () => {
    await open();
    type('grace chapel');

    expect(status()).toBe('Use only letters, numbers and hyphens, with no hyphen at the start or the end.');
    expect(button().disabled).toBe(true);
    expect(settings.checkWorkspaceAddress).not.toHaveBeenCalled();
  });

  it('does not change to an address that is taken', async () => {
    settings.checkWorkspaceAddress.mockResolvedValue({
      available: false,
      slug: 'riverside',
      message: 'That address is already in use. Try another.',
    });
    await open();
    type('riverside');
    button().click();
    await settle();

    expect(status()).toBe('That address is already in use. Try another.');
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(settings.changeWorkspaceAddress).not.toHaveBeenCalled();
  });

  it('asks first, naming both addresses, and changes nothing when the answer is no', async () => {
    dialogs.confirm.mockResolvedValue(false);
    await open();
    type('Riverside');
    button().click();
    await settle();

    const asked = dialogs.confirm.mock.calls[0][0];
    expect(asked.title).toBe('Change your address to riverside.pplforms.com?');
    expect(asked.message).toContain('Links to grace-chapel.pplforms.com that you have already shared keep working.');
    expect(settings.changeWorkspaceAddress).not.toHaveBeenCalled();
    expect(box().value).toBe('Riverside');
  });

  it('changes the address, says so, and brings the rest of the app up to date', async () => {
    await open();
    type('riverside');
    button().click();
    await settle();

    expect(settings.changeWorkspaceAddress).toHaveBeenCalledWith('riverside');
    expect(alerts.showSuccess).toHaveBeenCalledWith('Your address is now riverside.pplforms.com.');
    expect(auth.getCurrentUser).toHaveBeenCalled();
    expect(settings.refresh).toHaveBeenCalled();
    expect(box().value).toBe('riverside');
    expect(button().disabled).toBe(true);
    expect(page().querySelector('[data-testid="former-addresses"]')?.textContent).toContain(
      'Links to grace-chapel.pplforms.com still work',
    );
  });

  it('says why the change was refused and keeps what was typed', async () => {
    settings.changeWorkspaceAddress.mockRejectedValue(new Error('That address is already in use. Try another.'));
    await open();
    type('riverside');
    button().click();
    await settle();

    expect(alerts.showError).toHaveBeenCalledWith('That address is already in use. Try another.');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(box().value).toBe('riverside');
  });

  it('says when no more changes are allowed for now', async () => {
    await open({ ...DETAIL, former: ['one', 'two', 'three'], changesLeft: 0 });

    expect(page().querySelector('[data-testid="address-limit"]')?.textContent).toContain(
      'You can still go back to one you used before.',
    );
    expect(page().querySelector('[data-testid="former-addresses"]')?.textContent).toContain(
      'one.pplforms.com, two.pplforms.com, three.pplforms.com',
    );
  });
});
