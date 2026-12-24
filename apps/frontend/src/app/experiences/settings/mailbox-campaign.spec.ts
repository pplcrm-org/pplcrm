import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { GoogleSyncSettings } from './google-sync/google-sync-settings';
import { MsSyncSettings } from './ms-sync/ms-sync-settings';

const OFFICE = { id: '1', name: 'Riverside office' };
const ELECTION = { id: '2', name: 'Spring election' };

/**
 * A mailbox belongs to one campaign (A04-9). The notice "Reconnect a mailbox" can be about a campaign
 * that is not the selected one, so its link names that campaign, and the page says which one it changes.
 */
describe.each([
  { component: GoogleSyncSettings, router: 'googleSync' },
  { component: MsSyncSettings, router: 'msSync' },
])('$router settings: the campaign of the mailbox', ({ component, router }) => {
  async function render(opts: { linked?: string; campaigns?: { id: string; name: string }[] } = {}) {
    const getAuthUrl = vi.fn().mockRejectedValue(new Error('stop before leaving the page'));
    const address = 'election@example.com';
    TestBed.configureTestingModule({
      imports: [component],
      providers: [
        { provide: Router, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: {} },
        {
          provide: CampaignContextService,
          useValue: {
            activeCampaignId: signal(OFFICE.id),
            campaigns: signal(opts.campaigns ?? [OFFICE, ELECTION]),
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent<GoogleSyncSettings | MsSyncSettings>(component);
    if (opts.linked) fixture.componentRef.setInput('campaign', opts.linked);
    Object.assign(fixture.componentInstance, {
      api: {
        [router]: {
          getAuthUrl: { query: getAuthUrl },
          getConnectionStatus: {
            query: ({ campaignId }: { campaignId: string }) =>
              Promise.resolve(
                campaignId === ELECTION.id
                  ? { configured: true, connected: true, googleEmail: address, msEmail: address, needsReconnect: true }
                  : { configured: true, connected: false, googleEmail: null, msEmail: null },
              ),
          },
        },
      },
    });
    const page: HTMLElement = fixture.nativeElement;
    const text = () => (page.textContent ?? '').replace(/\s+/g, ' ');
    const loaded = () =>
      vi.waitFor(() => {
        fixture.detectChanges();
        expect(text()).not.toContain('Loading connection status');
      });
    await loaded();
    const connect = async (): Promise<unknown> => {
      page.querySelector<HTMLButtonElement>('button.btn-primary')?.click();
      await vi.waitFor(() => expect(getAuthUrl).toHaveBeenCalled());
      return getAuthUrl.mock.calls[0]?.[0];
    };
    return { fixture, text, loaded, connect };
  }

  it('names the selected campaign, and connects a mailbox to it', async () => {
    const { text, connect } = await render();
    expect(text()).toContain('Mailbox of the campaign Riverside office');
    expect(await connect()).toMatchObject({ campaignId: OFFICE.id });
  });

  it('shows and reconnects the mailbox of the campaign that the link names', async () => {
    const { text, connect } = await render({ linked: ELECTION.id });
    expect(text()).toContain('Mailbox of the campaign Spring election');
    expect(text()).toContain('Reconnect this mailbox');
    expect(await connect()).toMatchObject({ campaignId: ELECTION.id });
  });

  it('follows a link to another campaign while the page is open', async () => {
    const { fixture, text, loaded } = await render();
    fixture.componentRef.setInput('campaign', ELECTION.id);
    fixture.detectChanges();
    await loaded();
    expect(text()).toContain('Mailbox of the campaign Spring election');
    expect(text()).toContain('Reconnect this mailbox');
  });

  it('uses the selected campaign when the link names one that is gone', async () => {
    const { text } = await render({ linked: '99' });
    expect(text()).toContain('Mailbox of the campaign Riverside office');
  });

  it('names no campaign in a workspace with one', async () => {
    const { text } = await render({ campaigns: [OFFICE] });
    expect(text()).not.toContain('Mailbox of the campaign');
  });
});
