import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AuthService } from '../../../auth/auth-service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DonationReceiptsPageComponent } from './donation-receipts-page';

describe('DonationReceiptsPageComponent year-end run', () => {
  const confirm = vi.fn();
  const runYearEndStatements = vi.fn();
  const listReceipts = vi.fn();
  const retryReceiptPdf = vi.fn();
  const listStatementRuns = vi.fn();
  const showError = vi.fn();
  const getSettingsStatus = vi.fn();

  function render(): HTMLElement {
    const fixture = TestBed.createComponent(DonationReceiptsPageComponent);
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  function needsAttentionToggle(page: HTMLElement): HTMLInputElement {
    const label = Array.from(page.querySelectorAll('label')).find((l) => l.textContent?.includes('Needs attention'));
    const input = label?.querySelector('input');
    if (!input) throw new Error('The filter is not on the page');
    return input;
  }

  function runButton(page: HTMLElement): HTMLButtonElement {
    const button = Array.from(page.querySelectorAll('button')).find((b) =>
      /Run \d{4} year-end/.test(b.textContent ?? ''),
    );
    if (!button) throw new Error('The year-end button is not on the page');
    return button;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 22, 12));
    listReceipts.mockReset().mockResolvedValue([]);
    listStatementRuns.mockReset().mockResolvedValue([]);
    showError.mockReset();
    getSettingsStatus.mockReset().mockResolvedValue(null);
    confirm.mockReset().mockResolvedValue(false);
    runYearEndStatements.mockReset().mockResolvedValue({ runId: '1' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: DonationReceiptsService,
          useValue: {
            listReceipts,
            listStatementRuns,
            getSettingsStatus,
            runYearEndStatements,
            retryReceiptPdf,
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: { showError, showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: AuthService, useValue: { getUser: () => ({ role: 'owner' }) } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  it('offers only years that have ended, so nobody sends documents before 31 December has passed', () => {
    const years = Array.from(render().querySelectorAll<HTMLOptionElement>('select[aria-label="Year"] option')).map(
      (o) => o.value,
    );
    expect(years).toEqual(['2025', '2024', '2023', '2022', '2021']);
  });

  it('warns that gifts recorded after the run are left out, and sends nothing when staff decline', async () => {
    runButton(render()).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

    expect(confirm.mock.calls[0]?.[0].message).toContain('Record every gift from 2025 before you continue.');
    // money2-1: the address given with a gift is enough.
    expect(confirm.mock.calls[0]?.[0].message).toContain('has a mailing address on file or gave one with a gift');
    await Promise.resolve();
    expect(runYearEndStatements).not.toHaveBeenCalled();
  });

  it('starts the run for the chosen year once staff confirm', async () => {
    confirm.mockResolvedValue(true);
    const page = render();
    const years = page.querySelector<HTMLSelectElement>('select[aria-label="Year"]');
    if (!years) throw new Error('no list of years');
    years.value = '2024';
    years.dispatchEvent(new Event('change'));
    runButton(page).click();
    await vi.waitFor(() => expect(runYearEndStatements.mock.calls).toEqual([[2024]]));
  });

  it.each([
    [{ regime: null, missing: ['type of tax receipt'], advisory: [] }, 'does not issue tax receipts'],
    [{ regime: 'cra_charity', missing: ['Registration number'], advisory: [] }, 'Still missing: Registration number'],
  ])('says in plain words what is not set up, with a link to the settings', async (status, expected) => {
    getSettingsStatus.mockResolvedValue({ complete: false, externalIssuance: false, message: 'x', ...status });
    const fixture = TestBed.createComponent(DonationReceiptsPageComponent);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain(expected);
    });
    expect(fixture.nativeElement.textContent).not.toContain('regime');
    expect(fixture.nativeElement.querySelector('pc-notice a')?.getAttribute('href')).toBe('/workspace/donations');
  });

  const RECEIPT = {
    id: 'r1',
    kind: 'acknowledgement',
    status: 'issued',
    receipt_number: 'A-2025-00001',
    donor_name: 'Dana Donor',
    donor_email: 'dana@example.com',
    amount_cents: 4000,
    currency: 'CAD',
    email_failed_at: '2026-01-02T12:00:00Z',
    email_error: 'Not emailed, because sending is paused for this workspace.',
  };

  // money2-6
  it('shows a document in its own currency after the workspace currency changed', async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.currency': 'USD' });
    listReceipts.mockResolvedValue([RECEIPT]);
    const page = render();
    await vi.waitFor(() => expect(page.textContent).toContain('A-2025-00001'));
    expect(page.textContent).toContain('CA$40.00');
  });

  // money2-5
  it('lists acknowledgements that need attention, and says first why one was not emailed', async () => {
    listReceipts.mockResolvedValue([RECEIPT]);
    const page = render();
    await vi.waitFor(() => expect(page.textContent).toContain('A-2025-00001'));
    expect(listReceipts.mock.calls[0]?.[0].kinds).not.toContain('acknowledgement');

    const badge = Array.from(page.querySelectorAll('span')).find((s) => s.textContent?.trim() === 'Email failed');
    expect(badge?.closest<HTMLElement>('[title]')?.title).toBe(
      'Not emailed, because sending is paused for this workspace. Check the address, or download the PDF and send it.',
    );

    const toggle = Array.from(page.querySelectorAll('label')).find((l) => l.textContent?.includes('Needs attention'));
    toggle?.querySelector('input')?.click();
    await vi.waitFor(() => expect(listReceipts).toHaveBeenCalledTimes(2));
    expect(listReceipts.mock.calls[1]?.[0]).toMatchObject({
      needsAttention: true,
      kinds: expect.arrayContaining(['acknowledgement', 'per_gift', 'cumulative', 'statement']),
    });
  });

  it('lists every acknowledgement when they are asked for, also those without a problem', async () => {
    const page = render();
    const box = Array.from(page.querySelectorAll('label')).find((l) => l.textContent?.includes('Show acknowledg'));
    box?.querySelector('input')?.click();
    await vi.waitFor(() => expect(listReceipts).toHaveBeenCalledTimes(2));
    expect(listReceipts.mock.calls[1]?.[0].needsAttention).toBeUndefined();
    expect(listReceipts.mock.calls[1]?.[0].kinds).toContain('acknowledgement');
  });

  it('offers a new try for the document that failed only, and reads the list again', async () => {
    retryReceiptPdf.mockReset().mockResolvedValue(undefined);
    listReceipts.mockResolvedValue([
      { ...RECEIPT, file_id: null },
      { ...RECEIPT, id: 'r2', file_id: null, pdf_failed_at: '2026-01-02T12:00:00Z' },
      { ...RECEIPT, id: 'r3', file_id: 'f3', pdf_failed_at: '2026-01-02T12:00:00Z' },
    ]);
    const page = render();
    const retries = (): HTMLButtonElement[] =>
      Array.from(page.querySelectorAll('button')).filter((b) => b.textContent?.includes('Retry PDF'));
    await vi.waitFor(() => expect(retries()).toHaveLength(1));
    retries()[0]?.click();
    await vi.waitFor(() => expect(listReceipts).toHaveBeenCalledTimes(2));
    expect(retryReceiptPdf.mock.calls).toEqual([[{ receiptId: 'r2' }]]);
  });

  it('says that the receipts could not be loaded, and loads them on Try again', async () => {
    listReceipts.mockRejectedValueOnce(new Error('connection lost'));
    const page = render();
    await vi.waitFor(() => expect(page.textContent).toContain('We couldn’t load the receipts.'));
    expect(page.textContent).not.toContain('No receipts yet');
    expect(showError).not.toHaveBeenCalled();

    listReceipts.mockResolvedValue([RECEIPT]);
    Array.from(page.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Try again')
      ?.click();
    await vi.waitFor(() => expect(page.textContent).toContain('A-2025-00001'));
  });

  it('does not say that there are no receipts when only the filter leaves none', async () => {
    listReceipts.mockResolvedValueOnce([RECEIPT]);
    const page = render();
    await vi.waitFor(() => expect(page.textContent).toContain('A-2025-00001'));
    needsAttentionToggle(page).click();
    await vi.waitFor(() => expect(page.textContent).toContain('No receipt needs attention'));
    expect(page.textContent).not.toContain('No receipts yet');
  });

  describe('while a run is active', () => {
    const run = (status: string, made: number) => ({
      id: '7',
      year: 2025,
      status,
      donors_total: 40,
      generated_count: made,
      emailed_count: made,
      skipped_no_email: 0,
      failed_count: 0,
      error: null,
      created_at: '2026-12-22T12:00:00Z',
    });
    /** Long enough for a reply to be on screen. */
    const flush = () => vi.advanceTimersByTimeAsync(50);

    beforeEach(() => {
      vi.useRealTimers();
      vi.useFakeTimers();
    });

    async function open(): Promise<ComponentFixture<DonationReceiptsPageComponent>> {
      const fixture = TestBed.createComponent(DonationReceiptsPageComponent);
      document.body.appendChild(fixture.nativeElement);
      fixture.autoDetectChanges();
      await flush();
      return fixture;
    }

    it('reads its counts again by itself, and the receipts once when it has ended', async () => {
      listStatementRuns.mockResolvedValueOnce([run('running', 3)]);
      const page = (await open()).nativeElement as HTMLElement;
      expect(page.textContent).toContain('3 of 40 documents');
      expect(listReceipts).toHaveBeenCalledTimes(1);

      listStatementRuns.mockResolvedValueOnce([run('running', 21)]);
      await vi.advanceTimersByTimeAsync(5000);
      await flush();
      expect(page.textContent).toContain('21 of 40 documents');
      expect(listReceipts).toHaveBeenCalledTimes(1);

      listStatementRuns.mockResolvedValue([run('completed', 40)]);
      listReceipts.mockResolvedValue([RECEIPT]);
      await vi.advanceTimersByTimeAsync(5000);
      await flush();
      expect(page.textContent).toContain('Completed');
      expect(page.textContent).toContain('A-2025-00001');

      const calls = listStatementRuns.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(listStatementRuns).toHaveBeenCalledTimes(calls);
    });

    it('stops when the page is left', async () => {
      listStatementRuns.mockResolvedValue([run('running', 3)]);
      const fixture = await open();
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(listStatementRuns).toHaveBeenCalledTimes(1);
    });
  });
});
