import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { MailboxSyncSettings } from './mailbox-sync/mailbox-sync-settings';

const CONNECTED = { configured: true, connected: true, googleEmail: 'a@example.com', msEmail: 'a@example.com' };
/** The mailbox of a second campaign, for the page that moves to it while a question is open. */
const OTHER = { ...CONNECTED, googleEmail: 'b@example.com', msEmail: 'b@example.com' };

describe.each([
  { provider: 'Google', router: 'googleSync' },
  { provider: 'Microsoft', router: 'msSync' },
])('$router settings', ({ provider, router }) => {
  const disconnect = vi.fn();
  const status = vi.fn();
  const resetSync = vi.fn();
  const syncNow = vi.fn();
  const confirm = vi.fn();
  /** The selected campaign. */
  const active = signal('1');

  async function open() {
    TestBed.configureTestingModule({
      imports: [MailboxSyncSettings],
      providers: [
        { provide: Router, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: () => Promise.resolve(), activeCampaignId: active, campaigns: () => [] },
        },
      ],
    });
    const fixture = TestBed.createComponent(MailboxSyncSettings);
    fixture.componentRef.setInput('provider', provider);
    Object.assign(fixture.componentInstance, {
      api: {
        [router]: {
          getConnectionStatus: { query: status },
          disconnect: { mutate: disconnect },
          resetSync: { mutate: resetSync },
          syncNow: { mutate: syncNow },
        },
      },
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
    active.set('1');
    status.mockResolvedValue(CONNECTED);
    disconnect.mockResolvedValue({ success: true });
  });

  // Q8: the campaign was read after the question, so a page that had moved to another campaign's
  // mailbox while the question was open disconnected or reset that one.
  describe('when the page shows another campaign by the time of the answer', () => {
    beforeEach(() => {
      status.mockImplementation((input: { campaignId: string }) =>
        Promise.resolve(input.campaignId === '1' ? CONNECTED : OTHER),
      );
    });

    it('disconnects the mailbox the question named, and leaves the one on screen connected', async () => {
      const { page, press, settle, dialog } = await open();
      await press('Disconnect');
      active.set('2');
      await settle();
      await settle();
      expect(dialog.textContent).toContain('a@example.com');

      await press('Disconnect', dialog);

      expect(disconnect.mock.calls).toEqual([[{ campaignId: '1', removeLocalEmails: false }]]);
      expect(page.textContent).toContain('b@example.com');
      expect(page.textContent).toContain('Connected');
    });

    it('re-syncs the mailbox that was on screen when the button was pressed', async () => {
      resetSync.mockResolvedValue({ success: true });
      syncNow.mockResolvedValue({ success: true });
      const { page, press, settle } = await open();
      confirm.mockImplementation(async () => {
        active.set('2');
        await settle();
        await settle();
        return true;
      });

      await press('Re-sync recent mail');
      await settle();

      expect(resetSync.mock.calls).toEqual([[{ campaignId: '1' }]]);
      expect(syncNow.mock.calls).toEqual([[{ campaignId: '1' }]]);
      expect(page.textContent).toContain('b@example.com');
      // The other mailbox is not shown as syncing: its buttons stay enabled.
      const again = Array.from(page.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Re-sync recent mail',
      );
      expect(again?.disabled).toBe(false);
    });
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
