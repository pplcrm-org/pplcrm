import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EventCheckinLink } from '@common';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { JoinCodesService } from '../../volunteer-access/services/join-codes-service';
import { EventCheckinLinkPanel } from './event-checkin-link';

const LINK: EventCheckinLink = {
  id: '9',
  code: 'GALA2026',
  url: 'https://go.example.org/c/GALA2026',
  matrix: [[true]],
  created_at: '2026-06-01T10:00:00.000Z',
  ends_at: '2026-06-07T10:00:00.000Z',
  ended: false,
  pending_count: 0,
};

/** The door check-in link panel on an event's page: what staff can do with the link. */
describe('EventCheckinLinkPanel', () => {
  let fixture: ComponentFixture<EventCheckinLinkPanel>;
  let host: HTMLElement;
  const svc = {
    eventCheckinLink: vi.fn(),
    createEventCheckinLink: vi.fn(),
    revokeEventCheckinLink: vi.fn(),
  };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn() };
  const user = signal<{ tenant_plan: string; tenant_campaign_addon: boolean } | null>({
    tenant_plan: 'grassroots',
    tenant_campaign_addon: true,
  });
  const canWrite = signal(true);

  const text = (): string => (host.textContent ?? '').replace(/\s+/g, ' ');
  const button = (label: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll('button')].find((each) => each.textContent?.trim().startsWith(label));

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(EventCheckinLinkPanel);
    fixture.componentRef.setInput('eventId', '70');
    fixture.componentRef.setInput('eventName', 'Spring gala');
    host = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    user.set({ tenant_plan: 'grassroots', tenant_campaign_addon: true });
    canWrite.set(true);
    svc.eventCheckinLink.mockResolvedValue(null);
    dialogs.confirm.mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: CAN_WRITE, useValue: canWrite },
      ],
    }).overrideComponent(EventCheckinLinkPanel, {
      set: { providers: [{ provide: JoinCodesService, useValue: svc }] },
    });
  });

  it('offers to create a link for an event that has none, and shows the link once it is created', async () => {
    svc.createEventCheckinLink.mockResolvedValue(LINK);
    await open();
    expect(host.querySelector('input')).toBeNull();

    button('Create check-in link')?.click();
    await settle();

    expect(svc.createEventCheckinLink).toHaveBeenCalledWith('70');
    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe(LINK.url);
    expect(text()).toContain('12 hours after the event ends');
  });

  it('shows the existing link with the code to type, after Show QR code', async () => {
    svc.eventCheckinLink.mockResolvedValue(LINK);
    await open();
    expect(text()).not.toContain('GALA2026');

    button('Show QR code')?.click();
    await settle();

    expect(text()).toContain('GALA2026');
  });

  it('says how many volunteers wait for approval', async () => {
    svc.eventCheckinLink.mockResolvedValue({ ...LINK, pending_count: 2 });
    await open();

    expect(text()).toContain('2 volunteers are waiting for approval');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/volunteer-access');
  });

  it('turns the link off only after staff confirm, and then offers to create one again', async () => {
    svc.eventCheckinLink.mockResolvedValue(LINK);
    svc.revokeEventCheckinLink.mockResolvedValue(undefined);
    dialogs.confirm.mockResolvedValueOnce(false);
    await open();

    button('Turn off link')?.click();
    await settle();
    expect(svc.revokeEventCheckinLink).not.toHaveBeenCalled();
    expect(host.querySelector('input')).not.toBeNull();

    button('Turn off link')?.click();
    await settle();
    expect(svc.revokeEventCheckinLink).toHaveBeenCalledWith('70');
    expect(host.querySelector('input')).toBeNull();
    expect(button('Create check-in link')).toBeDefined();
  });

  // Q8: the event id was read after the question, so Back or Forward while it was open turned off
  // the link of the event the page had moved to.
  it('turns off the link of the event the question named when the page shows another event by the answer', async () => {
    const OTHER: EventCheckinLink = { ...LINK, id: '10', code: 'DINNER26', url: 'https://go.example.org/c/DINNER26' };
    svc.eventCheckinLink.mockImplementation((id: string) => Promise.resolve(id === '70' ? LINK : OTHER));
    svc.revokeEventCheckinLink.mockResolvedValue(undefined);
    dialogs.confirm.mockImplementation(async () => {
      fixture.componentRef.setInput('eventId', '71');
      fixture.componentRef.setInput('eventName', 'Autumn dinner');
      fixture.detectChanges();
      await settle();
      return true;
    });
    await open();

    button('Turn off link')?.click();
    await vi.waitFor(() => expect(svc.revokeEventCheckinLink).toHaveBeenCalled());
    await settle();

    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('Spring gala');
    expect(svc.revokeEventCheckinLink.mock.calls).toEqual([['70']]);
    // The other event's link is still on, and the panel still shows it.
    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe(OTHER.url);
  });

  it('keeps the link on screen and says so when turning it off fails', async () => {
    svc.eventCheckinLink.mockResolvedValue(LINK);
    svc.revokeEventCheckinLink.mockRejectedValue(new Error('boom'));
    await open();

    button('Turn off link')?.click();
    await settle();

    expect(alerts.showError).toHaveBeenCalled();
    expect(host.querySelector('input')).not.toBeNull();
  });

  it('says that an ended link has stopped working', async () => {
    svc.eventCheckinLink.mockResolvedValue({ ...LINK, ended: true });
    await open();

    expect(text()).toContain('This link stopped working on');
  });

  it('lets a Viewer see the link but not create it or turn it off', async () => {
    canWrite.set(false);
    svc.eventCheckinLink.mockResolvedValue(LINK);
    await open();

    expect(host.querySelector('input')).not.toBeNull();
    expect(button('Turn off link')).toBeUndefined();
  });

  it('asks for nothing and names the add-on when the workspace does not have it', async () => {
    user.set({ tenant_plan: 'movement', tenant_campaign_addon: false });
    await open();

    expect(svc.eventCheckinLink).not.toHaveBeenCalled();
    expect(text()).toContain('Campaign add-on');
    expect(button('Create check-in link')).toBeUndefined();
  });

  it('offers to try again when the link could not be loaded', async () => {
    svc.eventCheckinLink.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(LINK);
    await open();
    expect(text()).toContain('We couldn’t load the check-in link.');

    button('Try again')?.click();
    await settle();

    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe(LINK.url);
  });
});
