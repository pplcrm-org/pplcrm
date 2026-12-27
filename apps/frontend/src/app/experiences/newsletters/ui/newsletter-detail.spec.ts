import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MAX_NEWSLETTER_FILES_BYTES } from '../../../../../../../libs/common/src';
import { NewsletterDetailComponent } from './newsletter-detail';
import { NewslettersService } from '../services/newsletters-service';
import { FilesService } from '../../files/services/files.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { TRPCClientError } from '@trpc/client';

const mockEmail = {
  id: '1',
  name: 'Spring Update',
  status: 'sent',
  subject: 'Spring is here',
  preview_text: 'Photos and totals inside',
  // Sent partway through an hour, as real newsletters are.
  send_date: new Date('2026-03-01T14:30:00Z'),
  last_engagement_at: new Date('2026-03-02T10:00:00'),
  created_at: new Date('2026-02-01T00:00:00'),
  updated_at: new Date('2026-02-15T00:00:00'),
  createdby_id: 'user-1',
  updatedby_id: 'user-2',
  open_rate: 45.7,
  click_rate: 12.3,
  unique_opens: 200,
  unique_clicks: 55,
  reply_count: 3,
  unsubscribe_count: 2,
  spam_complaint_count: 0,
  total_recipients: 500,
  delivered_count: 480,
  html_content: '<p>Hello</p>',
  plain_text_content: 'Hello',
  top_links: [{ url: 'https://example.com', clicks: 10 }],
  target_lists: null,
  segments: null,
};

const mockReport = {
  timeline: [
    { time: '2026-03-01T14:00:00Z', opens: 5, clicks: 1 },
    { time: '2026-03-01T15:00:00Z', opens: 12, clicks: 4 },
    { time: '2026-03-02T13:00:00Z', opens: 2, clicks: 0 },
  ],
  opens_in_24h_pct: 89,
  bounces: {
    total: 2,
    hard: 1,
    soft: 1,
    dropped: 0,
    rows: [
      { email: 'gone@example.com', kind: 'hard', reason: 'Mailbox does not exist', occurred_at: null, person: null },
      {
        email: 'full@example.com',
        kind: 'soft',
        reason: 'Mailbox full',
        occurred_at: null,
        person: { id: '9', public_id: 'abcd1234', name: 'Bee Person' },
      },
    ],
  },
  top_links: [
    { url: 'https://example.com/rsvp', clicks: 10, people: 8 },
    { url: 'https://example.com/give', clicks: 5, people: null },
  ],
  tracked_links: 2,
  total_clicks: 15,
  unique_clickers: 9,
  most_engaged: [
    { email: 'cee@example.com', opens: 3, clicks: 2, links: 2, person: { id: '2', public_id: null, name: 'Cee Dee' } },
  ],
  unsubscribes: { total: 2, reasons: [{ reason: null, count: 2 }] },
  spam_reports: { total: 0, rows: [] },
  audience: {
    lists: [{ id: '1', name: 'Donors', mode: 'include', members: 100 }],
    overlap_removed: 3,
    suppressed_skipped: 2,
  },
  previous_sends: [
    {
      id: '0',
      name: 'April update',
      send_date: new Date('2026-02-01T09:00:00'),
      open_rate: 40,
      click_rate: 8,
      unsubscribe_rate: 0.6,
      bounce_rate: 2.1,
    },
    {
      id: '1',
      name: 'Spring Update',
      send_date: new Date('2026-03-01T10:00:00'),
      open_rate: 45.7,
      click_rate: 12.3,
      unsubscribe_rate: 0.4,
      bounce_rate: 1.7,
    },
  ],
  from: { name: 'Riverton Campaign', email: 'hello@riverton.vote' },
};

/** The page shows a failed load itself, so the shared request code must not show it as well. */
const QUIET = { skipErrorHandler: true };

describe('NewsletterDetailComponent', () => {
  const canWrite = signal(true);
  let component: NewsletterDetailComponent;
  let fixture: ComponentFixture<NewsletterDetailComponent>;
  let mockNewslettersSvc: any;
  let mockFilesSvc: any;
  let mockDialogs: any;
  let mockAlerts: any;
  let mockSettings: { snapshotSignal: ReturnType<typeof signal<Record<string, unknown>>>; load: any };

  beforeEach(async () => {
    canWrite.set(true);
    mockSettings = {
      snapshotSignal: signal<Record<string, unknown>>({ 'organization.address': '1 Main St' }),
      load: vi.fn().mockResolvedValue({}),
    };
    mockNewslettersSvc = {
      getById: vi.fn().mockResolvedValue(mockEmail),
      getReport: vi.fn().mockResolvedValue(mockReport),
      createClickersList: vi.fn(),
      add: vi.fn(),
      duplicate: vi.fn().mockResolvedValue({ id: '2', name: 'Spring Update (copy)' }),
      resendToNonOpeners: vi.fn().mockResolvedValue({ id: '3' }),
      send: vi.fn().mockResolvedValue({}),
      deleteDraft: vi.fn().mockResolvedValue(undefined),
      getBounces: vi.fn().mockResolvedValue([]),
    };
    mockDialogs = { confirm: vi.fn().mockResolvedValue(true) };
    mockAlerts = { showSuccess: vi.fn(), showError: vi.fn() };
    mockFilesSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      uploadFileDirectly: vi.fn(),
      delete: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [NewsletterDetailComponent],
      providers: [
        provideRouter([]),
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: NewslettersService, useValue: mockNewslettersSvc },
        { provide: FilesService, useValue: mockFilesSvc },
        { provide: ConfirmDialogService, useValue: mockDialogs },
        { provide: AlertService, useValue: mockAlerts },
        { provide: SettingsService, useValue: mockSettings },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(NewsletterDetailComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '1');
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('should load the newsletter and its report for the given id', () => {
    expect(mockNewslettersSvc.getById).toHaveBeenCalledWith('1', QUIET);
    expect(mockNewslettersSvc.getReport).toHaveBeenCalledWith('1', QUIET);
    expect(component['email']()).toEqual(mockEmail);
    expect(component['report']()).toEqual(mockReport);
  });

  const pageText = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const buttonNamed = (name: string): HTMLButtonElement | undefined =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith(name),
    );
  /** Every request is a settled promise, so one turn of the timer queue finishes a load. */
  async function settle(): Promise<void> {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
  async function openNewsletter(id: string): Promise<void> {
    fixture.componentRef.setInput('id', id);
    await settle();
  }

  it.each([
    ['nothing', () => Promise.resolve(null)],
    [
      'not found',
      () =>
        Promise.reject(
          TRPCClientError.from({
            error: { message: 'Gone', code: -32004, data: { code: 'NOT_FOUND', httpStatus: 404, path: 'x' } },
          }),
        ),
    ],
  ])('says the newsletter may have been deleted when the server answers: %s', async (_name, answer) => {
    mockNewslettersSvc.getById.mockImplementation(answer);
    await openNewsletter('missing');

    expect(pageText()).toContain('We couldn’t find this newsletter');
    expect(pageText()).not.toContain('Spring Update');
    expect(buttonNamed('Try again')).toBeUndefined();
  });

  it('offers Try again when the newsletter could not be loaded, without a message on top of it', async () => {
    mockNewslettersSvc.getById.mockRejectedValueOnce(new Error('network error'));
    await openNewsletter('2');
    expect(pageText()).toContain('We couldn’t load this newsletter.');
    // The newsletter that was open before must not stand under the address of this one.
    expect(pageText()).not.toContain('Spring Update');
    expect(mockAlerts.showError).not.toHaveBeenCalled();

    buttonNamed('Try again')?.click();
    await settle();
    expect(component['email']()).toEqual(mockEmail);
  });

  it('shows the newsletter when only its report could not be loaded, and the report after Try again', async () => {
    mockNewslettersSvc.getReport.mockRejectedValueOnce(new Error('network error'));
    await openNewsletter('2');
    expect(pageText()).toContain('We couldn’t load the report of this newsletter.');
    expect(pageText()).toContain('Spring is here');
    expect(pageText()).not.toContain('No bounces');
    expect(pageText()).not.toContain('No unsubscribes');

    buttonNamed('Try again')?.click();
    await settle();
    expect(component['report']()).toEqual(mockReport);
  });

  it('should describe the send with date and sender', () => {
    const sentence = component['sentSentence']();
    expect(sentence).toContain('Sent');
    expect(sentence).toContain('hello@riverton.vote');
  });

  it('should compute the four stat tiles with shares and averages', () => {
    const tiles = component['tiles']();
    expect(tiles.map((t) => t.label)).toEqual(['Delivered', 'Open rate', 'Click rate', 'Bounces']);
    expect(tiles[0]?.value).toBe('480');
    expect(tiles[0]?.sub).toBe('96.0% of 500 sent');
    expect(tiles[1]?.value).toBe('45.7%');
    // Average excludes this send — only "April update" remains.
    expect(tiles[1]?.sub).toContain('avg 40.0%');
    expect(tiles[2]?.sub).toContain('9 unique clickers');
    expect(tiles[3]?.value).toBe('2');
    expect(tiles[3]?.sub).toBe('1 hard · 1 soft');
  });

  it('should compute funnel rows as shares of the prior stage', () => {
    const funnel = component['funnel']();
    expect(funnel).toHaveLength(4);
    expect(funnel[1]?.share).toBe('96.0% of sent');
    expect(funnel[2]?.share).toBe('41.7% of delivered');
    // Clicked uses the report's unique clickers (9 of 200 opens).
    expect(funnel[3]?.share).toBe('4.5% of opens');
  });

  it('should bucket the timeline into 3-hour bars over the first 48 hours', () => {
    const chart = component['engagementChart']();
    expect(chart).toHaveLength(16);
    // The send hour and the hour after it land in bucket 0, whatever the viewer's time zone
    // (frontend-a-6); 23 hours later lands in bucket 7.
    expect(chart?.[0]?.opens).toBe(17);
    expect(chart?.[0]?.clicks).toBe(5);
    expect(chart?.[7]?.opens).toBe(2);
  });

  it('should compare against the previous send with signed deltas', () => {
    const rows = component['comparison']();
    expect(rows).toHaveLength(4);
    expect(rows[0]?.label).toBe('Open rate');
    expect(rows[0]?.delta).toBe('+5.7 points vs "April update"');
    expect(rows[0]?.deltaClass).toBe('text-success');
    // Unsubscribe rate went down — lower is better, so that is good news too.
    expect(rows[2]?.delta).toBe('−0.2 points vs "April update"');
    expect(rows[2]?.deltaClass).toBe('text-success');
  });

  // The headings of the email are not headings of the page: the report has one title.
  it('shows the email in a frame of its own that cannot run anything', async () => {
    mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, html_content: '<h1>Spring is here!</h1>' });
    await openNewsletter('77');
    const page = fixture.nativeElement as HTMLElement;
    expect(Array.from(page.querySelectorAll('h1'))).toHaveLength(1);
    const frame = page.querySelector('iframe');
    expect(frame?.getAttribute('sandbox')).toBe('');
    expect(frame?.getAttribute('srcdoc')).toContain('Spring is here!');
  });

  it('should summarize the most engaged readers with their links', () => {
    const engaged = component['mostEngaged']();
    expect(engaged[0]?.displayName).toBe('Cee Dee');
    expect(engaged[0]?.summary).toBe('Opened 3× · clicked 2 links');
  });

  it('should fall back to a person id route when no public id exists', () => {
    expect(component['personRoute']({ id: '2', public_id: null })).toEqual(['/people', '2']);
    expect(component['personRoute']({ id: '9', public_id: 'abcd1234' })).toEqual(['/people', 'abcd1234']);
  });

  it('should not call the backend when there are no clickers to list', async () => {
    component['report'].set({ ...mockReport, unique_clickers: 0 } as never);
    await component['createClickersList']();
    expect(mockNewslettersSvc.createClickersList).not.toHaveBeenCalled();
  });

  it('says what an unsubscribe means, and not that a reason was asked for', () => {
    fixture.detectChanges();
    expect(pageText()).toContain('Unsubscribes · 2');
    expect(pageText()).toContain('get no more newsletters or automated emails from your organization');
    expect(pageText()).not.toMatch(/reason given|ask why/i);
  });

  it('exports every bounced address, not only the ones that came with the report', async () => {
    const bounce = (i: number) => ({
      email: `gone-${i}@example.com`,
      kind: 'hard',
      reason: null,
      occurred_at: null,
      person: null,
    });
    mockNewslettersSvc.getBounces.mockResolvedValue(Array.from({ length: 501 }, (_, i) => bounce(i)));
    let exported = '';
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:bounces');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockReturnValue();
    const blobs = vi.spyOn(globalThis, 'Blob').mockImplementation(function (parts?: BlobPart[]) {
      exported = String(parts?.[0]);
      return {} as Blob;
    });

    await component['exportBouncesCsv']();
    blobs.mockRestore();

    expect(mockNewslettersSvc.getBounces).toHaveBeenCalledWith('1');
    expect(exported.match(/gone-\d+@example\.com/g)).toHaveLength(501);
  });

  it('says so when the bounced addresses could not be exported', async () => {
    mockNewslettersSvc.getBounces.mockRejectedValue(new Error(''));
    await component['exportBouncesCsv']();
    expect(mockAlerts.showError).toHaveBeenCalledTimes(1);
    expect(component['isExportingBounces']()).toBe(false);
  });

  describe('a draft', () => {
    const draft = {
      ...mockEmail,
      id: '30',
      name: 'June plans',
      status: 'draft',
      send_date: null,
      subject: '',
      html_content: '',
      plain_text_content: '',
      open_rate: 0,
      click_rate: 0,
      delivered_count: 0,
      bounce_count: 0,
      total_recipients: 0,
      target_lists: '{"include":[],"exclude":[]}',
      segments: '{"include":[],"exclude":[]}',
    };
    const emptyReport = { ...mockReport, audience: { lists: [], overlap_removed: 0, suppressed_skipped: 0 } };
    const steps = (): Record<string, boolean> =>
      Object.fromEntries(component['sendSteps']().map((step) => [step.label, step.done]));

    async function open(changes: Record<string, unknown> = {}, report: object = emptyReport): Promise<void> {
      mockNewslettersSvc.getById.mockResolvedValue({ ...draft, ...changes });
      mockNewslettersSvc.getReport.mockResolvedValue(report);
      await openNewsletter('30');
    }

    it('shows what is left to do, and no empty report', async () => {
      await open();
      expect(steps()).toMatchObject({ 'Subject line': false, Content: false, Audience: false, Sender: true });
      expect(pageText()).toContain('Choose the lists or tags it goes to.');
      for (const panel of [
        'Open rate',
        'Delivery results',
        'Bounced addresses',
        'Engagement',
        'Top links',
        'Unsubscribes',
        'Spam reports',
      ]) {
        expect(pageText()).not.toContain(panel);
      }
    });

    it('tells a Viewer what is missing, and not to do it', async () => {
      canWrite.set(false);
      await open();
      expect(pageText()).toContain('What it needs before it can be sent');
      expect(pageText()).toContain('Audience');
      expect(pageText()).not.toContain('Choose the lists or tags it goes to.');
      expect(pageText()).not.toContain('Open the draft');
    });

    it('says that no audience was chosen, and nothing about where one came from', async () => {
      await open();
      expect(pageText()).toContain('No audience chosen yet.');
      expect(pageText()).not.toContain('tag segments');
      expect(pageText()).not.toContain('People chosen');
    });

    it('names the tags that were chosen', async () => {
      await open({ segments: { include: ['member'], exclude: ['left'] }, total_recipients: 12 });
      expect(steps()).toMatchObject({ Audience: true });
      expect(pageText()).toContain('With tag "member"');
      expect(pageText()).toContain('Excluding tag "left"');
      expect(pageText()).toContain('People chosen 12 people');
    });

    it('says when everything is in place', async () => {
      await open({
        subject: 'June',
        html_content: '<p>Hi</p>',
        segments: { include: ['member'], exclude: [] },
      });
      expect(Object.values(steps())).not.toContain(false);
      expect(pageText()).toContain('Everything is in place.');
    });

    it('does not call the mailing address missing when the settings could not be read', async () => {
      mockSettings.snapshotSignal.set({});
      mockSettings.load.mockRejectedValue(new Error('offline'));
      await open();
      expect(steps()).not.toHaveProperty('Mailing address of your organization');

      mockSettings.load.mockResolvedValue({});
      await component['load']();
      expect(steps()).toMatchObject({ 'Mailing address of your organization': false });
    });

    it('is deleted after a question that names it, and the list opens', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await open();
      mockDialogs.confirm.mockResolvedValue(false);
      buttonNamed('Delete draft')?.click();
      await settle();
      expect(mockDialogs.confirm.mock.calls[0][0]).toMatchObject({
        title: expect.stringContaining('June plans'),
        variant: 'danger',
      });
      expect(mockNewslettersSvc.deleteDraft).not.toHaveBeenCalled();

      mockDialogs.confirm.mockResolvedValue(true);
      buttonNamed('Delete draft')?.click();
      await settle();
      expect(mockNewslettersSvc.deleteDraft).toHaveBeenCalledWith('30');
      expect(navigate).toHaveBeenCalledWith(['/newsletters']);
    });

    it('stays open, with the reason, when it could not be deleted', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await open();
      mockNewslettersSvc.deleteDraft.mockRejectedValue(new Error('“June plans” is scheduled.'));
      await component['deleteDraft']();
      expect(mockAlerts.showError).toHaveBeenCalledWith('“June plans” is scheduled.');
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  it.each(['scheduled', 'sent', 'paused'])('offers no Delete draft for a %s newsletter', async (status) => {
    mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, status });
    await openNewsletter('31');
    expect(pageText()).toContain('Spring is here');
    expect(buttonNamed('Delete draft')).toBeUndefined();
  });

  describe('a paused newsletter', () => {
    // delivered_count (300) deliberately differs from send_offset: only the offset says who is left.
    const paused = { ...mockEmail, status: 'paused', send_date: null, total_recipients: 500, delivered_count: 300 };

    const resumeButton = (): HTMLButtonElement | undefined =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Resume sending',
      );

    const show = async (email: object): Promise<void> => {
      mockNewslettersSvc.getById.mockResolvedValue(email);
      fixture.componentRef.setInput('id', '7');
      fixture.detectChanges();
      await vi.waitFor(() => expect(component['email']()).toEqual(email));
      fixture.detectChanges();
    };

    it('offers no Resume sending button for any other status', () => {
      expect(resumeButton()).toBeUndefined();
      expect(component['pausedExplanation']()).toBeNull();
    });

    it('says what Paused means and how many people are left', async () => {
      await show({ ...paused, send_offset: 380 });

      const text = (fixture.nativeElement as HTMLElement).textContent;
      expect(text).toContain('Sending is paused.');
      expect(text).toContain('About 120 people are left');
      expect(component['sentSentence']()).toContain('Sending stopped partway');
    });

    it('resumes only after confirmation, then reloads the page', async () => {
      await show({ ...paused, send_offset: 380 });
      mockDialogs.confirm.mockResolvedValueOnce(false);
      await component['resumeSending']();
      expect(mockNewslettersSvc.send).not.toHaveBeenCalled();

      const loadsBefore = mockNewslettersSvc.getById.mock.calls.length;
      resumeButton()?.click();
      await vi.waitFor(() => expect(mockNewslettersSvc.getById.mock.calls.length).toBe(loadsBefore + 1));

      expect(mockNewslettersSvc.send).toHaveBeenCalledExactlyOnceWith('7');
      expect(mockDialogs.confirm.mock.calls[0][0].message).toContain('About 120 people are left');
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('"Spring Update" is queued to resume.');
    });

    it('shows the reason the server gives when the workspace may not send', async () => {
      await show({ ...paused, send_offset: 380 });
      mockNewslettersSvc.send.mockRejectedValue(new Error('This account is suspended pending a review.'));

      await component['resumeSending']();

      expect(mockAlerts.showError).toHaveBeenCalledWith('This account is suspended pending a review.');
      expect(component['isResuming']()).toBe(false);
    });

    it('says that resuming only finishes the send when nobody is left', async () => {
      await show({ ...paused, send_offset: 500 });

      await component['resumeSending']();

      expect(mockDialogs.confirm.mock.calls[0][0].message).toContain('No recipients appear to be left');
      expect(mockNewslettersSvc.send).toHaveBeenCalledWith('7');
    });
  });

  // mail2-10: the send adds the original's files to a resend, but its page said there were none.
  describe('attachments of a resend', () => {
    const EMPTY_TEXT = 'No files attached to this newsletter.';
    const file = (id: string, filename: string) => ({ id, filename, size_bytes: 10 });
    const text = (): string => fixture.nativeElement.textContent;
    const removeButtons = (): NodeListOf<Element> =>
      fixture.nativeElement.querySelectorAll('button[title="Remove attachment"]');

    async function open(record: Record<string, unknown>, files: Record<string, unknown[] | Error>): Promise<void> {
      mockFilesSvc.getAll.mockReset();
      mockFilesSvc.getAll.mockImplementation(({ entityId }: { entityId: string }) => {
        const rows = files[entityId] ?? [];
        return rows instanceof Error ? Promise.reject(rows) : Promise.resolve({ rows, count: rows.length });
      });
      mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, ...record });
      fixture.componentRef.setInput('id', String(record['id']));
      fixture.detectChanges();
      // Every request is a resolved promise, so one turn of the timer queue finishes the whole load.
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }

    it('lists the original’s files without a Remove button', async () => {
      await open({ id: '20', status: 'draft', resend_of_id: '7' }, { '7': [file('a', 'plan.pdf')] });

      expect(text()).toContain('plan.pdf');
      expect(text()).toContain('From the original newsletter');
      expect(text()).not.toContain(EMPTY_TEXT);
      expect(removeButtons()).toHaveLength(0);
    });

    it('shows them on a resend that has been sent', async () => {
      await open({ id: '21', status: 'sent', resend_of_id: '7' }, { '7': [file('a', 'plan.pdf')] });
      expect(text()).toContain('plan.pdf');
    });

    it('keeps them listed after another file is attached, and only the new one can be removed', async () => {
      const files: Record<string, unknown[]> = { '7': [file('a', 'plan.pdf')] };
      await open({ id: '22', status: 'draft', resend_of_id: '7' }, files);
      files['22'] = [file('b', 'map.pdf')];
      await component['onAttachmentSelected']({ target: { files: [new File(['x'], 'map.pdf')], value: '' } } as any);
      fixture.detectChanges();

      expect(text()).toContain('plan.pdf');
      expect(text()).toContain('map.pdf');
      expect(removeButtons()).toHaveLength(1);
      expect(component['attachments']()?.map((a) => a.id)).toEqual(['b']);
    });

    // A06-7: SendGrid refuses a larger message, so such a file is not even uploaded.
    it('refuses a file that makes the files too large together, and names them', async () => {
      const original = { id: 'a', filename: 'plan.pdf', size_bytes: MAX_NEWSLETTER_FILES_BYTES };
      await open({ id: '24', status: 'draft', resend_of_id: '7' }, { '7': [original] });
      mockFilesSvc.uploadFileDirectly.mockClear();

      await component['onAttachmentSelected']({ target: { files: [new File(['x'], 'map.pdf')], value: '' } } as any);

      expect(mockFilesSvc.uploadFileDirectly).not.toHaveBeenCalled();
      expect(mockAlerts.showError).toHaveBeenCalledWith(
        expect.stringMatching(/"map\.pdf" was not attached.*"plan\.pdf"/),
      );
    });

    it('says so when the original’s files cannot be loaded', async () => {
      await open({ id: '23', status: 'draft', resend_of_id: '7' }, { '7': new Error('offline') });
      expect(text()).toContain('We couldn’t load the files of the original newsletter.');
      expect(text()).not.toContain(EMPTY_TEXT);
    });

    it('does not say there are no files when they could not be loaded, and lists them after Try again', async () => {
      const files: Record<string, unknown[] | Error> = { '25': new Error('offline') };
      await open({ id: '25', status: 'draft', resend_of_id: null }, files);
      expect(text()).toContain('We couldn’t load the attachments.');
      expect(text()).not.toContain(EMPTY_TEXT);

      files['25'] = [file('b', 'map.pdf')];
      buttonNamed('Try again')?.click();
      await settle();
      expect(text()).toContain('map.pdf');
    });

    it('makes one request for a newsletter that is not a resend', async () => {
      await open({ id: '24', status: 'draft', resend_of_id: null }, {});
      expect(mockFilesSvc.getAll).toHaveBeenCalledTimes(1);
      expect(text()).toContain(EMPTY_TEXT);
    });
  });

  // C4:MAIL-10. Nothing ever counts replies, so the page showed 0 for every newsletter.
  // UX-44. Both buttons stayed enabled while one of them was working.
  it.each(['sendNow', 'cancelSchedule'] as const)(
    'runs one action on a scheduled newsletter after two clicks: %s',
    async (action) => {
      mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, status: 'scheduled' });
      await component['load']('1');
      let answer = (): void => undefined;
      const running = new Promise<void>((resolve) => (answer = resolve));
      mockNewslettersSvc.send.mockReturnValue(running);
      mockNewslettersSvc.cancelSchedule = vi.fn().mockReturnValue(running);

      const first = component[action]();
      await vi.waitFor(() => expect(component['scheduleAction']()).not.toBeNull());
      fixture.detectChanges();
      const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].filter((b) =>
        /Send now|Cancel schedule/.test(b.textContent ?? ''),
      );
      expect(buttons.map((b) => b.disabled)).toEqual([true, true]);
      await Promise.all([component['sendNow'](), component['cancelSchedule']()]);

      answer();
      await first;
      expect(mockNewslettersSvc.send.mock.calls.length + mockNewslettersSvc.cancelSchedule.mock.calls.length).toBe(1);
      expect(component['scheduleAction']()).toBeNull();
    },
  );

  it('shows and exports no number of replies', async () => {
    let exported = '';
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockReturnValue();
    const blobs = vi.spyOn(globalThis, 'Blob').mockImplementation(function (parts?: BlobPart[]) {
      exported = String(parts?.[0]);
      return {} as Blob;
    });
    component['exportReportCsv']();
    blobs.mockRestore();
    fixture.detectChanges();

    expect(exported).toContain('Unsubscribes');
    expect(exported).not.toContain('Replies');
    expect(fixture.nativeElement.textContent).not.toMatch(/\d+ (reply|replies)/);
  });

  // C4:MAIL-1 and F6:OUT-16. The page rebuilt the newsletter itself: the audience was refused and the
  // sender was left out. The server copies the stored newsletter now.
  describe('Duplicate newsletter', () => {
    it('has the server copy the stored newsletter, and opens the list', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await component['duplicateNewsletter']();

      expect(mockNewslettersSvc.duplicate).toHaveBeenCalledWith('1');
      expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Draft "Spring Update (copy)" created');
      expect(navigate).toHaveBeenCalledWith(['/newsletters']);
    });

    it('shows the reason when an exclusion can no longer be applied', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      mockNewslettersSvc.duplicate.mockRejectedValue(new Error('A list you excluded no longer exists.'));
      await component['duplicateNewsletter']();
      expect(mockAlerts.showError).toHaveBeenCalledWith('A list you excluded no longer exists.');
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  // F6:OUT-10, the same fault on this page.
  describe('an answer that arrives after the user has moved on', () => {
    const actions = {
      duplicate: () => component['duplicateNewsletter'](),
      createClickersList: () => component['createClickersList'](),
      resendToNonOpeners: () => {
        component['resendSubject'].set('A new subject');
        return component['confirmResend']();
      },
    };

    it.each([
      ['duplicate', 'left the page'],
      ['createClickersList', 'left the page'],
      ['resendToNonOpeners', 'left the page'],
      ['duplicate', 'opened another newsletter'],
      ['createClickersList', 'opened another newsletter'],
      ['resendToNonOpeners', 'opened another newsletter'],
    ] as const)('%s does not open a page when the user has %s', async (action, how) => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      let answer: (value: object) => void = () => undefined;
      mockNewslettersSvc[action].mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const running = actions[action]();
      if (how === 'left the page') fixture.destroy();
      else fixture.componentRef.setInput('id', '8');
      answer({ id: '5', name: 'Made', members: 3 });
      await running;
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  // Item 321 of the browser test: the estimated audience was shown as sent mail.
  describe('what the page says has been sent', () => {
    const noResults = {
      ...mockReport,
      timeline: [],
      top_links: [],
      most_engaged: [],
      unique_clickers: 0,
      bounces: { total: 0, hard: 0, soft: 0, dropped: 0, rows: [] },
      unsubscribes: { total: 0, reasons: [] },
    };

    const open = async (email: Record<string, unknown>) => {
      mockNewslettersSvc.getReport.mockResolvedValue(noResults);
      mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, bounce_count: 0, delivered_count: 0, ...email });
      await openNewsletter('other');
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    };
    const sentRow = () => component['funnel']().find((row) => row.label === 'Sent');

    it.each(['queuing', 'paused', 'failed'])(
      'is nothing for a %s newsletter that has mailed nobody, whatever the estimate',
      async (status) => {
        const text = await open({ status, total_recipients: 3, send_offset: 0 });

        expect(text).toContain('Nothing has been sent yet. Delivery results will appear here.');
        expect(component['tiles']().filter((tile) => tile.value === '—')).toHaveLength(2);
        for (const claim of ['Sent 3', 'of 3 sent', 'Every address accepted', 'Audience at send', 'What was sent']) {
          expect(text).not.toContain(claim);
        }
      },
    );

    it.each(['draft', 'scheduled'])('calls the number of a %s newsletter the people chosen', async (status) => {
      const text = await open({ status, total_recipients: 364, send_offset: 0 });
      expect(text).toContain('People chosen 364 people');
      expect(text).toContain('Only people who are subscribed in this newsletter’s campaign receive it');
      expect(text).not.toContain('364 recipients');
    });

    it.each(['sending', 'paused', 'failed'])('is the part reached so far for a %s newsletter', async (status) => {
      const text = await open({ status, total_recipients: 500, send_offset: 200, delivered_count: 190 });

      expect(sentRow()).toMatchObject({ count: '200', share: '40.0% of 500' });
      expect(text).toContain('95.0% of 200 sent');
      expect(text).not.toContain('Every address accepted');
    });

    it.each([
      ['sent', { delivered_count: 0 }],
      ['archived', { delivered_count: 490 }],
    ])('is everyone for a %s newsletter', async (status, results) => {
      const text = await open({ status, total_recipients: 500, send_offset: 0, ...results });

      expect(sentRow()).toMatchObject({ count: '500', share: '100%' });
      expect(text).toContain('Audience at send');
      expect(text).toContain('What was sent');
    });
  });

  it('should narrate audience changes since the send', () => {
    expect(component['audienceSinceSend']()).toBe('Since the send: 2 unsubscribed · 2 bounced.');
  });

  describe('while the newsletter is being sent', () => {
    const TURN_MS = 7000;
    const inStatus = (status: string, delivered_count: number) => ({ ...mockEmail, id: '7', status, delivered_count });

    beforeEach(async () => {
      vi.useFakeTimers();
      mockNewslettersSvc.getById.mockResolvedValue(inStatus('sending', 10));
      fixture.componentRef.setInput('id', '7');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
      mockNewslettersSvc.getById.mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(['sent', 'paused'])('shows the new count without a spinner, and stops once it is %s', async (status) => {
      const spinner = vi.spyOn(component['loading'], 'begin');
      mockNewslettersSvc.getById.mockResolvedValue(inStatus('sending', 250));
      await vi.advanceTimersByTimeAsync(TURN_MS);
      fixture.detectChanges();
      expect(component['email']()?.delivered_count).toBe(250);

      mockNewslettersSvc.getById.mockResolvedValue(inStatus(status, 480));
      await vi.advanceTimersByTimeAsync(TURN_MS);
      fixture.detectChanges();
      expect(component['email']()?.status).toBe(status);
      expect(spinner).not.toHaveBeenCalled();

      mockNewslettersSvc.getById.mockClear();
      await vi.advanceTimersByTimeAsync(5 * TURN_MS);
      expect(mockNewslettersSvc.getById).not.toHaveBeenCalled();
    });

    it('says how many emails have been sent, until the send is finished', async () => {
      const pageText = (): string => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');
      expect(pageText()).toContain('10 of 500 emails sent');

      mockNewslettersSvc.getById.mockResolvedValue(inStatus('sent', 480));
      await vi.advanceTimersByTimeAsync(TURN_MS);
      fixture.detectChanges();
      expect(pageText()).not.toContain('emails sent');
    });

    it('drops an answer that arrives after another newsletter was opened', async () => {
      let answer: (email: unknown) => void = () => undefined;
      mockNewslettersSvc.getById.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      await vi.advanceTimersByTimeAsync(TURN_MS);
      mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, id: '8' });
      fixture.componentRef.setInput('id', '8');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(100);
      answer(inStatus('sending', 300));
      await vi.advanceTimersByTimeAsync(100);
      expect(component['email']()?.id).toBe('8');
    });

    it('stops when the page is left', async () => {
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(5 * TURN_MS);
      expect(mockNewslettersSvc.getById).not.toHaveBeenCalled();
    });
  });

  const buttonNames = (): string[] =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
  /** Puts a newsletter on screen as the one with id 1. */
  const showAs = async (values: object): Promise<void> => {
    mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, ...values });
    await component['load']('1');
    fixture.detectChanges();
  };

  describe('sending a scheduled newsletter', () => {
    beforeEach(() => {
      mockNewslettersSvc.cancelSchedule = vi.fn().mockResolvedValue({});
      return showAs({ status: 'scheduled' });
    });

    it('sends nothing and keeps the schedule when the user cancels the question', async () => {
      mockDialogs.confirm.mockResolvedValue(false);
      await component['sendNow']();
      await component['cancelSchedule']();
      expect(mockDialogs.confirm).toHaveBeenCalledTimes(2);
      expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
      expect(mockNewslettersSvc.cancelSchedule).not.toHaveBeenCalled();
    });

    it('sends this newsletter once, and then shows its new status', async () => {
      mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, status: 'queuing' });
      await component['sendNow']();
      expect(mockNewslettersSvc.send.mock.calls).toEqual([['1']]);
      expect(component['email']()?.status).toBe('queuing');
      // Pressed again on the old button: it is no longer a scheduled newsletter.
      await component['sendNow']();
      expect(mockNewslettersSvc.send).toHaveBeenCalledTimes(1);
    });

    it('says why it was not sent or not cancelled, and never that it was', async () => {
      const refusal = new Error('This account is suspended pending a review.');
      mockNewslettersSvc.send.mockRejectedValue(refusal);
      mockNewslettersSvc.cancelSchedule.mockRejectedValue(refusal);
      await component['sendNow']();
      await component['cancelSchedule']();
      expect(mockAlerts.showError.mock.calls).toEqual([[refusal.message], [refusal.message]]);
      expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
      expect(component['scheduleAction']()).toBeNull();
    });

    it('takes it off the calendar', async () => {
      await component['cancelSchedule']();
      expect(mockNewslettersSvc.cancelSchedule.mock.calls).toEqual([['1']]);
      expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
    });
  });

  it.each(['draft', 'sent', 'sending', 'paused', 'failed'])(
    'does not send or unschedule a %s newsletter from here',
    async (status) => {
      await showAs({ status });
      await component['sendNow']();
      await component['cancelSchedule']();
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
      expect(buttonNames()).not.toContain('Send now');
    },
  );

  // The server refuses a Viewer as well; the page must not offer what will be refused.
  it.each([
    ['leaves out', 'may not', false],
    ['shows', 'may', true],
  ])('%s the buttons that send or copy for a user who %s change records', async (_what, _may, offered) => {
    canWrite.set(offered);
    const names: string[] = [];
    for (const status of ['scheduled', 'paused', 'sent', 'draft']) {
      fixture = TestBed.createComponent(NewsletterDetailComponent);
      component = fixture.componentInstance;
      fixture.componentRef.setInput('id', '1');
      mockNewslettersSvc.getById.mockResolvedValue({ ...mockEmail, status });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      names.push(...buttonNames());
    }
    expect(names).toContain('Export report CSV');
    const acting = ['Send now', 'Cancel schedule', 'Resume sending', 'Resend to non-openers', 'Duplicate newsletter'];
    for (const name of acting) expect(names.includes(name)).toBe(offered);
  });

  describe('resending to people who did not open', () => {
    it('is offered for a sent original only', async () => {
      expect(component['canResend']()).toBe(true);
      await showAs({ resend_of_id: '9' });
      expect(component['canResend']()).toBe(false);
      await showAs({ status: 'paused' });
      expect(component['canResend']()).toBe(false);
      component['openResendDialog']();
      expect(component['resendOpen']()).toBe(false);
    });

    it('needs a new subject, and sends once with the typed one', async () => {
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      component['openResendDialog']();
      expect(component['resendSubject']()).toBe('Spring is here');
      for (const subject of ['Spring is here', ' SPRING is here ', '   ']) {
        component['resendSubject'].set(subject);
        await component['confirmResend']();
      }
      expect(mockAlerts.showError).toHaveBeenCalledTimes(3);
      expect(mockNewslettersSvc.resendToNonOpeners).not.toHaveBeenCalled();

      component['resendSubject'].set(' Did you see this? ');
      await Promise.all([component['confirmResend'](), component['confirmResend']()]);
      expect(mockNewslettersSvc.resendToNonOpeners.mock.calls).toEqual([['1', 'Did you see this?']]);
    });

    it('keeps the window and the typed subject when it is refused', async () => {
      component['openResendDialog']();
      component['resendSubject'].set('Did you see this?');
      mockNewslettersSvc.resendToNonOpeners.mockRejectedValue(new Error('It was already resent.'));
      await component['confirmResend']();
      expect(mockAlerts.showError).toHaveBeenCalledWith('It was already resent.');
      expect(component['resendOpen']()).toBe(true);
      expect(component['resendSubject']()).toBe('Did you see this?');
      expect(component['isResending']()).toBe(false);
    });
  });

  it('removes a file only after a confirmation', async () => {
    await showAs({ status: 'draft' });
    const file = { id: 'f-1', filename: 'plan.pdf', size_bytes: 10 };
    mockDialogs.confirm.mockResolvedValue(false);
    await component['removeAttachment'](file);
    expect(mockFilesSvc.delete).not.toHaveBeenCalled();
    mockDialogs.confirm.mockResolvedValue(true);
    await component['removeAttachment'](file);
    expect(mockFilesSvc.delete.mock.calls.map(([id]: [string]) => id)).toEqual(['f-1']);
  });

  describe('when the page changes to another newsletter while a question is open', () => {
    const answerAfterLeaving = async (status: string, action: 'resumeSending' | 'sendNow' | 'cancelSchedule') => {
      await showAs({ status });
      mockDialogs.confirm.mockImplementation(async () => {
        await openNewsletter('2');
        return true;
      });
      await component[action]();
    };
    const sentTo = (): string[] => mockNewslettersSvc.send.mock.calls.map(([id]: [string]) => id);

    it('control: the question names the newsletter on screen, and that one is sent when the page stays', async () => {
      await showAs({ status: 'scheduled' });
      await component['sendNow']();
      expect(mockDialogs.confirm.mock.calls[0][0].title).toBe('Send "Spring Update" now?');
      expect(sentTo()).toEqual(['1']);
    });

    it.each([
      ['scheduled', 'sendNow'],
      ['paused', 'resumeSending'],
    ] as const)('does not send the other one (%s, %s)', async (status, action) => {
      await answerAfterLeaving(status, action);
      expect(sentTo()).not.toContain('2');
      expect(sentTo()).toEqual(['1']);
    });

    it('takes the newsletter that the question named off the calendar, not the other one', async () => {
      mockNewslettersSvc.cancelSchedule = vi.fn().mockResolvedValue({});
      await answerAfterLeaving('scheduled', 'cancelSchedule');
      expect(mockNewslettersSvc.cancelSchedule.mock.calls).toEqual([['1']]);
    });

    it.each([
      ['scheduled', 'sendNow'],
      ['paused', 'resumeSending'],
      ['scheduled', 'cancelSchedule'],
    ] as const)('does not read the first newsletter into the page of the second (%s, %s)', async (status, action) => {
      mockNewslettersSvc.cancelSchedule = vi.fn().mockResolvedValue({});
      await showAs({ status });
      mockDialogs.confirm.mockImplementation(async () => {
        await openNewsletter('2');
        mockNewslettersSvc.getById.mockClear();
        return true;
      });
      await component[action]();
      await settle();
      expect(mockNewslettersSvc.getById.mock.calls.map(([id]: [string]) => id)).not.toContain('1');
      expect(mockAlerts.showSuccess).toHaveBeenCalledTimes(1);
    });
  });

  // The address changes at once, but the page keeps the previous newsletter until the next one has been read.
  describe('while the next newsletter is still being read', () => {
    const file = new File(['x'], 'plan.pdf');
    const actions = {
      sendNow: { status: 'scheduled', run: () => component['sendNow'](), request: () => mockNewslettersSvc.send },
      cancelSchedule: {
        status: 'scheduled',
        run: () => component['cancelSchedule'](),
        request: () => mockNewslettersSvc.cancelSchedule,
      },
      resumeSending: {
        status: 'paused',
        run: () => component['resumeSending'](),
        request: () => mockNewslettersSvc.send,
      },
      deleteDraft: {
        status: 'draft',
        run: () => component['deleteDraft'](),
        request: () => mockNewslettersSvc.deleteDraft,
      },
      duplicateNewsletter: {
        status: 'sent',
        run: () => component['duplicateNewsletter'](),
        request: () => mockNewslettersSvc.duplicate,
      },
      confirmResend: {
        status: 'sent',
        run: () => {
          component['resendSubject'].set('A new subject');
          return component['confirmResend']();
        },
        request: () => mockNewslettersSvc.resendToNonOpeners,
      },
      createClickersList: {
        status: 'sent',
        run: () => component['createClickersList'](),
        request: () => mockNewslettersSvc.createClickersList,
      },
      exportBouncesCsv: {
        status: 'sent',
        run: () => component['exportBouncesCsv'](),
        request: () => mockNewslettersSvc.getBounces,
      },
    } as const;

    const startReadingTheNext = (): void => {
      mockNewslettersSvc.getById.mockReturnValue(new Promise(() => undefined));
      fixture.componentRef.setInput('id', '2');
      fixture.detectChanges();
    };

    it.each(Object.keys(actions) as (keyof typeof actions)[])(
      '%s acts on the newsletter whose name is on screen',
      async (name) => {
        vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        mockNewslettersSvc.cancelSchedule = vi.fn().mockResolvedValue({});
        mockNewslettersSvc.createClickersList.mockResolvedValue({ id: '5', name: 'Clickers', members: 3 });
        const action = actions[name];
        await showAs({ status: action.status });
        startReadingTheNext();
        expect(pageText()).toContain('Spring Update');

        await action.run();

        expect(action.request().mock.calls.map(([id]: [string]) => id)).toEqual(['1']);
      },
    );

    it('attaches a file to the newsletter whose name is on screen', async () => {
      mockFilesSvc.uploadFileDirectly.mockResolvedValue({});
      await showAs({ status: 'draft' });
      startReadingTheNext();

      await component['onAttachmentSelected']({ target: { files: [file], value: '' } } as unknown as Event);

      expect(mockFilesSvc.uploadFileDirectly.mock.calls.map(([, target]: [File, object]) => target)).toEqual([
        { entityType: 'newsletter', entityId: '1' },
      ]);
    });
  });

  describe('the list of attached files', () => {
    it('control: says that there are none when there are none', async () => {
      await showAs({ status: 'scheduled' });
      expect(pageText()).toContain('No files attached to this newsletter.');
    });

    it('does not say that there are none when they could not be read', async () => {
      mockFilesSvc.getAll.mockRejectedValue(new Error('Could not reach the server'));
      await showAs({ status: 'scheduled' });
      expect(pageText()).not.toContain('No files attached to this newsletter.');
    });

    it('says that they could not be loaded when a second reading fails, and lists them after Try again', async () => {
      mockFilesSvc.getAll.mockRejectedValue(new Error('Could not reach the server'));
      await showAs({ status: 'scheduled' });
      expect(pageText()).toContain('We couldn’t load the attachments.');

      mockFilesSvc.getAll.mockResolvedValue({ rows: [{ id: 'f-1', filename: 'plan.pdf', size_bytes: 10 }], count: 1 });
      buttonNamed('Try again')?.click();
      await settle();
      expect(pageText()).toContain('plan.pdf');
      expect(pageText()).not.toContain('We couldn’t load the attachments.');
    });

    it('does not keep a file on the list that it could not confirm after the file was removed', async () => {
      mockFilesSvc.getAll.mockResolvedValue({ rows: [{ id: 'f-1', filename: 'plan.pdf', size_bytes: 10 }], count: 1 });
      await showAs({ status: 'draft' });
      expect(pageText()).toContain('plan.pdf');

      mockFilesSvc.delete.mockResolvedValue(undefined);
      mockFilesSvc.getAll.mockRejectedValue(new Error('Could not reach the server'));
      await component['removeAttachment']({ id: 'f-1', filename: 'plan.pdf', size_bytes: 10 });
      fixture.detectChanges();

      expect(pageText()).not.toContain('plan.pdf');
      expect(pageText()).toContain('We couldn’t load the attachments.');
    });
  });
});
