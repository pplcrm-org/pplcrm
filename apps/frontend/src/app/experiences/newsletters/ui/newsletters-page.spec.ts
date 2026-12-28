import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { AuthService } from '../../../auth/auth-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { NewslettersService } from '../services/newsletters-service';
import { NewslettersPage } from './newsletters-page';
import { writeControls } from '../../../testing/write-controls';

const sentRow = (overrides: Record<string, unknown> = {}) => ({
  id: '1',
  name: 'Spring gala follow-up',
  status: 'sent',
  total_recipients: 2000,
  delivered_count: 1842,
  bounce_count: 12,
  open_rate: 44.1,
  click_rate: 9.2,
  unique_opens: 800,
  unique_clicks: 170,
  send_date: new Date('2026-05-12T09:00:00'),
  ...overrides,
});

class MockNewslettersService {
  getAll = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  send = vi.fn().mockResolvedValue({});
  cancelSchedule = vi.fn().mockResolvedValue({});
  deleteDraft = vi.fn().mockResolvedValue(undefined);
  refreshCount = signal(0);
}

class MockCampaignContextService {
  activeCampaignId = signal<string | null>(null);
  activeCampaign = signal<{ name: string } | null>(null);
  ensureLoaded = vi.fn().mockResolvedValue(undefined);
}

class MockConfirmDialogService {
  confirm = vi.fn().mockResolvedValue(true);
}

class MockAlertService {
  showError = vi.fn();
  showSuccess = vi.fn();
}

class MockSettingsService {
  load = vi.fn().mockResolvedValue(undefined);
  getValue = vi.fn().mockReturnValue(['team@example.org']);
  snapshotSignal = signal<Record<string, unknown>>({ 'organization.address': '1 Main St, Springfield' });
}

class MockAuthService {
  user = signal<{ tenant_demo_mode_at: Date | null } | null>({ tenant_demo_mode_at: null });
  getUserSignal = () => this.user;
}

const canWrite = signal(true);

describe('NewslettersPage', () => {
  let fixture: ComponentFixture<NewslettersPage>;
  let component: NewslettersPage;
  let svc: MockNewslettersService;
  let dialogs: MockConfirmDialogService;
  let alerts: MockAlertService;
  let context: MockCampaignContextService;
  let settings: MockSettingsService;
  let auth: MockAuthService;

  beforeEach(async () => {
    canWrite.set(true);
    svc = new MockNewslettersService();
    dialogs = new MockConfirmDialogService();
    alerts = new MockAlertService();
    context = new MockCampaignContextService();
    settings = new MockSettingsService();
    auth = new MockAuthService();

    await TestBed.configureTestingModule({
      imports: [NewslettersPage],
      providers: [
        provideRouter([]),
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: NewslettersService, useValue: svc },
        { provide: CampaignContextService, useValue: context },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: AlertService, useValue: alerts },
        { provide: SettingsService, useValue: settings },
        { provide: AuthService, useValue: auth },
      ],
    }).compileComponents();
  });

  /** Create the component AFTER the test has configured its mocks, then let the initial load settle. */
  async function create(): Promise<void> {
    fixture = TestBed.createComponent(NewslettersPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await vi.waitFor(() => expect(component['loaded']()).toBe(true));
    fixture.detectChanges();
  }

  it('loads rows on first render, asking for an explicit page window (never the backend default)', async () => {
    svc.getAll.mockResolvedValue({ rows: [sentRow()], count: 1 });
    await create();
    expect(svc.getAll).toHaveBeenCalledTimes(1);
    expect(svc.getAll).toHaveBeenCalledWith(expect.objectContaining({ startRow: 0, endRow: expect.any(Number) }));
    expect(component['rows']().length).toBe(1);
    expect(component['loaded']()).toBe(true);
  });

  it('labels the date of a draft as planned, so it does not read as sent or scheduled', async () => {
    const send_date = new Date('2027-03-01T14:00:00Z');
    svc.getAll.mockResolvedValue({ rows: [sentRow({ status: 'draft', send_date })], count: 1 });
    await create();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Planned Mar 1, 9:00 AM, not scheduled');
  });

  // G8-4: the number of a newsletter that is not sent yet includes people who are not subscribed.
  it('calls people recipients only once the newsletter is sent', async () => {
    svc.getAll.mockResolvedValue({
      rows: ['draft', 'scheduled', 'sent'].map((status, i) => sentRow({ id: String(i), status })),
      count: 3,
    });
    await create();
    const cells = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody td:nth-child(3)')];
    expect(cells.map((cell) => cell.textContent?.trim())).toEqual(['2,000 chosen', '2,000 chosen', '2,000 recipients']);
  });

  describe('cancelling a schedule from the list', () => {
    const scheduled = (id: string) => sentRow({ id, name: `Newsletter ${id}`, status: 'scheduled' });

    /** Presses "Cancel schedule" on the second of two scheduled newsletters. */
    async function press(): Promise<void> {
      svc.getAll.mockResolvedValue({ rows: [scheduled('1'), scheduled('2')], count: 2 });
      await create();
      const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('tbody button')];
      const cancels = buttons.filter((button) =>
        /cancel/i.test(`${button.textContent} ${button.getAttribute('aria-label')} ${button.title}`),
      );
      expect(cancels).toHaveLength(2);
      cancels[1]?.click();
    }

    it('takes that one off the calendar after a yes, and reads the list again', async () => {
      await press();
      await vi.waitFor(() => expect(alerts.showSuccess).toHaveBeenCalledWith('"Newsletter 2" is back in drafts'));
      expect(svc.cancelSchedule.mock.calls).toEqual([['2']]);
      expect(svc.getAll).toHaveBeenCalledTimes(2);
    });

    it('leaves it scheduled when the user keeps the schedule', async () => {
      dialogs.confirm.mockResolvedValue(false);
      await press();
      await fixture.whenStable();
      expect(dialogs.confirm).toHaveBeenCalledTimes(1);
      expect(svc.cancelSchedule).not.toHaveBeenCalled();
    });

    it('does not say that it is back in drafts when the server refused', async () => {
      svc.cancelSchedule.mockRejectedValue(new Error('It is already being sent.'));
      await press();
      await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledWith('It is already being sent.'));
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });
  });

  it('says before Send that only subscribed people receive the newsletter', async () => {
    await create();
    await component['sendDraft'](draftRow());
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('who are subscribed in its campaign');
  });

  it('reloads when the campaign context switches', async () => {
    await create();
    expect(svc.getAll).toHaveBeenCalledTimes(1);
    context.activeCampaignId.set('7');
    fixture.detectChanges();
    await vi.waitFor(() => expect(svc.getAll).toHaveBeenCalledTimes(2));
  });

  it('computes all-time stats from sent rows only', async () => {
    svc.getAll.mockResolvedValue({
      rows: [
        sentRow({ id: '1', delivered_count: 1000, unique_opens: 400, unique_clicks: 100, bounce_count: 10 }),
        sentRow({ id: '2', delivered_count: 1000, unique_opens: 200, unique_clicks: 60, bounce_count: 5 }),
        sentRow({ id: '3', status: 'draft', delivered_count: 999, unique_opens: 999, bounce_count: 999 }),
      ],
      count: 3,
    });
    await create();
    const stats = component['stats']();
    expect(stats.sentCount).toBe(2);
    expect(stats.delivered).toBe(2000);
    expect(stats.avgOpenRate).toBe(30);
    expect(stats.avgClickRate).toBe(8);
    expect(stats.bounces).toBe(15);
  });

  it('states only the newsletters in progress in the header, because the first tile states the sent count', async () => {
    svc.getAll.mockResolvedValue({
      rows: [sentRow({ id: '1' }), sentRow({ id: '2', status: 'scheduled' }), sentRow({ id: '3', status: 'sending' })],
      count: 3,
    });
    await create();
    expect(component['headerSentence']()).toBe('2 in progress');
  });

  it('has no header sentence when nothing is in progress', async () => {
    svc.getAll.mockResolvedValue({ rows: [sentRow({ id: '1' })], count: 1 });
    await create();
    expect(component['headerSentence']()).toBeNull();
  });

  it('names each status in words', async () => {
    await create();
    expect(component['statusLabel']('queuing')).toBe('Sending');
    expect(component['statusLabel']('draft')).toBe('Draft');
  });

  const draftRow = (overrides: Partial<Record<string, unknown>> = {}) => ({
    id: '9',
    name: 'May canvass kickoff',
    status: 'draft',
    total_recipients: 0,
    delivered_count: 0,
    bounce_count: 0,
    open_rate: 0,
    click_rate: 0,
    unique_opens: 0,
    unique_clicks: 0,
    send_date: null,
    has_audience: true,
    has_content: true,
    ...overrides,
  });

  it('sends a draft only after the confirm dialog is accepted', async () => {
    await create();

    dialogs.confirm.mockResolvedValue(false);
    await component['sendDraft'](draftRow());
    expect(svc.send).not.toHaveBeenCalled();

    dialogs.confirm.mockResolvedValue(true);
    await component['sendDraft'](draftRow());
    expect(svc.send).toHaveBeenCalledWith('9');
    expect(alerts.showSuccess).toHaveBeenCalled();
  });

  const pausedRow = (overrides: Record<string, unknown> = {}) =>
    sentRow({
      id: '4',
      status: 'paused',
      total_recipients: 2000,
      send_offset: 800,
      delivered_count: 750,
      ...overrides,
    });

  const resumeButton = (): HTMLButtonElement | undefined =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Resume sending',
    );

  it('resumes a paused newsletter from its row, after a dialog that says how many people are left', async () => {
    svc.getAll.mockResolvedValue({ rows: [pausedRow(), sentRow()], count: 2 });
    await create();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Stopped partway, about 1,200 people left');

    dialogs.confirm.mockResolvedValue(false);
    resumeButton()?.click();
    await fixture.whenStable();
    expect(svc.send).not.toHaveBeenCalled();
    const dialog = dialogs.confirm.mock.calls[0]?.[0];
    expect(dialog.confirmText).toBe('Resume sending');
    expect(dialog.message).toContain('About 1,200 people are left');
    expect(dialog.message).toContain('skip anyone we’ve already emailed');
    expect(dialog.message).toContain('anyone whose delivery we couldn’t confirm');
    expect(dialog.message).toContain('You can’t undo this send.');

    dialogs.confirm.mockResolvedValue(true);
    resumeButton()?.click();
    await vi.waitFor(() => expect(svc.getAll).toHaveBeenCalledTimes(2));
    expect(svc.send).toHaveBeenCalledWith('4');
    expect(alerts.showSuccess).toHaveBeenCalled();
  });

  it('shows the reason the server gives when a resume is refused', async () => {
    svc.getAll.mockResolvedValue({ rows: [pausedRow()], count: 1 });
    await create();
    svc.send.mockRejectedValue(new Error('Sending is on hold because your last payment did not go through.'));

    resumeButton()?.click();

    await vi.waitFor(() =>
      expect(alerts.showError).toHaveBeenCalledWith('Sending is on hold because your last payment did not go through.'),
    );
  });

  it('disables Resume sending, with the reason, while the workspace cannot send', async () => {
    svc.getAll.mockResolvedValue({ rows: [pausedRow()], count: 1 });
    settings.snapshotSignal.set({});
    await create();

    expect(resumeButton()?.disabled).toBe(true);
    expect(resumeButton()?.closest('td')?.textContent).toContain('mailing address');
  });

  it('surfaces a send failure as an error toast', async () => {
    await create();

    svc.send.mockRejectedValue(new Error('boom'));
    await component['sendDraft'](draftRow());
    expect(alerts.showError).toHaveBeenCalled();
  });

  const pageText = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const buttonNamed = (name: string): HTMLButtonElement | undefined =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === name,
    );
  async function settle(): Promise<void> {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }

  it('offers Try again in place of the numbers and the table when the newsletters could not be loaded', async () => {
    svc.getAll.mockRejectedValueOnce(new Error('offline'));
    fixture = TestBed.createComponent(NewslettersPage);
    component = fixture.componentInstance;
    await settle();

    expect(pageText()).toContain('We couldn’t load your newsletters.');
    expect(pageText()).not.toContain('Sent newsletters');
    expect(pageText()).not.toContain('No newsletters');
    expect(alerts.showError).not.toHaveBeenCalled();

    svc.getAll.mockResolvedValue({ rows: [sentRow()], count: 1 });
    buttonNamed('Try again')?.click();
    await settle();
    expect(pageText()).toContain('Spring gala follow-up');
    expect(pageText()).toContain('Sent newsletters');
  });

  it('keeps the newsletters on screen when a later load fails', async () => {
    svc.getAll.mockResolvedValue({ rows: [sentRow()], count: 1 });
    await create();
    svc.getAll.mockRejectedValue(new Error('offline'));
    await component['reload']();
    fixture.detectChanges();
    expect(pageText()).toContain('Spring gala follow-up');
    expect(alerts.showError).toHaveBeenCalledTimes(1);
  });

  it('shows no open or click rate while nothing was delivered', async () => {
    const nothing = { delivered_count: 0, open_rate: 0, click_rate: 0, unique_opens: 0, unique_clicks: 0 };
    svc.getAll.mockResolvedValue({ rows: [sentRow(nothing)], count: 1 });
    await create();
    expect(component['stats']()).toMatchObject({ avgOpenRate: null, avgClickRate: null });
    expect(pageText()).not.toContain('0.0%');
  });

  describe('Delete draft', () => {
    beforeEach(async () => {
      svc.getAll.mockResolvedValue({ rows: [draftRow()], count: 1 });
      await create();
    });

    it('deletes only after a question that names the draft, then reads the list again', async () => {
      dialogs.confirm.mockResolvedValue(false);
      buttonNamed('Delete draft')?.click();
      await settle();
      expect(dialogs.confirm.mock.calls[0]?.[0]).toMatchObject({
        title: expect.stringContaining('May canvass kickoff'),
        variant: 'danger',
      });
      expect(svc.deleteDraft).not.toHaveBeenCalled();

      dialogs.confirm.mockResolvedValue(true);
      svc.getAll.mockResolvedValue({ rows: [], count: 0 });
      buttonNamed('Delete draft')?.click();
      await settle();
      expect(svc.deleteDraft).toHaveBeenCalledWith('9');
      expect(component['rows']()).toEqual([]);
    });

    it('shows the reason when the server refuses it', async () => {
      svc.deleteDraft.mockRejectedValue(new Error('“May canvass kickoff” is scheduled.'));
      await component['deleteDraft'](component['rows']()[0]!);
      expect(alerts.showError).toHaveBeenCalledWith('“May canvass kickoff” is scheduled.');
      expect(component['rows']()).toHaveLength(1);
    });
  });

  it('offers no Delete draft for a newsletter that is not a draft', async () => {
    const rows = ['scheduled', 'paused', 'sending', 'sent'].map((status, i) => sentRow({ id: String(i), status }));
    svc.getAll.mockResolvedValue({ rows, count: rows.length });
    await create();
    expect(buttonNamed('Delete draft')).toBeUndefined();
  });

  it('does not call the mailing address missing while the settings are being read, or could not be read', async () => {
    settings.snapshotSignal.set({});
    let answer: () => void = () => undefined;
    settings.load.mockReturnValue(new Promise<void>((_, reject) => (answer = () => reject(new Error('offline')))));
    svc.getAll.mockResolvedValue({ rows: [draftRow({ has_audience: undefined })], count: 1 });
    await create();
    expect(component['sendBlocker'](draftRow())).toContain('Checking');

    answer();
    await settle();
    // The server checks the address too, and says so if it is missing.
    expect(component['sendBlocker'](draftRow())).toBeNull();
  });

  it('names the unmet send condition, in priority order', async () => {
    await create();

    expect(component['sendBlocker'](draftRow())).toBeNull();
    expect(component['sendBlocker'](draftRow({ has_audience: false }))).toContain('no audience');
    expect(component['sendBlocker'](draftRow({ has_content: false }))).toContain('no subject or content');

    settings.snapshotSignal.set({});
    expect(component['sendBlocker'](draftRow())).toContain('mailing address');
    settings.snapshotSignal.set({ 'organization.address': '1 Main St, Springfield' });

    // Demo mode outranks every other blocker — sending is locked server-side too.
    auth.user.set({ tenant_demo_mode_at: new Date() });
    expect(component['sendBlocker'](draftRow())).toContain('Remove the demo data');
  });

  it('does not block sending on a bare workspace with no click-verified sender addresses', async () => {
    // A workspace can be sendable via a verified domain or the pplCRM default with zero entries in
    // communications.verified_emails — the backend gate (assertTenantMaySendNewsletter), not this
    // page, is the source of truth for sending identity. See newsletters-page.ts sendBlocker() doc.
    settings.getValue.mockReturnValue([]);
    await create();

    expect(component['sendBlocker'](draftRow())).toBeNull();
  });

  it('refuses to send a blocked draft even if invoked directly', async () => {
    await create();
    settings.snapshotSignal.set({});

    await component['sendDraft'](draftRow());
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(svc.send).not.toHaveBeenCalled();
  });

  it('derives audience and content readiness from the raw record', async () => {
    svc.getAll.mockResolvedValue({
      rows: [
        // The wizard stores targeting as a JSON include/exclude document. A draft only has an
        // audience when `include` actually names something.
        sentRow({
          id: '1',
          status: 'draft',
          target_lists: JSON.stringify({ include: ['list-supporters'], exclude: [] }),
          subject: 'Hi',
          html_content: '<p>x</p>',
        }),
        sentRow({ id: '2', status: 'draft' }),
      ],
      count: 2,
    });
    await create();
    const [ready, empty] = component['rows']();
    expect(ready?.has_audience).toBe(true);
    expect(ready?.has_content).toBe(true);
    expect(empty?.has_audience).toBe(false);
    expect(empty?.has_content).toBe(false);
  });

  // Item 311 of the browser test: a draft in another campaign made "No newsletters in this workspace yet" false.
  it('says that the selected campaign has no newsletters', async () => {
    context.activeCampaign.set({ name: 'Ward 4 2027' });
    await create();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No newsletters in “Ward 4 2027” yet');
  });

  it('shows a Viewer the newsletters without a control that changes something', async () => {
    svc.getAll.mockResolvedValue({ rows: [sentRow(), sentRow({ id: '2', status: 'draft' })], count: 2 });
    await create();
    const page = fixture.nativeElement as HTMLElement;
    expect(writeControls(page)).toEqual(expect.arrayContaining(['New newsletter']));

    canWrite.set(false);
    fixture.detectChanges();
    expect(page.textContent).toContain('Spring gala follow-up');
    expect(writeControls(page)).toEqual([]);
  });

  // UX-39
  it('loads every newsletter before it filters and sorts them', async () => {
    const all = [
      sentRow({ id: '1', name: 'Gala', open_rate: 9 }),
      sentRow({ id: '2', name: 'gala follow-up', open_rate: 44 }),
      sentRow({ id: '3', name: 'Canvass', open_rate: 100 }),
    ];
    // A server that sends two rows at a time.
    svc.getAll.mockImplementation(({ startRow }: { startRow: number }) =>
      Promise.resolve({ rows: all.slice(startRow, startRow + 2), count: all.length }),
    );
    await create();
    const page = fixture.nativeElement as HTMLElement;
    const names = () => [...page.querySelectorAll('tbody td:first-child a')].map((link) => link.textContent?.trim());
    expect(names()).toEqual(['Gala', 'gala follow-up', 'Canvass']);

    const open = [...page.querySelectorAll('th button')].find((button) => button.textContent?.trim() === 'Open');
    open?.dispatchEvent(new Event('click'));
    open?.dispatchEvent(new Event('click'));
    fixture.detectChanges();
    expect(names()).toEqual(['Canvass', 'gala follow-up', 'Gala']);

    const box = page.querySelector<HTMLInputElement>('input[aria-label="Filter newsletters"]')!;
    box.value = 'GALA';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(names()).toEqual(['gala follow-up', 'Gala']);
    expect(page.querySelector('[role="status"]')?.textContent).toContain('2 of 3 shown');
  });

  describe('while a newsletter is being sent', () => {
    const TURN_MS = 7000;
    const names = (): string[] => component['view'].rows().map((row) => row.name);
    const sending = (delivered_count: number, status = 'sending') => ({
      rows: [
        sentRow({ id: '1', name: 'Beta', status, delivered_count }),
        sentRow({ id: '2', name: 'Alpha' }),
        sentRow({ id: '3', name: 'Other' }),
      ],
      count: 3,
    });

    beforeEach(async () => {
      svc.getAll.mockResolvedValue(sending(10));
      vi.useFakeTimers();
      fixture = TestBed.createComponent(NewslettersPage);
      component = fixture.componentInstance;
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
      svc.getAll.mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const turn = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(TURN_MS);
      fixture.detectChanges();
    };

    it('reads the numbers again without a spinner, keeps the filter and the sorting, and stops at the end', async () => {
      component['view'].setTyped('a');
      component['view'].toggleSort('campaign');
      expect(names()).toEqual(['Alpha', 'Beta']);

      svc.getAll.mockResolvedValue(sending(500));
      const spinner = vi.spyOn(component['loading'], 'begin');
      await turn();
      expect(component['rows']()[0]?.delivered_count).toBe(500);
      expect(names()).toEqual(['Alpha', 'Beta']);
      expect(spinner).not.toHaveBeenCalled();

      svc.getAll.mockResolvedValue(sending(2000, 'sent'));
      await turn();
      expect(component['rows']()[0]?.status).toBe('sent');
      svc.getAll.mockClear();
      await vi.advanceTimersByTimeAsync(5 * TURN_MS);
      expect(svc.getAll).not.toHaveBeenCalled();
    });

    it('stops when the page is left', async () => {
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(5 * TURN_MS);
      expect(svc.getAll).not.toHaveBeenCalled();
    });

    it('waits while the page is kept but is not on screen', async () => {
      (fixture.nativeElement as HTMLElement).remove();
      await vi.advanceTimersByTimeAsync(5 * TURN_MS);
      expect(svc.getAll).not.toHaveBeenCalled();
    });

    it('waits while the browser tab is hidden, and reads once when it is shown again', async () => {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(5 * TURN_MS);
      expect(svc.getAll).not.toHaveBeenCalled();

      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(100);
      expect(svc.getAll).toHaveBeenCalledTimes(1);
    });

    it('tries again after a failed turn, and says nothing about it', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      svc.getAll.mockRejectedValueOnce(new Error('down'));
      await turn();
      expect(component['rows']()).toHaveLength(3);
      await turn();
      expect(svc.getAll).toHaveBeenCalledTimes(2);
      expect(alerts.showError).not.toHaveBeenCalled();
    });
  });
});
