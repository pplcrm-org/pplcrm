import { signal, type WritableSignal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { By } from '@angular/platform-browser';
import { DONATION_FILTER_FIELDS, DONATION_RECEIPT_STATES, gridFilterFieldNames } from '@common';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { provideDataGridConfig } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { CachedPageShownService } from '../../../routing/cached-page-shown.service';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DonationsChangedService } from '../../../services/api/donations-changed.service';
import { AddressParams } from '../../../shared/address-params.service';
import { DonationsGridComponent } from './donations-grid';
import { RecordDonationDialog } from './record-donation-dialog';
import { DonationsService } from '../../../services/api/donations-service';

import type { CellParams, ColumnDef } from '@frontend/shared/components/datagrid/grid-defaults';

/** The grid's ngOnInit kicks off fire-and-forget async work that whenStable() doesn't track. */
async function flushGrid(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 5; i++) {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * Opens the next grid on the route of `scope`. Replaces the route's data instead of changing it: the
 * router freezes that object when a navigation ends, which can happen in the middle of a test.
 */
function setRouteScope(scope: string): void {
  TestBed.inject(ActivatedRoute).snapshot.data = { scope };
}

describe('DonationsGridComponent', () => {
  let fixture: ComponentFixture<DonationsGridComponent>;
  let component: DonationsGridComponent;
  let mockDonationsSvc: any;
  let mockAlertSvc: any;
  let canWrite: WritableSignal<boolean>;

  const rows = [
    {
      id: '1',
      pledge_id: null,
      person_id: 'p1',
      donor_name: 'Jane Doe',
      person_first_name: 'Jane',
      person_last_name: 'Doe',
      person_email: 'jane@example.com',
      amount: 5000,
      status: 'succeeded',
      method: 'card',
      receipt_status: 'receipted',
      receipt_id: 'r1',
      receipt_number: 'R-2026-00001',
      country: 'CA',
      state: 'ON',
      created_at: new Date(),
    },
  ];

  const summary = {
    totalCents: 15000,
    totalCount: 2,
    thisMonthCents: 5000,
    thisMonthCount: 1,
    lastMonthCents: 10000,
    acknowledgedThisMonth: 1,
    activePledgeCount: 2,
    byCurrency: [currencyTotals('CAD')],
  };

  function currencyTotals(currency: string) {
    return {
      currency,
      totalCents: 15000,
      totalCount: 2,
      thisMonthCents: 5000,
      thisMonthCount: 1,
      lastMonthCents: 10000,
    };
  }

  function findCol(field: string): ColumnDef {
    const col = (component as any).col.find((c: ColumnDef) => c.field === field);
    expect(col).toBeDefined();
    return col;
  }

  beforeEach(async () => {
    const refreshCount = signal(0);
    canWrite = signal(true);
    mockDonationsSvc = {
      listScope: 'all',
      refreshCount,
      // The real one bumps the signal the child grid watches — keep that, so these tests prove the
      // grid actually re-fetches rather than that a spy was called.
      triggerRefresh: vi.fn(() => refreshCount.update((n) => n + 1)),
      abort: vi.fn(),
      getAll: vi.fn().mockResolvedValue({ rows, count: rows.length }),
      getAllArchived: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      getLedgerSummary: vi.fn().mockResolvedValue(summary),
      queueExport: vi.fn().mockResolvedValue({}),
      logInstantExport: vi.fn().mockResolvedValue({}),
    };
    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      showInfo: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [DonationsGridComponent],
      providers: [
        provideRouter([]),
        { provide: DonationsService, useValue: mockDonationsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: CAN_WRITE, useValue: canWrite },
        // The grid's Tags/Issues filter pills load tag names on init — keep that off the network.
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();

    // The component declares its own providers (a component-scoped DonationsService and the
    // AbstractAPIService alias the child grid injects) — swap the whole set for the mock,
    // or the grid quietly fetches through a real service (test trap #1 in pplcrm-datagrid).
    TestBed.overrideComponent(DonationsGridComponent, {
      set: {
        providers: [
          { provide: DonationsService, useValue: mockDonationsSvc },
          { provide: AbstractAPIService, useValue: mockDonationsSvc },
          provideDataGridConfig({
            messages: { entityNoun: 'gift', entityNounPlural: 'gifts', exportEntity: 'donations' },
            exportOnServer: true,
          }),
        ],
      },
    });

    fixture = TestBed.createComponent(DonationsGridComponent);
    component = fixture.componentInstance;
  });

  it('loads the server-side summary and computes the header tiles from it', async () => {
    await flushGrid(fixture);

    expect(mockDonationsSvc.getLedgerSummary).toHaveBeenCalledWith('all');
    expect(component['totalRaised']()).toBe('CA$150.00');
    expect(component['totalGiftCount']()).toBe(2);
    expect(component['thisMonthTotal']()).toBe('CA$50.00');
    expect(component['averageGift']()).toBe('CA$50.00');
    expect(component['monthlyDonorCount']()).toBe(2);
    expect(component['acknowledgedThisMonth']()).toBe(1);
    // 50 this month vs 100 last month.
    expect(component['monthOverMonthDelta']()).toBe(-50);
    expect(component['headerSentence']()).toContain('raised in total across 2 gifts');
  });

  // G8-7: totals that had not arrived were shown as totals of zero.
  it.each(['all', 'one-time'])('states no totals on the %s page until they have arrived', async (scope) => {
    setRouteScope(scope);
    let answer: (value: typeof summary) => void = () => undefined;
    mockDonationsSvc.getLedgerSummary.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    fixture = TestBed.createComponent(DonationsGridComponent);
    component = fixture.componentInstance;
    const text = () => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

    await flushGrid(fixture);
    expect(text()).toContain('Jane Doe');
    for (const claim of ['recorded yet', '$0.00', '0 gifts', '0/0', 'could not be loaded']) {
      expect(text()).not.toContain(claim);
    }

    answer(summary);
    await flushGrid(fixture);
    expect(text()).toContain(scope === 'all' ? 'CA$150.00 raised in total' : 'CA$50.00 raised this month');
    expect(text()).toContain('all time · 2 gifts');
  });

  // UX-38: the "Record donation" command of the search window.
  it.each([
    [true, 1],
    [false, 0],
  ])('opens the donation form from its link for someone who may record gifts (%s)', async (mayWrite, times) => {
    canWrite.set(mayWrite);
    const open = vi.spyOn(RecordDonationDialog.prototype, 'open').mockImplementation((): void => undefined);
    const address = TestBed.inject(AddressParams);
    const write = vi.spyOn(address, 'write').mockResolvedValue();
    const route = TestBed.inject(ActivatedRoute);
    Object.defineProperty(route, 'queryParamMap', {
      value: of(convertToParamMap({ record: '1' })),
      configurable: true,
    });
    fixture = TestBed.createComponent(DonationsGridComponent);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(open).toHaveBeenCalledTimes(times);
    expect(write).toHaveBeenCalledExactlyOnceWith(route, { record: null });
    open.mockRestore();
  });

  it('says that there are no donations once the totals say so', async () => {
    mockDonationsSvc.getLedgerSummary.mockResolvedValue({
      ...summary,
      totalCount: 0,
      thisMonthCount: 0,
      byCurrency: [],
    });
    await flushGrid(fixture);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No donations recorded yet');
  });

  it('lets the grid fetch its page through the service (AbstractAPIService contract)', async () => {
    await flushGrid(fixture);

    expect(mockDonationsSvc.getAll).toHaveBeenCalled();
    const [options] = mockDonationsSvc.getAll.mock.calls[0];
    expect(options.startRow).toBe(0);
  });

  // UX-25: Import & export told users to export donations here, and there was no Export.
  describe('Export', () => {
    const html = () => fixture.nativeElement as HTMLElement;
    const exportButtons = () =>
      [...html().querySelectorAll('button')].filter((button) => /^Export\b/.test(button.textContent?.trim() ?? ''));
    const gridOf = () => fixture.debugElement.query(By.directive(DataGrid)).componentInstance as DataGrid<any, any>;

    it('asks the server for the file, with the sort and filters of the list', async () => {
      await flushGrid(fixture);
      expect(exportButtons().length).toBeGreaterThan(0);
      gridOf().selectAddFilterField('receipt_status');
      gridOf().addFilterValue.set('none');
      gridOf().applyAddFilter();
      await flushGrid(fixture);
      exportButtons()[0]?.click();
      await flushGrid(fixture);
      const [input] = mockDonationsSvc.queueExport.mock.calls[0];
      expect(input.entity).toBe('donations');
      expect(input.options.filterModel).toMatchObject({ receipt_status: { op: 'equals', value: 'none' } });
      expect(input.selectedIds).toBeUndefined();
      expect(mockDonationsSvc.logInstantExport).not.toHaveBeenCalled();
    });

    it('asks for the ticked gifts only', async () => {
      await flushGrid(fixture);
      html().querySelector<HTMLInputElement>('tbody input[type="checkbox"]')?.click();
      await flushGrid(fixture);
      gridOf().doExportSelected();
      await flushGrid(fixture);
      expect(mockDonationsSvc.queueExport.mock.calls[0][0].selectedIds).toEqual(['1']);
    });

    it('is not offered to a viewer, who has no rows to tick either', async () => {
      canWrite.set(false);
      await flushGrid(fixture);
      expect(html().textContent).toContain('Jane Doe');
      expect(exportButtons()).toEqual([]);
      expect(html().querySelector('tbody input[type="checkbox"]')).toBeNull();
    });
  });

  it('offers no sort on the Receipt column, which the list cannot sort by', async () => {
    await flushGrid(fixture);
    const headings = [...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-header-label]')];
    const tagOf = (text: string) => headings.find((heading) => heading.textContent?.trim() === text)?.tagName;
    expect(tagOf('Date'), 'control').toBe('BUTTON');
    expect(tagOf('Receipt')).toBe('SPAN');
  });

  it('fixes the service scope from its route before the grid first fetches', async () => {
    setRouteScope('one-time');

    fixture = TestBed.createComponent(DonationsGridComponent);
    component = fixture.componentInstance;
    await flushGrid(fixture);

    expect(mockDonationsSvc.listScope).toBe('one-time');
    expect(mockDonationsSvc.getLedgerSummary).toHaveBeenCalledWith('one-time');
    expect(component['headerSentence']()).toContain('raised this month');
  });

  it('reloads the summary and refreshes the grid when a gift is written anywhere', async () => {
    await flushGrid(fixture);
    mockDonationsSvc.getLedgerSummary.mockClear();

    // What DonationsService raises after any successful donation write — from this page's own
    // dialog, the sibling tab, or a person's page. Without it a tab held in the route-reuse cache
    // showed its old rows until the browser reloaded.
    TestBed.inject(DonationsChangedService).notify();
    await flushGrid(fixture);

    expect(mockDonationsSvc.getLedgerSummary).toHaveBeenCalledTimes(1);
    expect(mockDonationsSvc.triggerRefresh).toHaveBeenCalled();
  });

  // G8-2: a gift through a donation page, for example. Both tabs stay in memory.
  it.each([false, true])('is read again, once, when it is shown again (gift recorded here: %s)', async (here) => {
    await flushGrid(fixture);
    mockDonationsSvc.getAll.mockClear().mockResolvedValue({
      rows: [...rows, { ...rows[0], id: '2', person_first_name: 'Ada' }],
      count: 2,
    });
    mockDonationsSvc.getLedgerSummary.mockClear().mockResolvedValue({ ...summary, totalCount: 3 });
    TestBed.inject(CachedPageShownService).notify();
    if (here) TestBed.inject(DonationsChangedService).notify();
    await flushGrid(fixture);

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Ada Doe');
    expect(text).toContain('raised in total across 3 gifts');
    expect(mockDonationsSvc.getAll).toHaveBeenCalledTimes(1);
    expect(mockDonationsSvc.getLedgerSummary).toHaveBeenCalledTimes(1);
  });

  it('reads the rows and the totals once when it is opened after a gift was recorded elsewhere', async () => {
    fixture.destroy();
    TestBed.inject(DonationsChangedService).notify();
    fixture = TestBed.createComponent(DonationsGridComponent);
    await flushGrid(fixture);
    expect(mockDonationsSvc.getAll).toHaveBeenCalledTimes(1);
    expect(mockDonationsSvc.getLedgerSummary).toHaveBeenCalledTimes(1);
  });

  it('fetches a fresh page of rows after that tick, not just the totals', async () => {
    await flushGrid(fixture);
    const before = mockDonationsSvc.getAll.mock.calls.length;
    expect(before).toBeGreaterThan(0);

    const withNewGift = [...rows, { ...rows[0], id: '2', donor_name: 'New Donor' }];
    mockDonationsSvc.getAll.mockResolvedValue({ rows: withNewGift, count: withNewGift.length });
    TestBed.inject(DonationsChangedService).notify();
    await flushGrid(fixture);

    expect(mockDonationsSvc.getAll.mock.calls.length).toBeGreaterThan(before);
  });

  it('says in place of the totals that they could not be loaded, and loads them on Try again', async () => {
    mockDonationsSvc.getLedgerSummary.mockRejectedValueOnce(new Error('boom'));
    const page = fixture.nativeElement as HTMLElement;

    await flushGrid(fixture);
    expect(page.textContent).toContain('We couldn’t load the donation totals. The gifts below are not affected.');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    Array.from(page.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Try again')
      ?.click();
    await flushGrid(fixture);
    expect(page.textContent).toContain('CA$150.00');
    expect(page.textContent).not.toContain('We couldn’t load the donation totals');
  });

  it('keeps the totals on screen when they cannot be read again', async () => {
    await flushGrid(fixture);
    mockDonationsSvc.getLedgerSummary.mockRejectedValueOnce(new Error('boom'));
    component['retrySummary']();
    await flushGrid(fixture);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('CA$150.00');
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('We couldn’t refresh the donation totals. Try again.');
  });

  it('says that the average is of this month, and counts one gift as one', async () => {
    await flushGrid(fixture);
    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toMatch(/Average gift this month\s*CA\$50\.00\s*across 1 gift(?!s)/);
  });

  it('renders the donor cell from the joined name with the email as subtitle', () => {
    const col = findCol('donor_name');
    const params: CellParams = { data: rows[0], value: null, colDef: col };
    expect(col.valueGetter?.(params)).toBe('Jane Doe');
    expect(col.doorSubtitle?.(params)).toBe('jane@example.com');
  });

  it('renders receipt badges by status, never marking an acknowledgement green', () => {
    const col = findCol('receipt_status');
    const receipted = col.cellRenderer?.({ data: rows[0], value: 'receipted', colDef: col });
    expect(String(receipted)).toContain('badge-success');
    expect(String(receipted)).toContain('R-2026-00001');

    const acknowledged = col.cellRenderer?.({ data: { receipt_number: null }, value: 'acknowledged', colDef: col });
    expect(String(acknowledged)).toContain('Acknowledged');
    expect(String(acknowledged)).not.toContain('badge-success');

    const none = col.cellRenderer?.({ data: {}, value: 'none', colDef: col });
    expect(String(none)).toContain('Not sent');
  });

  it('filters by receipt status, with the labels the column shows', async () => {
    await flushGrid(fixture);
    const grid = fixture.debugElement.query(By.directive(DataGrid)).componentInstance as DataGrid<any, any>;
    const columns = gridFilterFieldNames(DONATION_FILTER_FIELDS, 'columns').sort();
    expect(
      grid
        .addFilterFields()
        .map((f) => f.field)
        .sort(),
    ).toEqual(columns);

    grid.selectAddFilterField('receipt_status');
    expect(grid.addFilterOperators().map((op) => op.label)).toEqual(['is', 'is not']);
    const render = findCol('receipt_status').cellRenderer;
    const choices = grid.addFilterChoices() ?? [];
    expect(choices).toHaveLength(DONATION_RECEIPT_STATES.length);
    for (const { value, label } of choices) {
      expect(String(render?.({ data: {}, value, colDef: findCol('receipt_status') }))).toContain(label);
    }

    grid.addFilterValue.set('none');
    grid.applyAddFilter();
    await flushGrid(fixture);
    expect(mockDonationsSvc.getAll.mock.calls.at(-1)[0].filterModel).toMatchObject({
      receipt_status: { op: 'equals', value: 'none' },
    });
    expect(grid['filterChips']().map((chip) => chip.label)).toEqual(['Receipt: is Not sent']);
  });

  it('shows the amount kept, and how much of the gift was refunded', () => {
    const col = findCol('amount');
    const partly = String(col.cellRenderer?.({ data: { refunded_amount: 1000 }, value: 4000, colDef: col }));
    expect(partly).toContain('CA$40.00');
    expect(partly).toContain('CA$10.00 refunded');

    const whole = String(col.cellRenderer?.({ data: { refunded_amount: 0 }, value: 5000, colDef: col }));
    expect(whole).toBe('CA$50.00');
  });

  // money2-6: a gift keeps the currency it was charged in when the workspace setting changes.
  describe('when the workspace currency has changed since', () => {
    beforeEach(() => TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.currency': 'USD' }));

    it('shows each gift in its own currency', () => {
      const col = findCol('amount');
      const cell = col.cellRenderer?.({ data: { currency: 'CAD', refunded_amount: 1000 }, value: 4000, colDef: col });
      expect(String(cell)).toContain('CA$40.00');
      expect(String(cell)).toContain('CA$10.00 refunded');
    });

    it('adds up each currency by itself', async () => {
      mockDonationsSvc.getLedgerSummary.mockResolvedValue({
        ...summary,
        totalCount: 3,
        thisMonthCount: 2,
        byCurrency: [
          currencyTotals('CAD'),
          { ...currencyTotals('USD'), totalCents: 700, totalCount: 1, thisMonthCents: 700, lastMonthCents: 0 },
        ],
      });
      await flushGrid(fixture);

      expect(component['totalRaised']()).toBe('CA$150.00 + $7.00');
      expect(component['thisMonthTotal']()).toBe('CA$50.00 + $7.00');
      expect(component['averageGift']()).toBe('CA$50.00 · $7.00');
      expect(component['monthOverMonthDelta']()).toBeNull();
      expect(component['headerSentence']()).toBe('CA$150.00 + $7.00 raised in total across 3 gifts');
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Gifts in more than one currency');
      expect(text).not.toContain('No prior month to compare');
    });
  });

  it('marks pledge installments with a Monthly badge in the method cell', () => {
    const col = findCol('method');
    const installment = col.cellRenderer?.({ data: { pledge_id: 'pl1' }, value: 'card', colDef: col });
    expect(String(installment)).toContain('Monthly');

    const oneTime = col.cellRenderer?.({ data: { pledge_id: null }, value: 'card', colDef: col });
    expect(String(oneTime)).not.toContain('Monthly');
  });
});
