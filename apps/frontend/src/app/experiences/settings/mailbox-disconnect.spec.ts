import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { GoogleSyncSettings } from './google-sync/google-sync-settings';
import { MsSyncSettings } from './ms-sync/ms-sync-settings';

const CONNECTED = { configured: true, connected: true, googleEmail: 'a@example.com', msEmail: 'a@example.com' };

describe.each([
  { component: GoogleSyncSettings, router: 'googleSync' },
  { component: MsSyncSettings, router: 'msSync' },
])('$router settings', ({ component, router }) => {
  const disconnect = vi.fn();
  const status = vi.fn();

  async function open() {
    TestBed.configureTestingModule({
      imports: [component],
      providers: [
        { provide: Router, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: {} },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => '1', campaigns: () => [] },
        },
      ],
    });
    const fixture = TestBed.createComponent<GoogleSyncSettings | MsSyncSettings>(component);
    Object.assign(fixture.componentInstance, {
      api: { [router]: { getConnectionStatus: { query: status }, disconnect: { mutate: disconnect } } },
    });
    const page = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await settle();
    const press = async (name: string, within: Element = page): Promise<void> => {
      const button = Array.from(within.querySelectorAll('button')).find((b) => b.textContent?.trim() === name);
      if (!button) throw new Error(`No ${name} button`);
      button.click();
      await settle();
    };
    return { page, press, settle, dialog: page.querySelector('dialog')! };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    stubDialogMethods();
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    status.mockResolvedValue(CONNECTED);
    disconnect.mockResolvedValue({ success: true });
  });

  // Finding 14: Escape on the second of two questions meant "keep the emails" and disconnected anyway.
  it('changes nothing on Escape or Cancel', async () => {
    const { page, press, settle, dialog } = await open();
    await press('Disconnect');
    expect(dialog.open).toBe(true);
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await settle();
    expect(dialog.open).toBe(false);

    await press('Disconnect');
    await press('Cancel', dialog);
    expect(dialog.open).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    expect(page.textContent).toContain('Connected');
  });

  it.each([
    [false, 'Disconnect'],
    [true, 'Disconnect and delete emails'],
  ])('asks once, and deletes the synced emails only when that box is ticked (%s)', async (tick, name) => {
    const { press, settle, dialog } = await open();
    await press('Disconnect');
    if (tick) dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await settle();
    await press(name, dialog);
    expect(disconnect).toHaveBeenCalledExactlyOnceWith({ campaignId: '1', removeLocalEmails: tick });
  });

  it('starts with the box empty each time', async () => {
    const { press, settle, dialog } = await open();
    const box = dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    await press('Disconnect');
    box.click();
    await settle();
    await press('Cancel', dialog);
    await press('Disconnect');
    expect(box.checked).toBe(false);
  });

  // Finding 16
  it('does not say "not connected" when the status cannot be read, and can check again', async () => {
    status.mockRejectedValueOnce(new Error('offline'));
    const { page, press } = await open();
    expect(page.textContent).toMatch(/We couldn’t check the (Google|Microsoft) connection\./);
    expect(page.textContent).not.toMatch(/Connect (Google|Microsoft) account/);
    await press('Try again');
    expect(page.textContent).toContain('a@example.com');
  });
});
