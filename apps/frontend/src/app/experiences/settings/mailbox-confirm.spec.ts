import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { MailboxSyncSettings } from './mailbox-sync/mailbox-sync-settings';

/** Everyone with access to the inbox reads a connected mailbox, so the page asks before it connects one. */
describe.each([
  { provider: 'Google', router: 'googleSync', address: 'googleEmail', prefix: 'google' },
  { provider: 'Microsoft', router: 'msSync', address: 'msEmail', prefix: 'ms' },
])('$router: which mailbox to connect', ({ provider, router, address, prefix }) => {
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const query = vi.fn();
  const confirm = vi.fn();
  const cancel = vi.fn();
  const NONE = { configured: true, connected: false, [address]: null, syncing: false, pending: null };
  const waiting = (isOwnLogin: boolean) => ({
    ...NONE,
    pending: { id: '7', email: 'priya@example.com', isOwnLogin },
  });

  beforeEach(() => vi.resetAllMocks());

  async function open() {
    TestBed.configureTestingModule({
      imports: [MailboxSyncSettings],
      providers: [
        { provide: Router, useValue: {} },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => '1', campaigns: () => [] },
        },
      ],
    });
    const fixture = TestBed.createComponent(MailboxSyncSettings);
    fixture.componentRef.setInput('provider', provider);
    Object.assign(fixture.componentInstance, {
      api: {
        [router]: {
          getConnectionStatus: { query },
          confirmConnection: { mutate: confirm },
          cancelConnection: { mutate: cancel },
        },
      },
    });
    const page: HTMLElement = fixture.nativeElement;
    const settled = (check: () => void) =>
      vi.waitFor(() => {
        fixture.detectChanges();
        check();
      });
    await settled(() => expect(page.textContent).not.toContain('Loading connection status'));
    const text = () => (page.textContent ?? '').replace(/\s+/g, ' ');
    const click = (id: string) => page.querySelector<HTMLButtonElement>(`#${prefix}-${id}-btn`)?.click();
    return { text, click, settled };
  }

  it('asks for the shared address before the sign-in', async () => {
    query.mockResolvedValue(NONE);
    const { text } = await open();
    expect(text()).toContain('Everyone with access to this inbox will be able to read its mail.');
    expect(text()).toContain('Don’t connect your personal email unless it’s shared by the whole team.');
  });

  it('shows the address after the sign-in, and connects it only when the person agrees', async () => {
    query.mockResolvedValue(waiting(false));
    const { text, click, settled } = await open();
    expect(text()).toContain('You’re connecting priya@example.com.');
    expect(text()).not.toContain('Is this your personal email?');
    expect(confirm).not.toHaveBeenCalled();

    query.mockResolvedValue({ ...NONE, connected: true, [address]: 'priya@example.com' });
    click('confirm');
    await settled(() => expect(text()).toContain('Sync now'));
    expect(confirm).toHaveBeenCalledWith({ campaignId: '1', pendingId: '7' });
    expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
  });

  it('warns more strongly when the address is the own login of the person', async () => {
    query.mockResolvedValue(waiting(true));
    const { text } = await open();
    expect(text()).toContain('Is this your personal email?');
  });

  it('names the mailbox that would be replaced', async () => {
    query.mockResolvedValue({ ...waiting(false), connected: true, [address]: 'casework@example.com' });
    const { text } = await open();
    expect(text()).toContain('It replaces casework@example.com.');
  });

  it('Cancel connects nothing and offers Connect again', async () => {
    query.mockResolvedValue(waiting(false));
    const { text, click, settled } = await open();
    query.mockResolvedValue(NONE);
    click('cancel');
    await settled(() => expect(text()).toContain(`Connect ${provider} account`));
    expect(cancel).toHaveBeenCalledWith({ campaignId: '1', pendingId: '7' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('an expired sign-in is reported, and the page shows what is true now', async () => {
    query.mockResolvedValue(waiting(false));
    const { text, click, settled } = await open();
    confirm.mockRejectedValue(new Error('expired'));
    query.mockResolvedValue(NONE);
    click('confirm');
    await settled(() => expect(text()).toContain(`Connect ${provider} account`));
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });
});
