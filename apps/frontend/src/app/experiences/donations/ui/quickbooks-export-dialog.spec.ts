import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { vi } from 'vitest';

import { DonationsService } from '../../../services/api/donations-service';
import { QuickBooksExportDialog } from './quickbooks-export-dialog';

describe('QuickBooksExportDialog', () => {
  const queueQuickBooksExport = vi.fn();
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };

  async function openDialog(): Promise<{ page: HTMLElement; type: (id: string, value: string) => void; submit: any }> {
    TestBed.configureTestingModule({
      providers: [
        { provide: DonationsService, useValue: { queueQuickBooksExport } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    const fixture = TestBed.createComponent(QuickBooksExportDialog);
    fixture.detectChanges();
    fixture.componentInstance.open();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    return {
      page,
      type: (id, value) => {
        const input = page.querySelector<HTMLInputElement>(`#${id}`);
        if (!input) throw new Error(`No field ${id}`);
        input.value = value;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      },
      submit: async () => {
        page.querySelector('form')?.dispatchEvent(new Event('submit'));
        await fixture.whenStable();
        fixture.detectChanges();
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 15) });
    HTMLDialogElement.prototype.showModal ??= vi.fn();
    HTMLDialogElement.prototype.close ??= vi.fn();
    localStorage.clear();
    queueQuickBooksExport.mockReset().mockResolvedValue({});
    alerts.showSuccess.mockReset();
    alerts.showError.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('exports last month, and offers the same accounts the next time', async () => {
    const first = await openDialog();
    first.type('qb-income', 'Gifts:Individual');
    await first.submit();
    expect(queueQuickBooksExport).toHaveBeenCalledWith({
      from: '2026-02-01',
      to: '2026-02-28',
      dateFormat: 'MM/DD/YYYY',
      cardAccount: 'Stripe Clearing',
      otherAccount: 'Undeposited Funds',
      incomeAccount: 'Gifts:Individual',
    });
    expect(alerts.showSuccess).toHaveBeenCalled();

    TestBed.resetTestingModule();
    const { page } = await openDialog();
    expect(page.querySelector<HTMLInputElement>('#qb-income')?.value).toBe('Gifts:Individual');
  });

  it.each([
    ['a last day before the first', 'qb-to', '2026-01-31', 'must not be before'],
    ['an account without a name', 'qb-card', '  ', 'name in QuickBooks'],
  ])('refuses %s', async (_what, id, value, message) => {
    const { page, type, submit } = await openDialog();
    type(id, value);
    await submit();
    expect(page.textContent).toContain(message);
    expect(queueQuickBooksExport).not.toHaveBeenCalled();
  });
});
