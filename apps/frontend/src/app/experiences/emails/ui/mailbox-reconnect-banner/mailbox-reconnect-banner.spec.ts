import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '@frontend/auth/auth-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../../services/campaign-context.service';
import { EmailsService } from '../../services/emails-service';
import { EmailsStore } from '../../services/store/emailstore';
import { MailboxReconnectBanner } from './mailbox-reconnect-banner';

describe('MailboxReconnectBanner', () => {
  const campaignId = signal<string | null>('1');
  const isSyncing = signal(false);
  const getDisconnectedMailboxes = vi.fn();

  beforeEach(() => {
    campaignId.set('1');
    isSyncing.set(false);
    getDisconnectedMailboxes.mockReset().mockResolvedValue([{ provider: 'Google', address: 'office@example.com' }]);
  });

  /** Lets the effect run, the status answer arrive, and the page show it. */
  async function settle(fixture: ComponentFixture<MailboxReconnectBanner>): Promise<void> {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }

  async function render(role: string) {
    TestBed.configureTestingModule({
      imports: [MailboxReconnectBanner],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role }) } },
        { provide: CampaignContextService, useValue: { activeCampaignId: campaignId } },
        { provide: EmailsService, useValue: { getDisconnectedMailboxes } },
        { provide: EmailsStore, useValue: { isSyncing } },
      ],
    });
    const fixture = TestBed.createComponent(MailboxReconnectBanner);
    await settle(fixture);
    const element: HTMLElement = fixture.nativeElement;
    return { fixture, element };
  }

  it.each(['admin', 'owner'])('gives an %s the Reconnect link', async (role) => {
    const { element } = await render(role);
    expect(element.textContent).toContain('office@example.com');
    expect(element.querySelector('a')?.getAttribute('href')).toBe('/workspace/email-sync');
    expect(element.textContent).not.toContain('Ask an Admin');
  });

  it.each(['user', 'viewer'])('tells a %s to ask an Admin or Owner, with no link', async (role) => {
    const { element } = await render(role);
    expect(element.textContent).toContain('Ask an Admin or Owner');
    expect(element.querySelector('a')).toBeNull();
  });

  it('shows nothing while every mailbox works', async () => {
    getDisconnectedMailboxes.mockResolvedValue([]);
    const { element } = await render('owner');
    expect(element.textContent?.trim()).toBe('');
  });

  it('checks again for another campaign and after a sync ends', async () => {
    const { fixture, element } = await render('owner');
    getDisconnectedMailboxes.mockResolvedValue([]);
    campaignId.set('2');
    await settle(fixture);
    expect(getDisconnectedMailboxes).toHaveBeenLastCalledWith('2');
    expect(element.textContent?.trim()).toBe('');

    const before = getDisconnectedMailboxes.mock.calls.length;
    isSyncing.set(true);
    await settle(fixture);
    isSyncing.set(false);
    await settle(fixture);
    expect(getDisconnectedMailboxes).toHaveBeenCalledTimes(before + 1);
  });
});
