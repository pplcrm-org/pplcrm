import { computed, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { JoinCodeRow } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CAN_WRITE } from '@uxcommon/write-access';

import { AuthService } from '../../../auth/auth-service';
import { JoinCodesService } from '../services/join-codes-service';
import { JoinCodePanel } from './join-code-panel';

function link(over: Partial<JoinCodeRow> = {}): JoinCodeRow {
  return {
    id: '1',
    code: 'ABCD2345',
    label: 'Saturday launch',
    campaign_id: '5',
    campaign_name: 'North',
    turf_id: null,
    turf_name: null,
    status: 'active',
    expires_at: null,
    max_uses: 200,
    use_count: 150,
    verified_count: 142,
    pending_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    url: 'https://go.example.test/j/ABCD2345',
    ...over,
  };
}

describe('JoinCodePanel', () => {
  let fixture: ComponentFixture<JoinCodePanel>;
  const role = signal<{ role: string } | null>({ role: 'admin' });
  const canWrite = computed(() => role()?.role !== 'viewer');
  const svc = {
    create: vi.fn(),
    getForCampaign: vi.fn(),
    qr: vi.fn(),
    raiseLimit: vi.fn(),
    revoke: vi.fn(),
    rotate: vi.fn(),
    sendToMyPhone: vi.fn(),
    update: vi.fn(),
  };
  const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
  const dialog = { confirm: vi.fn(), prompt: vi.fn() };

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) await fixture.whenStable();
    fixture.detectChanges();
  }

  async function render(rows: JoinCodeRow[], inputs: Record<string, unknown> = {}): Promise<void> {
    svc.getForCampaign.mockResolvedValue(rows);
    fixture = TestBed.createComponent(JoinCodePanel);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    await settle();
  }

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const textOf = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const limitBoxes = (): HTMLElement[] => Array.from(host().querySelectorAll('[data-testid="link-limit"]'));
  const limitBox = (): HTMLElement => {
    const box = limitBoxes()[0];
    if (!box) throw new Error('expected the limit to be shown');
    return box;
  };
  const buttons = (within: HTMLElement = host()): string[] =>
    Array.from(within.querySelectorAll('button')).map((b) => textOf(b));
  const paragraphs = (within: HTMLElement): string[] => Array.from(within.querySelectorAll('p')).map((p) => textOf(p));
  async function click(label: string, within: HTMLElement = host()): Promise<void> {
    const button = Array.from(within.querySelectorAll('button')).find((b) => textOf(b) === label);
    if (!button) throw new Error(`no button "${label}"`);
    button.click();
    await settle();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    role.set({ role: 'admin' });
    svc.qr.mockResolvedValue({ code: 'ABCD2345', url: '', matrix: [[true]] });
    TestBed.configureTestingModule({
      imports: [JoinCodePanel],
      providers: [
        provideRouter([]),
        { provide: JoinCodesService, useValue: svc },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialog },
        { provide: AuthService, useValue: { getUserSignal: () => role } },
        { provide: CAN_WRITE, useValue: canWrite },
      ],
    });
  });

  it('shows the QR code full screen as a dialog that Escape and Done close', async () => {
    await render([link()]);
    const dialog = host().querySelector('dialog');
    if (!dialog) throw new Error('no dialog');
    // jsdom has no working <dialog>.
    dialog.showModal = (): void => dialog.setAttribute('open', '');
    dialog.close = (): void => {
      dialog.removeAttribute('open');
      dialog.dispatchEvent(new Event('close'));
    };
    const press = async (name: string): Promise<void> => {
      [...host().querySelectorAll('button')].find((b) => b.textContent?.trim() === name)?.click();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    await press('Show fullscreen');
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-label')).toContain('QR code for');
    await press('Done');
    expect(dialog.open).toBe(false);

    await press('Show fullscreen');
    // What the browser sends for Escape.
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    fixture.detectChanges();
    expect(dialog.textContent?.trim()).toBe('');
  });

  describe('the limit', () => {
    it('shows the count, the button and what it does, without a warning', async () => {
      await render([link()]);
      expect(textOf(limitBox())).toBe(
        '142 of 200 volunteers have joined. Allow 100 more This link stops accepting new people at 200. Allowing more keeps the same link and posters working.',
      );
      expect(limitBox().querySelector('pc-notice')).toBeNull();
    });

    it('warns from 80%', async () => {
      await render([link({ verified_count: 159 })]);
      expect(limitBox().querySelector('pc-notice')).toBeNull();
      await render([link({ verified_count: 160 })]);
      expect(limitBox().querySelector('pc-notice')).not.toBeNull();
      expect(textOf(limitBox())).toContain('This link is nearly full.');
      expect(buttons(limitBox())).toEqual(['Allow 100 more']);
    });

    it('shows an alert with the button when the link is full', async () => {
      await render([link({ verified_count: 200 })]);
      expect(limitBox().querySelector('[role="alert"]')).not.toBeNull();
      expect(paragraphs(limitBox())).toEqual([
        '200 of 200 volunteers have joined.',
        'This link is full. New people can’t join with it until you allow more.',
      ]);
      expect(buttons(limitBox())).toEqual(['Allow 100 more']);
    });

    it('shows the same alert when the link has sent all the codes it may', async () => {
      await render([link({ use_count: 600 })]);
      expect(limitBox().querySelector('[role="alert"]')).not.toBeNull();
      expect(textOf(limitBox())).toContain('This link has used all 600 of its sign-up requests.');
      expect(buttons(limitBox())).toEqual(['Allow 100 more']);
    });

    it('offers another link instead at 500', async () => {
      await render([link({ max_uses: 500, verified_count: 300 })]);
      expect(buttons(limitBox())).toEqual(['Create another link']);
      expect(textOf(limitBox())).toContain(
        'This link stops accepting new people at 500. 500 is the maximum for one link.',
      );
      await render([link({ max_uses: 500, verified_count: 500 })]);
      expect(buttons(limitBox())).toEqual(['Create another link']);
      expect(textOf(limitBox())).toContain(
        'This link is full. New people can’t join with it. 500 is the maximum for one link.',
      );
    });

    it('names the real step when fewer than 100 are left', async () => {
      await render([link({ max_uses: 450 })]);
      expect(buttons(limitBox())).toEqual(['Allow 50 more']);
    });

    it('shows a Viewer the count and no buttons that change the link', async () => {
      role.set({ role: 'viewer' });
      await render([link({ verified_count: 200 })]);
      expect(buttons()).toEqual(['Copy link', 'Show fullscreen']);
      expect(paragraphs(limitBox())).toEqual([
        '200 of 200 volunteers have joined.',
        'This link is full. New people can’t join with it until an admin allows more.',
      ]);
    });
  });

  describe('an editor', () => {
    beforeEach(() => role.set({ role: 'user' }));

    it('can create a link, and is told that an admin approves the people', async () => {
      await render([], { campaignId: '5' });
      expect(textOf(host())).toContain('An admin or owner still has to approve them before they see anything.');
      dialog.prompt.mockResolvedValue('Launch');
      svc.create.mockResolvedValue(link());
      await click('Create a join link');
      expect(svc.create).toHaveBeenCalledWith({ turf_id: null, label: 'Launch' }, undefined, '5');
      expect(limitBoxes()).toHaveLength(1);
    });

    it('creates the link for the turf and campaign that were open when its name was asked for', async () => {
      await render([], { campaignId: '5', turfId: '7', turfName: 'Riverside' });
      dialog.prompt.mockImplementation(() => {
        fixture.componentRef.setInput('turfId', '8');
        fixture.componentRef.setInput('campaignId', '6');
        fixture.detectChanges();
        return Promise.resolve('Launch');
      });
      svc.create.mockResolvedValue(link({ id: '2', turf_id: '7', label: 'Launch' }));
      await click('Create a join link');

      expect(svc.create.mock.calls).toEqual([[{ turf_id: '7', label: 'Launch' }, undefined, '5']]);
      // The link of the turf that was left is not listed under the turf that is open now.
      expect(limitBoxes()).toHaveLength(0);
    });

    it('can create another link but not change the one that is there', async () => {
      await render([link()]);
      expect(buttons()).toEqual(['Copy link', 'Show fullscreen', 'Create another link']);
    });
  });

  describe('when the links cannot be loaded', () => {
    it('says so and offers no new link, then shows the links on Try again', async () => {
      svc.getForCampaign.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([link()]);
      fixture = TestBed.createComponent(JoinCodePanel);
      fixture.detectChanges();
      await settle();
      expect(textOf(host())).toContain('We couldn’t load the join links.');
      expect(textOf(host())).not.toContain('No link yet');
      expect(buttons()).toEqual(['Try again']);
      expect(alerts.showError).not.toHaveBeenCalled();

      await click('Try again');
      expect(limitBoxes()).toHaveLength(1);
      expect(textOf(host())).not.toContain('We couldn’t load the join links.');
    });

    it('keeps the links on screen when reading them again fails', async () => {
      await render([link()]);
      svc.getForCampaign.mockRejectedValue(new Error('offline'));
      await fixture.componentInstance.reload();
      await settle();
      expect(limitBoxes()).toHaveLength(1);
      expect(alerts.showError).toHaveBeenCalledTimes(1);
    });

    it('does not show the links of the previous campaign for another one', async () => {
      await render([link()], { campaignId: '5' });
      svc.getForCampaign.mockRejectedValue(new Error('offline'));
      fixture.componentRef.setInput('campaignId', '6');
      fixture.detectChanges();
      await settle();
      expect(limitBoxes()).toHaveLength(0);
      expect(textOf(host())).toContain('We couldn’t load the join links.');
    });
  });

  it('offers a Viewer no way to create a link', async () => {
    role.set({ role: 'viewer' });
    await render([]);
    expect(buttons()).toEqual([]);
    expect(textOf(host())).toContain('No link yet. An editor, admin or owner can create one.');
  });

  describe('allowing more', () => {
    it('sends the limit on screen and shows the new one', async () => {
      await render([link()]);
      svc.raiseLimit.mockResolvedValue(link({ max_uses: 300 }));
      await click('Allow 100 more');
      expect(svc.raiseLimit).toHaveBeenCalledWith('1', 200);
      expect(textOf(limitBox())).toContain('142 of 300 volunteers have joined.');
      expect(alerts.showSuccess).toHaveBeenCalledWith('This link now accepts 300 volunteers');
    });

    it('disables the button while it runs', async () => {
      await render([link()]);
      let finish: (row: JoinCodeRow) => void = () => undefined;
      svc.raiseLimit.mockReturnValue(new Promise<JoinCodeRow>((resolve) => (finish = resolve)));
      const button = limitBox().querySelector('button');
      button?.click();
      fixture.detectChanges();
      expect(limitBox().querySelector('button')?.disabled).toBe(true);
      expect(buttons(limitBox())).toEqual(['Allowing more…']);
      button?.click();
      finish(link({ max_uses: 300 }));
      await settle();
      expect(svc.raiseLimit).toHaveBeenCalledTimes(1);
      expect(buttons(limitBox())).toEqual(['Allow 100 more']);
    });

    it('says so and reads the links again when someone else raised it first', async () => {
      await render([link()]);
      const message = 'Someone already changed this link. Its limit is now 300.';
      svc.raiseLimit.mockRejectedValue(
        new TRPCClientError(message, { result: { error: { message, code: -32009, data: { code: 'CONFLICT' } } } }),
      );
      svc.getForCampaign.mockResolvedValue([link({ max_uses: 300 })]);
      await click('Allow 100 more');
      expect(alerts.showError).toHaveBeenCalledWith(message);
      expect(textOf(limitBox())).toContain('142 of 300');
    });
  });

  describe('several links', () => {
    const rows = [
      link(),
      link({ id: '2', label: 'Campus table', code: 'WXYZ2345', verified_count: 3, created_at: '2026-01-02T00:00:00Z' }),
      link({ id: '3', label: 'Old', status: 'revoked' }),
      link({ id: '4', label: 'Expired', expires_at: '2026-01-03T00:00:00Z' }),
      link({ id: '5', label: 'Maple', turf_id: '9' }),
    ];

    it('lists the working links of its own scope, newest first, each with its own count', async () => {
      await render(rows);
      expect(Array.from(host().querySelectorAll('h3')).map(textOf)).toEqual(['Campus table', 'Saturday launch']);
      expect(limitBoxes().map((b) => textOf(b).slice(0, 10))).toEqual(['3 of 200 v', '142 of 200']);
      expect(svc.qr.mock.calls.map((c: unknown[]) => c[0]).sort()).toEqual(['1', '2']);

      await render(rows, { turfId: '9', turfName: 'Maple' });
      expect(Array.from(host().querySelectorAll('h3')).map(textOf)).toEqual(['Maple']);
    });

    it('asks for a name and adds the new link to the ones already there', async () => {
      await render([link()], { campaignId: '5' });
      dialog.prompt.mockResolvedValue(' Campus table ');
      svc.create.mockResolvedValue(rows[1]);
      await click('Create another link');
      expect(svc.create).toHaveBeenCalledWith({ turf_id: null, label: 'Campus table' }, undefined, '5');
      expect(limitBoxes()).toHaveLength(2);
    });

    it('creates nothing when naming is cancelled', async () => {
      await render([]);
      dialog.prompt.mockResolvedValue(null);
      await click('Create a join link');
      expect(svc.create).not.toHaveBeenCalled();
    });

    it('names the effect before turning a link off, and only then does it', async () => {
      await render([link()]);
      dialog.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await click('Turn off');
      expect(svc.revoke).not.toHaveBeenCalled();
      expect(dialog.confirm.mock.calls[0]?.[0].message).toContain('ABCD2345 on it stops working immediately');

      svc.getForCampaign.mockResolvedValue([link({ status: 'revoked' })]);
      await click('Turn off');
      expect(svc.revoke).toHaveBeenCalledWith('1');
      expect(limitBoxes()).toHaveLength(0);
    });

    it('replaces a code only after the question that names the old one, and then shows the new link', async () => {
      await render([link()]);
      dialog.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
      await click('Rotate code');
      expect(dialog.confirm.mock.calls[0]?.[0].message).toContain('ABCD2345');
      expect(svc.rotate).not.toHaveBeenCalled();

      svc.rotate.mockRejectedValueOnce(new Error('offline'));
      await click('Rotate code');
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(host().textContent).toContain('ABCD2345');

      svc.getForCampaign.mockResolvedValue([link({ id: '2', code: 'NEWC0DE9' })]);
      await click('Rotate code');
      expect(svc.rotate.mock.calls).toEqual([['1'], ['1']]);
      expect(host().textContent).toContain('NEWC0DE9');
      expect(host().textContent).not.toContain('ABCD2345');
    });

    it('renames a link', async () => {
      await render([link()]);
      dialog.prompt.mockResolvedValue('Sunday launch');
      svc.update.mockResolvedValue(link({ label: 'Sunday launch' }));
      await click('Rename');
      expect(svc.update).toHaveBeenCalledWith('1', { label: 'Sunday launch' });
      expect(textOf(host().querySelector('h3'))).toBe('Sunday launch');
    });
  });
});
