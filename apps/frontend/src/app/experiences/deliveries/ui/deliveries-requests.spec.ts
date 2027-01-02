import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { HouseholdsService } from '../../households/services/households-service';
import { DeliveriesRequestsService, type DeliveryRequestRow } from '../services/deliveries-requests-service';
import { DeliveriesRequests } from './deliveries-requests';

function request(id: string, geocoding_status: string, geocoding_over_limit = false): DeliveryRequestRow {
  return {
    id,
    status: 'new',
    source: 'staff',
    purpose: 'yard_sign',
    notes: null,
    created_at: '2026-01-05T12:00:00Z',
    person_id: null,
    person_name: null,
    household_id: `h${id}`,
    household_do_not_contact: false,
    address: `${id} Main St`,
    geocoding_status,
    geocoding_over_limit,
    geocoding_approximate: false,
    turf_id: null,
    turf_name: null,
  };
}

describe('DeliveriesRequests readiness', () => {
  function provide(rows: DeliveryRequestRow[]): void {
    TestBed.configureTestingModule({
      imports: [DeliveriesRequests],
      providers: [
        provideRouter([]),
        {
          provide: DeliveriesRequestsService,
          useValue: {
            getAll: vi.fn().mockResolvedValue({ rows, count: rows.length }),
            getStatusCounts: vi.fn().mockResolvedValue({}),
            getReadyCount: vi.fn().mockResolvedValue(0),
          },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showWarn: vi.fn() } },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role: 'user' }) } },
        {
          provide: HouseholdsService,
          useValue: {
            retryGeocoding: vi.fn().mockResolvedValue({ geocoding_status: 'pending', geocoding_over_limit: false }),
          },
        },
      ],
    });
  }

  it('names the daily limit, and shows a retried address as waiting', async () => {
    const rows = [request('1', 'pending', true), request('2', 'failed')];
    provide(rows);
    const fixture = TestBed.createComponent(DeliveriesRequests);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.textContent).toContain('Waiting: lookup limit');
    });
    expect(root.textContent).toContain('Address problem');
    expect(root.textContent).not.toContain('Locating…');

    root.querySelector<HTMLButtonElement>('pc-geocode-retry button')?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.textContent).toContain('Locating…');
    });
    expect(root.textContent).not.toContain('Address problem');
  });

  // C1:FIELD-1: otherwise nothing says why an approved request is on no outing.
  it('names a household that asked not to be contacted, while its request is open', async () => {
    const barred = { ...request('1', 'success'), status: 'approved', household_do_not_contact: true };
    provide([barred, { ...barred, id: '2', status: 'delivered' }, request('3', 'success')]);
    const fixture = TestBed.createComponent(DeliveriesRequests);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelectorAll('tbody tr')).toHaveLength(3);
    });
    const badges = [...root.querySelectorAll('tbody tr')].map((tr) => tr.textContent?.includes('Do not contact'));
    expect(badges).toEqual([true, false, false]);
  });

  describe('changing tab while requests are loading', () => {
    interface Tabs {
      activeTab: () => string;
      selected: () => Set<string>;
      setTab: (tab: string) => Promise<void>;
      toggle: (id: string) => void;
      approveSelected: () => Promise<void>;
    }

    async function openTabs() {
      provide([]);
      const svc = TestBed.inject(DeliveriesRequestsService);
      // Each request's address says which tab it was read for.
      const answer = (status: string) => ({
        rows: [{ ...request('1', 'success'), id: status, address: `${status} street` }],
        count: 1,
      });
      const getAll = vi.fn((o: { filterModel: { status: { value: string } } }): Promise<unknown> =>
        Promise.resolve(answer(o.filterModel.status.value)),
      );
      Object.assign(svc, { getAll });
      const fixture = TestBed.createComponent(DeliveriesRequests);
      const settle = async (): Promise<void> => {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      };
      await settle();
      const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text()).toContain('open street');
      return { answer, fixture, getAll, settle, svc, tabs: fixture.componentInstance as unknown as Tabs, text };
    }

    // F2:OPS-13
    it('shows the requests of the tab chosen last when the earlier tab answers later', async () => {
      const { answer, getAll, settle, tabs, text } = await openTabs();
      let late: (value: unknown) => void = () => undefined;
      getAll.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
      const first = tabs.setTab('approved');
      await tabs.setTab('declined');
      late(answer('approved'));
      await first;
      await settle();
      expect(tabs.activeTab()).toBe('declined');
      expect(text()).toContain('declined street');
      expect(text()).not.toContain('approved street');
    });

    // F2:OPS-13: the previous tab's rows stayed under the new tab's name, and could be selected.
    it('does not show the previous tab’s requests while the new tab loads, nor when it fails', async () => {
      const { getAll, settle, tabs, text } = await openTabs();
      let fail: (reason: Error) => void = () => undefined;
      getAll.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
      const running = tabs.setTab('approved');
      await settle();
      expect(text()).not.toContain('open street');
      expect(text()).not.toContain('No delivery requests in this view yet');
      fail(new Error('offline'));
      await running;
      await settle();
      expect(text()).not.toContain('open street');
      expect(text()).toContain('We couldn’t load these requests.');
    });

    it('says nothing about the failure of a tab the reader has left', async () => {
      const { getAll, settle, tabs, text } = await openTabs();
      let fail: (reason: Error) => void = () => undefined;
      getAll.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
      const first = tabs.setTab('approved');
      await tabs.setTab('declined');
      fail(new Error('offline'));
      await first;
      await settle();
      expect(text()).toContain('declined street');
      expect(TestBed.inject(AlertService).showError).not.toHaveBeenCalled();
    });

    it('keeps what was selected while an earlier approval was being saved', async () => {
      const { svc, tabs } = await openTabs();
      let finish: (value: unknown) => void = () => undefined;
      Object.assign(svc, { setStatus: vi.fn(() => new Promise((resolve) => (finish = resolve))) });
      tabs.toggle('open');
      const running = tabs.approveSelected();
      tabs.toggle('later');
      finish({ updated: 1 });
      await running;
      expect([...tabs.selected()]).toEqual(['later']);
    });
  });

  describe('approving and declining', () => {
    async function openWith(rows: DeliveryRequestRow[]) {
      provide(rows);
      const svc = TestBed.inject(DeliveriesRequestsService);
      const setStatus = vi.fn().mockResolvedValue(undefined);
      Object.assign(svc, { setStatus });
      const fixture = TestBed.createComponent(DeliveriesRequests);
      const root = fixture.nativeElement as HTMLElement;
      const settle = async (): Promise<void> => {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      };
      const press = async (label: RegExp): Promise<void> => {
        fixture.detectChanges();
        const button = [...root.querySelectorAll('button')].find((b) => label.test(b.textContent?.trim() ?? ''));
        if (!button) throw new Error(`There is no button ${label}.`);
        button.click();
        await settle();
      };
      await settle();
      return { alerts: TestBed.inject(AlertService), page: fixture.componentInstance, press, setStatus };
    }

    const rows = [
      request('1', 'success'),
      { ...request('2', 'success'), status: 'approved' },
      request('3', 'success'),
      request('4', 'success'),
    ];

    it('approves exactly the chosen requests, and only new ones are chosen by "select all"', async () => {
      const { page, press, setStatus } = await openWith(rows);
      page['selectAllNew']();
      page['toggle']('4');
      await press(/^Approve \d/);
      expect(setStatus.mock.calls).toEqual([[['1', '3'], 'approved']]);
      expect(page['selected']().size).toBe(0);
    });

    it('declines, and keeps the choice when the server refuses', async () => {
      const { alerts, page, press, setStatus } = await openWith(rows);
      page['toggle']('1');
      setStatus.mockRejectedValue(new Error('The campaign is archived.'));
      await press(/^Decline \d/);
      expect(setStatus.mock.calls).toEqual([[['1'], 'declined']]);
      expect(alerts.showError).toHaveBeenCalledWith('The campaign is archived.');
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect([...page['selected']()]).toEqual(['1']);
    });
  });
});
