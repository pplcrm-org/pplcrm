import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { TRPCClientError } from '@trpc/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { DonationsService } from '../../../services/api/donations-service';
import { DonorPortalPanel } from './donor-portal-panel';

/**
 * The staff panel's three states (no link / active / just-sent with Copy link), the danger confirm
 * in front of Revoke, and the demo-mode split: Send is explained-disabled while Create and copy link
 * stays live, because minting is not mail.
 */

const NO_LINKS = { live_count: 0, last_created_at: null, last_used_at: null, expires_at: null };
const ACTIVE = {
  live_count: 2,
  last_created_at: '2026-08-01T00:00:00Z',
  last_used_at: '2026-08-10T00:00:00Z',
  expires_at: '2027-08-01T00:00:00Z',
};

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('DonorPortalPanel', () => {
  let fixture: ComponentFixture<DonorPortalPanel>;
  let donationsMock: {
    getPortalLinkStatus: ReturnType<typeof vi.fn>;
    sendPortalLink: ReturnType<typeof vi.fn>;
    revokePortalLinks: ReturnType<typeof vi.fn>;
  };
  let dialogMock: { confirm: ReturnType<typeof vi.fn> };
  let userSignal: ReturnType<typeof signal<{ tenant_demo_mode_at: string | null } | null>>;

  beforeEach(async () => {
    donationsMock = {
      getPortalLinkStatus: vi.fn().mockResolvedValue(NO_LINKS),
      sendPortalLink: vi
        .fn()
        .mockResolvedValue({ url: 'https://org.pplforms.com/g/tok123', emailed: true, expires_at: '2027-08-21' }),
      revokePortalLinks: vi.fn().mockResolvedValue({ revoked: 2 }),
    };
    dialogMock = { confirm: vi.fn().mockResolvedValue(false) };
    userSignal = signal<{ tenant_demo_mode_at: string | null } | null>({ tenant_demo_mode_at: null });

    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });

    await TestBed.configureTestingModule({
      imports: [DonorPortalPanel],
      providers: [
        { provide: DonationsService, useValue: donationsMock },
        { provide: ConfirmDialogService, useValue: dialogMock },
        { provide: AuthService, useValue: { getUserSignal: () => userSignal } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function render(): Promise<DonorPortalPanel> {
    fixture = TestBed.createComponent(DonorPortalPanel);
    fixture.componentRef.setInput('personId', 'p1');
    fixture.detectChanges(); // runs the load effect
    await flushMicrotasks();
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  function buttonByText(text: string): HTMLButtonElement {
    const el: HTMLElement = fixture.nativeElement;
    const button = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
    expect(button, `expected a "${text}" button`).toBeDefined();
    // The find above was just asserted non-null.
    return button!;
  }

  it('narrates the no-link state with a Send action', async () => {
    await render();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(donationsMock.getPortalLinkStatus).toHaveBeenCalledWith('p1');
    expect(text).toContain('No giving-portal link has been sent.');
    expect(buttonByText('Send portal link').disabled).toBe(false);
  });

  it('narrates the active state honestly: sent/expires dates, Send adds, Revoke stops all', async () => {
    donationsMock.getPortalLinkStatus.mockResolvedValue(ACTIVE);

    await render();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Portal link sent');
    expect(text).toContain('expires');
    expect(text).toContain('adds a new link without turning off');
    expect(text).toContain('Revoke stops every live link immediately');
    expect(buttonByText('Send new link')).toBeTruthy();
    expect(buttonByText('Revoke')).toBeTruthy();
  });

  it('offers Copy link after a send and copies via the clipboard', async () => {
    await render();

    buttonByText('Send portal link').click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(donationsMock.sendPortalLink).toHaveBeenCalledWith('p1');
    const copy = buttonByText('Copy link');
    copy.click();
    await flushMicrotasks();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://org.pplforms.com/g/tok123');
  });

  // P2-2: the server returns no link to a user who is limited to one campaign.
  it('offers nothing to copy when the server emailed the link without returning it', async () => {
    donationsMock.sendPortalLink.mockResolvedValue({ url: null, emailed: true, expires_at: '2027-08-21' });
    const alerts = TestBed.inject(AlertService);
    const success = vi.spyOn(alerts, 'showSuccess');
    await render();

    buttonByText('Send portal link').click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(success).toHaveBeenCalledWith('Portal link emailed to the donor.');
    const labels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).not.toContain('Copy link');
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('shows the reason the server gives when it refuses to send', async () => {
    const refusal = 'This person also gives to another campaign, so only an admin or owner can send their link.';
    // `data` is what marks an answer written by the server; without it the error reads as "no connection".
    donationsMock.sendPortalLink.mockRejectedValue(
      Object.assign(new TRPCClientError(refusal), { data: { code: 'FORBIDDEN' } }),
    );
    const error = vi.spyOn(TestBed.inject(AlertService), 'showError');
    await render();

    buttonByText('Send portal link').click();
    await flushMicrotasks();

    expect(error).toHaveBeenCalledWith(refusal);
  });

  it('never revokes without the danger confirm; revokes after it', async () => {
    donationsMock.getPortalLinkStatus.mockResolvedValue(ACTIVE);
    await render();

    dialogMock.confirm.mockResolvedValue(false);
    buttonByText('Revoke').click();
    await flushMicrotasks();
    expect(dialogMock.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'danger', confirmText: 'Revoke all links' }),
    );
    expect(String(dialogMock.confirm.mock.calls[0][0].message)).toContain('stops working immediately');
    expect(donationsMock.revokePortalLinks).not.toHaveBeenCalled();

    dialogMock.confirm.mockResolvedValue(true);
    buttonByText('Revoke').click();
    await flushMicrotasks();
    expect(donationsMock.revokePortalLinks).toHaveBeenCalledWith('p1');
  });

  it('demo mode: Send is explained-disabled, Create and copy link stays live', async () => {
    userSignal.set({ tenant_demo_mode_at: '2026-08-01T00:00:00Z' });

    await render();

    const send = buttonByText('Send portal link');
    expect(send.disabled).toBe(true);
    const reason = (fixture.nativeElement as HTMLElement).querySelector(`#${send.getAttribute('aria-describedby')}`);
    expect(reason?.textContent).toContain('Emailing donors is locked during the demo');

    const create = buttonByText('Create and copy link');
    expect(create.disabled).toBe(false);
    create.click();
    await flushMicrotasks();
    expect(donationsMock.sendPortalLink).toHaveBeenCalledWith('p1');
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://org.pplforms.com/g/tok123');
  });

  it('ignores a slow answer for the previous person', async () => {
    let answerFirst: (v: typeof ACTIVE) => void = () => undefined;
    donationsMock.getPortalLinkStatus
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValue(NO_LINKS);
    const panel = await render();
    fixture.componentRef.setInput('personId', 'p2');
    fixture.detectChanges();
    await flushMicrotasks();

    answerFirst(ACTIVE);
    await flushMicrotasks();

    expect(panel['status']()).toEqual(NO_LINKS);
  });

  it('does not show a link sent for one person on the next person’s page', async () => {
    let answerSend: (v: { url: string; emailed: boolean }) => void = () => undefined;
    donationsMock.sendPortalLink.mockReturnValue(new Promise((resolve) => (answerSend = resolve)));
    const panel = await render();
    const sending = panel['send']();
    fixture.componentRef.setInput('personId', 'p2');
    fixture.detectChanges();

    answerSend({ url: 'https://org.pplforms.com/g/tok-p1', emailed: true });
    await sending;

    expect(panel['lastUrl']()).toBeNull();
  });

  // F5:REC-1: the page can move to the next person while the question is open.
  it('revokes the links of the person the question was asked about', async () => {
    donationsMock.getPortalLinkStatus.mockResolvedValue(ACTIVE);
    let answer: (yes: boolean) => void = () => undefined;
    dialogMock.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await render();
    buttonByText('Revoke').click();
    fixture.componentRef.setInput('personId', 'p2');
    fixture.detectChanges();
    answer(true);
    await flushMicrotasks();
    expect(donationsMock.revokePortalLinks.mock.calls).toEqual([['p1']]);
  });
});
