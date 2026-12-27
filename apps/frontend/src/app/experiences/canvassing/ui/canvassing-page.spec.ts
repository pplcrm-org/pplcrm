import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router, provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { OrgModeService } from '../../../services/org-mode.service';
import { DeliveriesRequestsService } from '../../deliveries/services/deliveries-requests-service';
import { CanvassingService, type Coverage, type FieldReport, type TurfListItem } from '../services/canvassing-service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { CanvassingPage } from './canvassing-page';
import { TURF_NAME_MAX_LENGTH } from './turf-vocabulary';

/** The whole coverage picture, as the request that names no rectangle answers it. */
function fullCoverage(overrides: Partial<Extract<Coverage, { doors_only: false }>> = {}) {
  return {
    doors_only: false as const,
    doors: [
      { lat: 45.41, lng: -75.69, status: 'conversation' as const },
      { lat: 45.42, lng: -75.68, status: 'not_yet' as const },
    ],
    doors_in_view: 2,
    doors_total: 2,
    turfs: [
      {
        id: '1',
        name: 'Turf 1',
        boundary_name: 'W1',
        path: [
          { lat: 45.4, lng: -75.7 },
          { lat: 45.4, lng: -75.6 },
          { lat: 45.5, lng: -75.6 },
        ],
        doors: 2,
        conversation: 1,
        attempted: 0,
        not_yet: 1,
      },
    ],
    byBoundary: [{ boundary_name: 'W1', doors: 2, conversation: 1, attempted: 0, not_yet: 1 }],
    boundary_label: 'Ward',
    boundary_label_plural: 'Wards',
    ...overrides,
  };
}

/** The answer to a pan: the doors inside the new rectangle and nothing else. */
function doorsOnly(doors: { lat: number; lng: number; status: 'conversation' | 'attempted' | 'not_yet' }[]) {
  return { doors_only: true as const, doors, doors_in_view: doors.length };
}

function report(overrides: Partial<FieldReport> = {}): FieldReport {
  return {
    doors: 12,
    results: 12,
    conversations: 5,
    contactRatePct: 42,
    supportIds: 3,
    responseMix: {
      supporter: 3,
      undecided: 1,
      non_supporter: 1,
      not_voting: 0,
      already_voted: 0,
      reminded: 0,
      no_answer: 7,
    },
    deliveries: 0,
    perDay: [{ day: '2026-08-01', doors: 12, conversations: 5, no_answer: 7, deliveries: 0 }],
    byHour: [{ hour: 13, conversations: 5, attempts: 12 }],
    byTeam: [],
    topCanvassers: [{ name: 'Dana', doors: 12 }],
    byMode: [{ mode: 'canvass', doors: 12, conversations: 5, supporter: 3, already_voted: 0, reminded: 0 }],
    ...overrides,
  };
}

/** A promise the test decides the fate of, for standing in for a read that has not answered yet. */
interface Deferred<T> {
  promise: Promise<T>;
  reject: (reason: Error) => void;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let settleWith: (value: T) => void = () => undefined;
  let failWith: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    settleWith = res;
    failWith = rej;
  });
  return { promise, reject: (reason) => failWith(reason), resolve: (value) => settleWith(value) };
}

const SUMMARY = { turfCount: 1, inFieldCount: 0, doorsAttempted: 1, doorsTotal: 2, waitingCount: 0 };
const TODAY = {
  doorsKnocked: 1,
  conversations: 1,
  responseMix: {
    supporter: 1,
    undecided: 0,
    non_supporter: 0,
    not_voting: 0,
    already_voted: 0,
    reminded: 0,
    no_answer: 0,
  },
};
/** Longer than the wait after a pan, shorter than the time between two automatic refreshes. */
const SETTLED_MS = 5_000;
const VIEWPORT = { north: 45.5, south: 45.3, east: -75.6, west: -75.8, zoom: 12 };

const TURF = {
  id: '1',
  campaign_id: '1',
  name: 'Outing 1',
  status: 'assigned',
  mode: 'delivery',
  travel: 'drive',
  list_id: null,
  list_name: null,
  target_doors: 20,
  boundary_name: null,
  boundary_set_id: null,
  centroid_lat: null,
  centroid_lng: null,
  door_count: 3,
  attempted: 0,
  conversations: 0,
  canvassers: [],
  has_link: false,
  last_activity_at: null,
} satisfies TurfListItem;

describe('CanvassingPage', () => {
  let fixture: ComponentFixture<CanvassingPage>;
  let component: CanvassingPage;
  let svc: {
    getCoverage: ReturnType<typeof vi.fn>;
    getFieldReport: ReturnType<typeof vi.fn>;
    getFieldSummary: ReturnType<typeof vi.fn>;
    getInFieldToday: ReturnType<typeof vi.fn>;
    getTurfs: ReturnType<typeof vi.fn>;
  };
  let alerts: {
    showError: ReturnType<typeof vi.fn>;
    showSuccess: ReturnType<typeof vi.fn>;
    showWarn: ReturnType<typeof vi.fn>;
  };

  /** Build the page with one turf and read what its table shows. */
  async function tableText(over: Partial<TurfListItem>): Promise<string> {
    svc.getTurfs.mockResolvedValue([{ ...TURF, ...over }]);
    fixture = TestBed.createComponent(CanvassingPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    component['selectTab']('turfs');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  /** Build the page and open the field report, which is where coverage lives. */
  async function openReport(): Promise<void> {
    fixture = TestBed.createComponent(CanvassingPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    component['selectTab']('report');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    svc = {
      getCoverage: vi.fn().mockResolvedValue(fullCoverage()),
      getFieldReport: vi.fn().mockResolvedValue(report()),
      getFieldSummary: vi.fn().mockResolvedValue(SUMMARY),
      getInFieldToday: vi.fn().mockResolvedValue(TODAY),
      getTurfs: vi.fn().mockResolvedValue([]),
    };
    alerts = { showError: vi.fn(), showSuccess: vi.fn(), showWarn: vi.fn() };

    TestBed.configureTestingModule({
      imports: [CanvassingPage],
      providers: [
        provideRouter([]),
        { provide: CanvassingService, useValue: svc },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), prompt: vi.fn() } },
        { provide: OrgModeService, useValue: { term: () => 'Door knocking', isEnabled: () => false } },
        { provide: DeliveriesRequestsService, useValue: { getReadyCount: vi.fn().mockResolvedValue(0) } },
      ],
    });
  });

  it.each([
    ['opens Assign turfs after cutting turfs', 'turfs', 2, 1],
    ['stays on the requests after cutting a delivery outing from them', 'requests', 1, 0],
    ['stays when no turf was cut', 'turfs', 0, 0],
  ])('%s', async (_what, tab, created, visits) => {
    const fixture = TestBed.createComponent(CanvassingPage);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const page = fixture.componentInstance as any;
    page.tab = () => tab;
    navigate.mockClear();
    page.onCutDone({ created, already_in_turf: 0 });
    await fixture.whenStable();
    expect(navigate.mock.calls.filter(([to]) => to[0] === '/canvassing/assign')).toHaveLength(visits);
  });

  describe('before the turfs have been read', () => {
    const pageText = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

    it('does not say that there are no turfs', async () => {
      const turfs = deferred<TurfListItem[]>();
      svc.getTurfs.mockReturnValue(turfs.promise);
      fixture = TestBed.createComponent(CanvassingPage);
      fixture.detectChanges();
      await Promise.resolve();
      fixture.detectChanges();
      expect(pageText()).not.toContain('No turfs yet');

      turfs.resolve([]);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(pageText()).toContain('No turfs yet');
      });
    });

    it('says that they could not be read, and reads them again on request', async () => {
      svc.getTurfs.mockRejectedValueOnce(new Error('offline'));
      fixture = TestBed.createComponent(CanvassingPage);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(pageText()).toContain('We couldn’t load the turfs');
      });
      expect(pageText()).not.toContain('No turfs yet');

      const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
      buttons.find((button) => button.textContent?.trim() === 'Try again')?.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(pageText()).toContain('No turfs yet');
      });
    });
  });

  it('exports the field report as a file Excel reads as UTF-8', async () => {
    await openReport();
    const exportFieldReport = vi.fn().mockResolvedValue({ filename: 'field.csv', content: 'Team\nNord' });
    Object.assign(svc, { exportFieldReport });
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:test');
    URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    await component['exportReport']();

    // Three bytes more than the text: the UTF-8 mark.
    expect(createObjectURL.mock.calls[0]?.[0]?.size).toBe('Team\nNord'.length + 3);
    expect(alerts.showSuccess).toHaveBeenCalled();
  });

  // C1:FIELD-9: sign and flyer deliveries were counted as doors where nobody answered.
  describe('deliveries on the field report', () => {
    const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

    it('names them beside the answers and in the bars of the day', async () => {
      svc.getFieldReport.mockResolvedValue(
        report({
          doors: 9,
          results: 20,
          deliveries: 8,
          perDay: [{ day: '2026-08-01', doors: 9, conversations: 5, no_answer: 7, deliveries: 8 }],
        }),
      );
      await openReport();
      fixture.detectChanges();
      expect(text()).toContain('Nobody home 7');
      expect(text()).toContain('Deliveries 8');
      expect(component['maxPerDay']()).toBe(20);
      const segment = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-mix="no_answer"]');
      expect(segment?.style.width).toBe('58%');
    });

    it('explains that a door counts once and that the contact rate is about results', async () => {
      await openReport();
      fixture.detectChanges();
      expect(text()).toContain('A door counts once, however many results were recorded there.');
      expect(text()).toContain('Contact rate is the share of results that are conversations');
    });

    it('says nothing about deliveries when there were none', async () => {
      await openReport();
      fixture.detectChanges();
      expect(text()).toContain('Nobody home 7');
      expect(text()).not.toContain('Deliveries');
    });
  });

  // G4-2: the bars showed the number of knocks, and the advice was the same for every report.
  describe('when doors answer', () => {
    type Hour = FieldReport['byHour'][number];
    const EVENING_ADVICE = 'Evenings answer best';

    async function card(byHour: Hour[]): Promise<HTMLElement> {
      svc.getFieldReport.mockResolvedValue(report({ byHour }));
      await openReport();
      const heading = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('h3')).find(
        (h) => h.textContent?.trim() === 'When doors answer',
      );
      if (!heading?.parentElement) throw new Error('expected the card');
      return heading.parentElement;
    }
    const bars = (root: HTMLElement) =>
      Array.from(root.querySelectorAll<HTMLElement>('[data-hour]')).map((column) => ({
        hour: Number(column.dataset['hour']),
        title: column.title,
        height: column.querySelector<HTMLElement>('.bg-info')?.style.height,
        // A percentage height is nothing without a height on the parent.
        room: column.classList.contains('h-20'),
      }));

    it('draws the share of the knocks that were answered, not how many there were', async () => {
      const root = await card([
        { hour: 14, conversations: 2, attempts: 40 },
        { hour: 19, conversations: 15, attempts: 20 },
      ]);
      expect(bars(root)).toEqual([
        { hour: 14, title: '2pm: 2 of 40 knocks led to a conversation (5%)', height: '7%', room: true },
        { hour: 19, title: '7pm: 15 of 20 knocks led to a conversation (75%)', height: '100%', room: true },
      ]);
    });

    it('advises evening shifts only when enough knocks show that evenings answer best', async () => {
      const afternoon = { hour: 14, conversations: 2, attempts: 40 };
      expect((await card([afternoon, { hour: 19, conversations: 15, attempts: 20 }])).textContent).toContain(
        EVENING_ADVICE,
      );
      for (const byHour of [
        [afternoon, { hour: 19, conversations: 1, attempts: 40 }],
        [afternoon, { hour: 19, conversations: 2, attempts: 2 }],
        [{ hour: 19, conversations: 15, attempts: 20 }],
        [{ hour: 10, conversations: 12, attempts: 40 }, afternoon, { hour: 19, conversations: 11, attempts: 40 }],
      ]) {
        expect((await card(byHour)).textContent).not.toContain(EVENING_ADVICE);
      }
    });
  });

  describe('the GOTV card on the field report', () => {
    it('appears, in GOTV words, only when the range holds GOTV knocks', async () => {
      svc.getFieldReport.mockResolvedValue(
        report({
          byMode: [
            { mode: 'canvass', doors: 10, conversations: 4, supporter: 2, already_voted: 0, reminded: 0 },
            { mode: 'gotv', doors: 2, conversations: 1, supporter: 0, already_voted: 1, reminded: 1 },
          ],
        }),
      );
      await openReport();
      const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
      expect(text).toContain('reminded to vote');
      expect(text).toContain('already voted');
    });

    it('stays away from an all-persuasion range', async () => {
      await openReport();
      const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
      expect(text).not.toContain('reminded to vote');
    });
  });

  describe('an answer that arrives after the reader has moved on', () => {
    it('drops a whole field-report read that a range change has already replaced', async () => {
      await openReport();
      // The next read hangs, then a second read answers first. The slow one belongs to the range
      // the reader has left, so neither half of it — the report or the coverage — may land.
      const stale = deferred<FieldReport>();
      svc.getFieldReport.mockReturnValueOnce(stale.promise);

      component['setRange']('today');
      component['setRange']('month');
      await fixture.whenStable();
      expect(component['report']()?.doors).toBe(12);

      stale.resolve(report({ doors: 999 }));
      await fixture.whenStable();
      expect(component['report']()?.doors).toBe(12);
    });

    it('says nothing about a failed read that a range change has already replaced', async () => {
      await openReport();
      const stale = deferred<FieldReport>();
      svc.getFieldReport.mockReturnValueOnce(stale.promise);

      component['setRange']('today');
      component['setRange']('month');
      await fixture.whenStable();

      stale.reject(new Error('gone'));
      await fixture.whenStable();
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('drops a pan that is still waiting when the page is left, and stays silent about it', async () => {
      vi.useFakeTimers();
      try {
        fixture = TestBed.createComponent(CanvassingPage);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);
        component['selectTab']('report');
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);
        svc.getCoverage.mockClear();
        svc.getCoverage.mockRejectedValue(new Error('coverage is unavailable'));

        component['onCoverageViewport'](VIEWPORT);
        fixture.destroy();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);

        // The timer was cancelled, so the request for a page nobody is on was never made — and
        // no toast for it can appear over whatever page the reader opened next.
        expect(svc.getCoverage).not.toHaveBeenCalled();
        expect(alerts.showError).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('stays silent when a pan already in flight fails after the page is left', async () => {
      vi.useFakeTimers();
      try {
        fixture = TestBed.createComponent(CanvassingPage);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);
        component['selectTab']('report');
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);

        const pan = deferred<Coverage>();
        svc.getCoverage.mockReturnValueOnce(pan.promise);
        component['onCoverageViewport'](VIEWPORT);
        vi.advanceTimersByTime(400);
        fixture.destroy();
        pan.reject(new Error('coverage'));
        await vi.advanceTimersByTimeAsync(SETTLED_MS);

        expect(alerts.showError).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('what a pan asks for and what it keeps', () => {
    it('keeps the turf outlines and the area roll-up that a pan does not re-send', async () => {
      vi.useFakeTimers();
      try {
        fixture = TestBed.createComponent(CanvassingPage);
        component = fixture.componentInstance;
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);
        component['selectTab']('report');
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(SETTLED_MS);

        svc.getCoverage.mockResolvedValue(doorsOnly([{ lat: 45.41, lng: -75.69, status: 'attempted' }]));
        component['onCoverageViewport'](VIEWPORT);
        await vi.advanceTimersByTimeAsync(SETTLED_MS);

        const held = component['coverage']();
        expect(held?.doors).toEqual([{ lat: 45.41, lng: -75.69, status: 'attempted' }]);
        expect(held?.doors_in_view).toBe(1);
        // None of these came back with the pan, and none of them can have changed because the map
        // moved, so the page still holds the ones the first read gave it.
        expect(held?.turfs).toHaveLength(1);
        expect(held?.byBoundary).toHaveLength(1);
        expect(held?.doors_total).toBe(2);
        expect(held?.boundary_label).toBe('Ward');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('the caption under the coverage map', () => {
    function caption(): string {
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    }

    it('counts the doors it is drawing', async () => {
      await openReport();
      expect(caption()).toContain('2 of your 2 doors are in this view, each shown on its own');
    });

    it('says the view is empty rather than calling nothing "too many to draw"', async () => {
      svc.getCoverage.mockResolvedValue(fullCoverage({ doors: [], doors_in_view: 0, doors_total: 2 }));
      await openReport();
      expect(caption()).toContain('None of your 2 doors are in this view');
      expect(caption()).not.toContain('too many to draw');
    });

    it('explains the shaded outlines when there are more doors than can be drawn', async () => {
      svc.getCoverage.mockResolvedValue(fullCoverage({ doors: [], doors_in_view: 9000, doors_total: 9000 }));
      await openReport();
      expect(caption()).toContain('9,000 doors are in this view, too many to draw one by one');
    });
  });

  // field-8: refreshing a retired outing took approved requests out of the pool.
  it('offers to refresh the doors of a turf in use, and not of a retired one', async () => {
    expect(await tableText({ status: 'assigned' })).toContain('Refresh doors from the request pool');
    const retired = await tableText({ status: 'retired' });
    expect(retired).toContain('Print walk map');
    expect(retired).not.toContain('Refresh doors');
  });

  it('offers no canvassers, no join QR and no second retirement for a retired turf', async () => {
    const actions = ['Add canvassers', 'Show join QR', 'Retire turf'];
    const open = await tableText({ status: 'draft' });
    for (const label of actions) expect(open).toContain(label);
    const retired = await tableText({ status: 'retired' });
    for (const label of actions) expect(retired).not.toContain(label);
    expect(retired).toContain('Rename turf');
  });

  it('asks before retiring a turf as a step that cannot be undone', async () => {
    await tableText({ status: 'assigned' });
    const confirm = vi.mocked(TestBed.inject(ConfirmDialogService).confirm);
    confirm.mockResolvedValue(false);
    await component['retire']({ ...TURF, status: 'assigned' });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'danger', message: expect.stringContaining('This cannot be undone.') }),
    );
  });

  it.each([
    ['owner', true],
    ['admin', true],
    ['user', false],
  ])('shows Survey settings to a person with the role %s: %s', async (role, shown) => {
    vi.spyOn(TestBed.inject(AuthService), 'getUserSignal').mockReturnValue(signal({ role }) as never);
    expect((await tableText({})).includes('Survey settings')).toBe(shown);
  });

  describe('reading the table again on its own', () => {
    const POLL_MS = 30_000;
    let hidden: boolean;

    beforeEach(() => {
      vi.useFakeTimers();
      hidden = false;
      vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    async function openTable(): Promise<void> {
      svc.getTurfs.mockResolvedValue([TURF]);
      fixture = TestBed.createComponent(CanvassingPage);
      component = fixture.componentInstance;
      fixture.detectChanges();
      component['selectTab']('turfs');
      await vi.advanceTimersByTimeAsync(SETTLED_MS);
      fixture.detectChanges();
    }
    async function afterOnePoll(): Promise<string> {
      await vi.advanceTimersByTimeAsync(POLL_MS);
      fixture.detectChanges();
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    }

    it('shows new knocks after 30 seconds without a loading state', async () => {
      await openTable();
      svc.getTurfs.mockResolvedValue([{ ...TURF, attempted: 2 }]);
      svc.getFieldSummary.mockResolvedValue({ ...SUMMARY, waitingCount: 7 });
      const shown = await afterOnePoll();
      expect(shown).toContain('2 of 3');
      expect(shown).toContain('7 waiting for a canvasser');
      expect(component['loading']()).toBe(false);
    });

    it('reads nothing while the browser tab is hidden, and reads at once when it is back', async () => {
      await openTable();
      hidden = true;
      svc.getTurfs.mockClear();
      await vi.advanceTimersByTimeAsync(3 * POLL_MS);
      expect(svc.getTurfs).not.toHaveBeenCalled();
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      expect(svc.getTurfs).toHaveBeenCalledTimes(1);
    });

    it('stops when the page is left', async () => {
      await openTable();
      fixture.destroy();
      svc.getTurfs.mockClear();
      await vi.advanceTimersByTimeAsync(3 * POLL_MS);
      expect(svc.getTurfs).not.toHaveBeenCalled();
    });

    it('keeps the table and says it is not up to date when a refresh fails, without a message each time', async () => {
      await openTable();
      svc.getTurfs.mockRejectedValue(new Error('offline'));
      const shown = await afterOnePoll();
      expect(shown).toContain('Outing 1');
      expect(shown).toContain('We couldn’t refresh');
      expect(alerts.showError).not.toHaveBeenCalled();
      svc.getTurfs.mockResolvedValue([TURF]);
      expect(await afterOnePoll()).not.toContain('We couldn’t refresh');
    });

    it('does not put back what a refresh read before the turf was renamed', async () => {
      await openTable();
      const old = deferred<TurfListItem[]>();
      svc.getTurfs.mockReturnValueOnce(old.promise);
      await vi.advanceTimersByTimeAsync(POLL_MS);
      svc.getTurfs.mockResolvedValue([{ ...TURF, name: 'New name' }]);
      await component['loadTurfs']();
      old.resolve([TURF]);
      await vi.advanceTimersByTimeAsync(0);
      expect(component['turfs']().map((t) => t.name)).toEqual(['New name']);
    });
  });

  describe('another period on the field report', () => {
    const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

    it('takes the old figures off the screen while the new period loads', async () => {
      await openReport();
      expect(text()).toContain('Contact rate');
      const next = deferred<FieldReport>();
      svc.getFieldReport.mockReturnValueOnce(next.promise);
      component['setRange']('today');
      fixture.detectChanges();
      expect(text()).not.toContain('Contact rate');
      next.resolve(report({ doors: 77 }));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(text()).toContain('77');
    });

    it('says the new period could not be loaded, and loads it on Try again', async () => {
      await openReport();
      svc.getFieldReport.mockRejectedValueOnce(new Error('offline'));
      component['setRange']('today');
      await fixture.whenStable();
      fixture.detectChanges();
      expect(text()).toContain('We couldn’t load the field report.');
      expect(text()).not.toContain('Contact rate');
      expect(alerts.showError).not.toHaveBeenCalled();

      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === 'Try again')
        ?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(text()).toContain('Contact rate');
      expect(svc.getFieldReport).toHaveBeenLastCalledWith(expect.objectContaining({ range: 'today' }));
    });
  });

  it('labels each day with the date the server sent', async () => {
    await openReport();
    const texts = [...(fixture.nativeElement as HTMLElement).querySelectorAll('span, div')];
    expect(texts.map((el) => el.textContent?.trim())).toContain('Aug 1');
  });

  it('shows when a turf was last knocked on the clock of the workspace', () => {
    // 1:30 AM UTC on 11 June is 9:30 PM the evening before in Toronto, the zone used when none is set.
    const dates = TestBed.inject(DateFormatService);
    expect(dates.formatDateTime('2025-06-11T01:30:00Z', 'short')).toBe('Jun 10, 9:30 PM');
  });

  describe('changing a turf from its menu', () => {
    const TURF = {
      id: 't-7',
      name: 'North',
      status: 'assigned',
      mode: 'canvass',
      list_name: 'Ward 12',
    } as TurfListItem;
    const actions = { refreshFromList: vi.fn(), retire: vi.fn(), updateTurf: vi.fn() };

    beforeEach(() => {
      actions.refreshFromList.mockReset().mockResolvedValue({ added: 0, removed: 0 });
      actions.retire.mockReset().mockResolvedValue({});
      actions.updateTurf.mockReset().mockResolvedValue({});
      Object.assign(svc, actions);
      component = TestBed.createComponent(CanvassingPage).componentInstance;
    });

    it('changes nothing when the user cancels', async () => {
      const dialog = TestBed.inject(ConfirmDialogService);
      vi.mocked(dialog.confirm).mockResolvedValue(false);
      vi.mocked(dialog.prompt).mockResolvedValue(null);
      await component['retire'](TURF);
      await component['refresh'](TURF);
      await component['rename'](TURF);
      expect(dialog.confirm).toHaveBeenCalledTimes(2);
      for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });

    it('changes this turf once the user has confirmed, and reads the turfs again', async () => {
      const dialog = TestBed.inject(ConfirmDialogService);
      vi.mocked(dialog.confirm).mockResolvedValue(true);
      vi.mocked(dialog.prompt).mockResolvedValue('  North end ');
      await component['retire'](TURF);
      await component['refresh'](TURF);
      await component['rename'](TURF);
      expect(actions.retire.mock.calls).toEqual([['t-7']]);
      expect(actions.refreshFromList.mock.calls).toEqual([['t-7']]);
      expect(actions.updateTurf.mock.calls).toEqual([['t-7', { name: 'North end' }]]);
      expect(svc.getTurfs).toHaveBeenCalledTimes(3);
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('refuses a name that is too long, and an empty one', async () => {
      const { prompt } = vi.mocked(TestBed.inject(ConfirmDialogService));
      prompt.mockResolvedValue('n'.repeat(TURF_NAME_MAX_LENGTH + 1));
      await component['rename'](TURF);
      expect(alerts.showError).toHaveBeenCalledTimes(1);
      prompt.mockResolvedValue('   ');
      await component['rename'](TURF);
      expect(actions.updateTurf).not.toHaveBeenCalled();
      prompt.mockResolvedValue('n'.repeat(TURF_NAME_MAX_LENGTH));
      await component['rename'](TURF);
      expect(actions.updateTurf).toHaveBeenCalledTimes(1);
    });

    it('says why the server refused, and never that it was done', async () => {
      const dialog = TestBed.inject(ConfirmDialogService);
      vi.mocked(dialog.confirm).mockResolvedValue(true);
      vi.mocked(dialog.prompt).mockResolvedValue('North end');
      for (const action of Object.values(actions)) action.mockRejectedValue(new Error('The campaign is archived.'));
      await component['retire'](TURF);
      await component['refresh'](TURF);
      await component['rename'](TURF);
      expect(alerts.showError.mock.calls).toEqual(Array(3).fill(['The campaign is archived.']));
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });
  });

  // Where volunteers are now is for admins and owners only.
  it.each([
    ['editor', 'turfs'],
    ['admin', 'live'],
    ['owner', 'live'],
  ])('an address that names the Live tab opens, for an %s, the %s tab', (role, tab) => {
    vi.spyOn(TestBed.inject(AuthService), 'getUserSignal').mockReturnValue(signal({ role }) as never);
    component = TestBed.createComponent(CanvassingPage).componentInstance;
    component['tabInAddress'].open('live');
    expect(component['tab']()).toBe(tab);
    expect(component['pageTabs']().some(({ id }) => id === 'live')).toBe(tab === 'live');
  });
});
