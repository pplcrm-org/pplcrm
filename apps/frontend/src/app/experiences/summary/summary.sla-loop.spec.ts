import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Summary } from './summary';
import { DashboardService } from './services/dashboard.service';
import { AuthService } from '../../auth/auth-service';
import { GoLiveService } from '../go-live/go-live.service';

/** `loadStats` keeps its refresh control spinning for at least this long (see summary.ts). */
const MIN_SPIN_MS = 1000;
const PAGE_SIZE = 10;

function emptyWindow() {
  return {
    closedCount: 0,
    responseCount: 0,
    avgFirstResponseHours: null,
    timeToCloseCount: 0,
    avgTimeToCloseHours: null,
    perUser: [],
  };
}

function statsFixture() {
  return {
    unassignedCount: 0,
    totalOpenCount: 0,
    statisticsOpenCount: 0,
    field: { doorsKnocked7d: 0, conversations7d: 0, turfsKnockingNow: 0 },
    userLive: [],
    contactsGrowth: [],
    oldestUnassignedAgeHours: null,
    firstResponseDueHours: null,
    draftNewsletter: null,
    upcomingEvents: [],
    unassignedSlaBreaches: 0,
    unassignedEmailSlaBreaches: 0,
    unassignedTaskSlaBreaches: 1,
    snapshot: {
      computedAt: new Date().toISOString(),
      refreshPending: false,
      windows: { d7: emptyWindow(), d30: emptyWindow(), d60: emptyWindow(), d90: emptyWindow() },
    },
    taskSlaHours: 24,
    emailSlaHours: 24,
    emailSlaWarningThreshold: 1,
    emailSlaCriticalThreshold: 4,
    taskSlaWarningThreshold: 1,
    taskSlaCriticalThreshold: 4,
  };
}

function emptyPage() {
  return { items: [], totalCount: 0, hasMore: false };
}

// Regression tests for ADM-2 (REVIEW8.md / REVIEW10.md): the effect that loads a drill-down list
// re-ran whenever its own request finished, so an empty result or a failed request was requested
// again without end. Every test opens the drill-down the way a user does — by clicking.
describe('Summary SLA drill-down request count', () => {
  let fixture: ComponentFixture<Summary>;
  let component: Summary;
  let dashboardSvc: any;
  let alertSvc: any;

  beforeEach(async () => {
    vi.useFakeTimers();
    dashboardSvc = {
      getStats: vi.fn().mockResolvedValue(statsFixture()),
      refreshStats: vi.fn().mockResolvedValue({ status: 'queued' }),
      getBreachedEmails: vi.fn().mockResolvedValue(emptyPage()),
      getBreachedTasks: vi.fn().mockResolvedValue(emptyPage()),
    };
    alertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [Summary],
      providers: [
        provideRouter([]),
        { provide: DashboardService, useValue: dashboardSvc },
        { provide: AlertService, useValue: alertSvc },
        { provide: AuthService, useValue: { getUserSignal: () => () => null } },
        // The setup-checklist card inside the dashboard loads through this service. Left real, it
        // sends requests that fail in the test environment and reports them through the same
        // AlertService, which would be counted as drill-down errors below.
        {
          provide: GoLiveService,
          useValue: {
            outstanding: signal([]),
            state: signal({ deferred: [] }),
            load: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges(); // ngOnInit -> loadStats()
    // Let the first stats response be applied and the minimum spin end before a test opens the
    // drill-down: stats arriving afterwards reload an open list on purpose, which would add a
    // request these tests are not about.
    await vi.advanceTimersByTimeAsync(MIN_SPIN_MS);
    fixture.detectChanges();
    expect(dashboardSvc.getStats).toHaveBeenCalledTimes(1);
    expect(component['isRefreshing']()).toBe(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs change detection (which runs pending effects) and lets settled promises continue, several rounds. */
  async function settle(rounds = 5): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      fixture.detectChanges();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
    fixture.detectChanges();
  }

  function pageText(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  /** Clicks the button whose label starts with `label`, then settles. */
  async function click(label: string): Promise<void> {
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    const button = buttons.find((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim().startsWith(label));
    if (!button) throw new Error(`No button labelled "${label}"`);
    button.click();
    await settle();
  }

  /** The card of the tasks past their target; it opens the drill-down on the tasks tab. */
  const TASKS_CONTROL = 'Task';
  /** The emails tab inside the open drill-down. */
  const EMAILS_TAB = 'Conversations';

  describe('tasks tab', () => {
    it('control: a drill-down that returns rows requests the first page once', async () => {
      dashboardSvc.getBreachedTasks.mockResolvedValue({
        items: [{ id: 't1', name: 'Call back', due_at: null }],
        totalCount: 1,
        hasMore: false,
      });

      await click(TASKS_CONTROL);

      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledWith(1, PAGE_SIZE);
      expect(pageText()).toContain('Call back');
    });

    it('requests the first page only once when the result is empty, and shows the empty state', async () => {
      await click(TASKS_CONTROL);
      await settle();

      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);
      expect(pageText()).toContain('No tasks are past their resolution target.');
      expect(alertSvc.showError).not.toHaveBeenCalled();
    });

    it('requests the first page only once when the request fails, and shows the error once', async () => {
      dashboardSvc.getBreachedTasks.mockRejectedValue(new Error('network down'));

      await click(TASKS_CONTROL);
      await settle();

      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);
      expect(alertSvc.showError).toHaveBeenCalledTimes(1);
      expect(alertSvc.showError).toHaveBeenCalledWith('We couldn’t load the tasks past their target.');
      expect(pageText()).toContain('We couldn’t load the tasks past their target.');
      expect(pageText()).not.toContain('No tasks are past their resolution target.');
    });

    it('says it is checking, not that nothing is overdue, while the first page is loading', async () => {
      dashboardSvc.getBreachedTasks.mockReturnValue(new Promise(() => undefined));

      await click(TASKS_CONTROL);

      expect(pageText()).toContain('Checking resolution times…');
      expect(pageText()).not.toContain('No tasks are past their resolution target.');
    });

    it('"Try again" requests a failed first page again', async () => {
      dashboardSvc.getBreachedTasks.mockRejectedValueOnce(new Error('network down'));

      await click(TASKS_CONTROL);
      await click('Try again');

      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(2);
      expect(pageText()).toContain('No tasks are past their resolution target.');
      expect(pageText()).not.toContain('We couldn’t load the tasks past their target.');
    });

    it('requests the first page again when the tab is re-opened after a failed request', async () => {
      dashboardSvc.getBreachedTasks.mockRejectedValueOnce(new Error('network down')).mockResolvedValue({
        items: [{ id: 't1', name: 'Call back', due_at: null }],
        totalCount: 1,
        hasMore: false,
      });

      await click(TASKS_CONTROL); // opens; the request fails
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);

      await click(TASKS_CONTROL); // closes
      expect(pageText()).not.toContain('Past their target');
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);

      await click(TASKS_CONTROL); // re-opens: the explicit retry
      await settle();

      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(2);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenLastCalledWith(1, PAGE_SIZE);
      expect(alertSvc.showError).toHaveBeenCalledTimes(1);
      expect(pageText()).toContain('Call back');
    });

    it('"Load more" requests the next page and appends its rows', async () => {
      dashboardSvc.getBreachedTasks
        .mockResolvedValueOnce({ items: [{ id: 't1', name: 'Call back', due_at: null }], totalCount: 2, hasMore: true })
        .mockResolvedValueOnce({
          items: [{ id: 't2', name: 'Send form', due_at: null }],
          totalCount: 2,
          hasMore: false,
        });

      await click(TASKS_CONTROL);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);

      await click('Load more');
      await settle();

      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(2);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenNthCalledWith(1, 1, PAGE_SIZE);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenNthCalledWith(2, 2, PAGE_SIZE);
      expect(pageText()).toContain('Call back');
      expect(pageText()).toContain('Send form');
      expect(pageText()).not.toContain('Load more'); // the second page said there are no more rows
    });

    it('reloading the stats while the drill-down is open requests the open list again, once', async () => {
      dashboardSvc.getBreachedTasks.mockResolvedValue({
        items: [{ id: 't1', name: 'Call back', due_at: null }],
        totalCount: 1,
        hasMore: false,
      });
      await click(TASKS_CONTROL);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);

      await click('Reload stats');
      await vi.advanceTimersByTimeAsync(MIN_SPIN_MS);
      await settle();

      expect(dashboardSvc.getStats).toHaveBeenCalledTimes(2);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(2);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenLastCalledWith(1, PAGE_SIZE);
      expect(dashboardSvc.getBreachedEmails).not.toHaveBeenCalled(); // the hidden tab waits until it is opened
      expect(pageText()).toContain('Call back');
    });
  });

  describe('emails tab', () => {
    it('requests the first page only once when the result is empty, and shows the empty state', async () => {
      await click(TASKS_CONTROL);
      await click(EMAILS_TAB);
      await settle();

      expect(dashboardSvc.getBreachedEmails).toHaveBeenCalledTimes(1);
      expect(dashboardSvc.getBreachedEmails).toHaveBeenCalledWith(1, PAGE_SIZE);
      expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);
      expect(pageText()).toContain('No conversations are past their response target.');
      expect(alertSvc.showError).not.toHaveBeenCalled();
    });

    it('requests the first page only once when the request fails, and shows the error once', async () => {
      dashboardSvc.getBreachedTasks.mockResolvedValue({
        items: [{ id: 't1', name: 'Call back', due_at: null }],
        totalCount: 1,
        hasMore: false,
      });
      dashboardSvc.getBreachedEmails.mockRejectedValue(new Error('network down'));

      await click(TASKS_CONTROL);
      await click(EMAILS_TAB);
      await settle();

      expect(dashboardSvc.getBreachedEmails).toHaveBeenCalledTimes(1);
      expect(alertSvc.showError).toHaveBeenCalledTimes(1);
      expect(alertSvc.showError).toHaveBeenCalledWith('We couldn’t load overdue conversations.');
      expect(pageText()).not.toContain('No conversations are past their response target.');
    });

    it('"Load more" requests the next page and appends its rows', async () => {
      dashboardSvc.getBreachedEmails
        .mockResolvedValueOnce({
          items: [{ id: 'e1', from_email: 'ana@example.org', subject: 'Pothole on Main' }],
          totalCount: 2,
          hasMore: true,
        })
        .mockResolvedValueOnce({
          items: [{ id: 'e2', from_email: 'bo@example.org', subject: 'Sign request' }],
          totalCount: 2,
          hasMore: false,
        });

      await click(TASKS_CONTROL);
      await click(EMAILS_TAB);
      expect(dashboardSvc.getBreachedEmails).toHaveBeenCalledTimes(1);

      await click('Load more');
      await settle();

      expect(dashboardSvc.getBreachedEmails).toHaveBeenCalledTimes(2);
      expect(dashboardSvc.getBreachedEmails).toHaveBeenNthCalledWith(2, 2, PAGE_SIZE);
      expect(pageText()).toContain('Pothole on Main');
      expect(pageText()).toContain('Sign request');
    });
  });

  // F1:ADM-18
  describe('fresh numbers while a list or a refresh is pending', () => {
    type Rows = { items: { id: string }[]; totalCount: number; hasMore: boolean };

    it.each([
      { list: 'emails', open: EMAILS_TAB, request: 'getBreachedEmails' },
      { list: 'tasks', open: null, request: 'getBreachedTasks' },
    ])('keeps the first page of overdue $list when "Load more" answers late', async ({ open, request }) => {
      const pageOf = (n: number): Rows => ({ items: [{ id: `p${n}` }], totalCount: 30, hasMore: true });
      dashboardSvc[request].mockImplementation((n: number) => Promise.resolve(pageOf(n)));
      await click(TASKS_CONTROL);
      if (open) await click(open);
      const rows = (): unknown[] =>
        request === 'getBreachedEmails' ? component['breachedEmails']() : component['breachedTasks']();
      expect(rows()).toEqual([{ id: 'p1' }]);

      let answer: (rows: Rows) => void = () => undefined;
      dashboardSvc[request].mockImplementationOnce(() => new Promise<Rows>((resolve) => (answer = resolve)));
      await click('Load more');
      const reload = component['loadStats']();
      await settle();
      answer(pageOf(2));
      await settle();
      await vi.advanceTimersByTimeAsync(MIN_SPIN_MS);
      await reload;
      expect(rows()).toEqual([{ id: 'p1' }]);

      // The next page is the second one again.
      await click('Load more');
      expect(rows()).toEqual([{ id: 'p1' }, { id: 'p2' }]);
    });

    const FIRST = '2026-12-22T10:00:00.000Z';
    const SECOND = '2026-12-22T10:05:00.000Z';

    function statsAt(computedAt: string, refreshPending: boolean) {
      const stats = statsFixture();
      return { ...stats, snapshot: { ...stats.snapshot, computedAt, refreshPending } };
    }

    it('keeps asking when new statistics arrive with another refresh still queued', async () => {
      dashboardSvc.getStats.mockResolvedValue(statsAt(FIRST, true));
      dashboardSvc.getSnapshotStatus = vi.fn().mockResolvedValue({ computedAt: FIRST, refreshPending: true });
      await component['refreshStats']();
      await settle();
      await vi.advanceTimersByTimeAsync(20_000);
      await settle();
      expect(component['snapshotRefreshPending']()).toBe(true);
      expect(component['snapshotComputedAt']()).toBe(FIRST);

      dashboardSvc.getStats.mockResolvedValue(statsAt(SECOND, false));
      dashboardSvc.getSnapshotStatus.mockResolvedValue({ computedAt: SECOND, refreshPending: false });
      await vi.advanceTimersByTimeAsync(8_000);
      await settle();
      expect(component['snapshotComputedAt']()).toBe(SECOND);
      expect(component['snapshotRefreshPending']()).toBe(false);

      const asked = dashboardSvc.getSnapshotStatus.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dashboardSvc.getSnapshotStatus).toHaveBeenCalledTimes(asked);
    });

    it('stops marking the statistics as refreshing when the queued refresh never ends', async () => {
      dashboardSvc.getStats.mockResolvedValue(statsAt(FIRST, true));
      dashboardSvc.getSnapshotStatus = vi.fn().mockResolvedValue({ computedAt: FIRST, refreshPending: true });
      await component['refreshStats']();
      await settle();
      await vi.advanceTimersByTimeAsync(180_000);
      await settle();
      expect(component['snapshotRefreshPending']()).toBe(false);
    });
  });
});
