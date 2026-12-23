import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AuthService } from '../../../auth/auth-service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DonationReceiptsPageComponent } from './donation-receipts-page';

describe('DonationReceiptsPageComponent year-end run', () => {
  const confirm = vi.fn();
  const runYearEndStatements = vi.fn();

  function render(): HTMLElement {
    const fixture = TestBed.createComponent(DonationReceiptsPageComponent);
    fixture.detectChanges();
    return fixture.nativeElement;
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
    confirm.mockReset().mockResolvedValue(false);
    runYearEndStatements.mockReset().mockResolvedValue({ runId: '1' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: DonationReceiptsService,
          useValue: {
            listReceipts: vi.fn().mockResolvedValue([]),
            listStatementRuns: vi.fn().mockResolvedValue([]),
            getSettingsStatus: vi.fn().mockResolvedValue(null),
            runYearEndStatements,
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: AuthService, useValue: { getUser: () => ({ role: 'owner' }) } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  it('offers only years that have ended, so nobody sends documents before 31 December has passed', () => {
    const years = Array.from(render().querySelectorAll('option')).map((o) => o.value);
    expect(years).toEqual(['2025', '2024', '2023', '2022', '2021']);
  });

  it('warns that gifts recorded after the run are left out, and sends nothing when staff decline', async () => {
    runButton(render()).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

    expect(confirm.mock.calls[0]?.[0].message).toContain('Record every gift from 2025 before you continue.');
    await Promise.resolve();
    expect(runYearEndStatements).not.toHaveBeenCalled();
  });

  it('starts the run for the chosen year once staff confirm', async () => {
    confirm.mockResolvedValue(true);
    runButton(render()).click();
    await vi.waitFor(() => expect(runYearEndStatements).toHaveBeenCalledWith(2025));
  });
});
