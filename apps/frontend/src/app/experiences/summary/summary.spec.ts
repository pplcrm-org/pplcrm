import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Summary } from './summary';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { DashboardService } from './services/dashboard.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { AuthService } from '../../auth/auth-service';
import { vi, describe, beforeEach, it, expect, afterEach } from 'vitest';

/** One `snapshot.windows[key]` entry with every field defaulted to "no data yet". */
function emptyWindow(overrides: Record<string, unknown> = {}) {
  return {
    closedCount: 0,
    responseCount: 0,
    avgFirstResponseHours: null,
    timeToCloseCount: 0,
    avgTimeToCloseHours: null,
    perUser: [],
    ...overrides,
  };
}

/** A well-formed `dashboard.getStats` response (REVIEW6 T1-3 shape), overridable per test. */
function statsFixture(overrides: Record<string, unknown> = {}) {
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
    unassignedTaskSlaBreaches: 0,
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
    ...overrides,
  };
}

describe('summary', () => {
  let component: Summary;
  let fixture: ComponentFixture<Summary>;
  let mockDashboardSvc: any;
  let mockAlertSvc: any;

  beforeEach(async () => {
    mockDashboardSvc = {
      getStats: vi.fn().mockResolvedValue(statsFixture()),
      refreshStats: vi.fn().mockResolvedValue({ status: 'queued' }),
      getBreachedEmails: vi.fn().mockResolvedValue({ items: [], totalCount: 0, hasMore: false }),
      getBreachedTasks: vi.fn().mockResolvedValue({ items: [], totalCount: 0, hasMore: false }),
    };

    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [Summary],
      providers: [
        provideRouter([]),
        { provide: DashboardService, useValue: mockDashboardSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: AuthService, useValue: { getUserSignal: () => () => null } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should be defined', () => {
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges();
    expect(component).toBeTruthy();
  });

  // S7:UI-6: the time was the browser's (here Toronto), without its zone.
  it("shows when a volunteer event starts on the workspace's clock, with the zone named", async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.timezone': 'America/Los_Angeles' });
    const shift = { id: '4', name: 'Cleanup', start_time: '2027-08-01T04:00:00.000Z', capacity: 5 };
    mockDashboardSvc.getStats.mockResolvedValue(statsFixture({ upcomingEvents: [shift] }));
    fixture = TestBed.createComponent(Summary);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('Cleanup');
    });
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Sat, 9:00 PM PDT · 5 spots');
  });

  it('compares closed emails of all campaigns with open emails of all campaigns', async () => {
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        totalOpenCount: 1,
        statisticsOpenCount: 5,
        snapshot: {
          computedAt: new Date().toISOString(),
          refreshPending: false,
          windows: { d7: emptyWindow(), d30: emptyWindow({ closedCount: 15 }), d60: emptyWindow(), d90: emptyWindow() },
        },
      }),
    );
    component = TestBed.createComponent(Summary).componentInstance;
    TestBed.tick();

    await vi.waitFor(() => expect(component['totalOpenCount']()).toBe(1));
    expect(component['resolutionRate']()).toBe(75);
  });

  it('should manage isRefreshing state with minimum duration delay', async () => {
    vi.useFakeTimers();
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;

    expect(component['isRefreshing']()).toBe(false);

    // Trigger loadStats manually
    const loadPromise = component['loadStats']();

    // isRefreshing should immediately be true
    expect(component['isRefreshing']()).toBe(true);

    // Let the service call resolve, then advance timers
    await Promise.resolve(); // allow microtasks (like getStats resolving) to run

    // Advance by 500ms
    vi.advanceTimersByTime(500);
    expect(component['isRefreshing']()).toBe(true);

    // Advance by another 500ms
    vi.advanceTimersByTime(500);

    // Wait for the loadStats promise to completely finish
    await loadPromise;

    expect(component['isRefreshing']()).toBe(false);
  });

  it('should not trigger multiple loads if already refreshing', async () => {
    vi.useFakeTimers();
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;

    // First load
    const firstLoad = component['loadStats']();
    expect(mockDashboardSvc.getStats).toHaveBeenCalledTimes(1);

    // Second load call immediately while refreshing
    const secondLoad = component['loadStats']();
    expect(mockDashboardSvc.getStats).toHaveBeenCalledTimes(1); // Still 1

    // Finish the refreshing
    await Promise.resolve();
    vi.advanceTimersByTime(1000);
    await firstLoad;
    await secondLoad;

    expect(component['isRefreshing']()).toBe(false);

    // Call load again after finishing
    void component['loadStats']();
    expect(mockDashboardSvc.getStats).toHaveBeenCalledTimes(2);

    await Promise.resolve();
    vi.advanceTimersByTime(1000);
  });

  // frontend2-3
  it('shows this month’s donations in the workspace currency, also when that loads later', async () => {
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    Object.defineProperty(component, 'showDonationsTile', { value: () => true });
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({ donations: { thisMonthCents: 0, thisMonthCount: 0, thisMonthByCurrency: [] } }),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const tile = () => fixture.nativeElement.querySelector('a[href="/donations"].pc-panel')?.textContent ?? '';
    expect(tile()).toContain('CA$0');

    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.currency': 'GBP' });
    fixture.detectChanges();
    expect(tile()).toContain('£0');
    expect(tile()).not.toContain('$');
  });

  // money2-6
  it('shows this month’s donations per currency', async () => {
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    Object.defineProperty(component, 'showDonationsTile', { value: () => true });
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        donations: {
          thisMonthCents: 5700,
          thisMonthCount: 2,
          thisMonthByCurrency: [
            { currency: 'CAD', cents: 5000 },
            { currency: 'USD', cents: 700 },
          ],
        },
      }),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('CA$50.00 + $7.00');
  });

  // mail-jobs-9: a draft without an audience has no recipient count yet.
  it.each([
    [0, 'Draft newsletter "June update" Review and send'],
    [1, 'Draft newsletter "June update" · 1 person chosen Review and send'],
    [12, 'Draft newsletter "June update" · 12 people chosen Review and send'],
  ])('describes a draft newsletter with %i recipients', async (total_recipients, card) => {
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({ draftNewsletter: { id: '5', name: 'June update', total_recipients } }),
    );
    fixture = TestBed.createComponent(Summary);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain(card);
  });

  it('offers a Viewer the lists behind the cards, and no work a Viewer cannot do', async () => {
    TestBed.overrideProvider(CAN_WRITE, { useValue: signal(false) });
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({ draftNewsletter: { id: '5', name: 'June update', total_recipients: 12 } }),
    );
    fixture = TestBed.createComponent(Summary);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Open the newsletter');
    expect(text).not.toMatch(/Review and send|Triage the inbox|Start a newsletter|Plan an event/);
    // The server refuses a Viewer the recalculation of the statistics.
    expect(text).toMatch(/Statistics (as of|haven’t)/);
    expect(text).not.toMatch(/Refresh/);
  });

  it('opens the Unassigned folder, and calls a first response late instead of "due in 0m" (UX-52)', async () => {
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        unassignedCount: 3,
        totalOpenCount: 5,
        oldestUnassignedAgeHours: 216,
        firstResponseDueHours: 0,
        unassignedEmailSlaBreaches: 2,
      }),
    );
    fixture = TestBed.createComponent(Summary);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('first response overdue');
    });
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('a[href="/inbox?folder=unassigned"]')?.textContent).toContain('Waiting for an owner');
    expect(page.querySelector('a[href="/inbox?folder=open"]')?.textContent).toContain('Open emails');
    expect(page.textContent).not.toContain('SLA');

    const late = Array.from(page.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('2 conversations have'),
    );
    late?.click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(mockDashboardSvc.getBreachedEmails).toHaveBeenCalled());
  });

  it('switches the displayed window without refetching (all windows already in the payload)', async () => {
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        totalOpenCount: 10,
        statisticsOpenCount: 10,
        snapshot: {
          computedAt: new Date().toISOString(),
          refreshPending: false,
          windows: {
            d7: emptyWindow({ closedCount: 7, avgFirstResponseHours: 1 }),
            d30: emptyWindow({ closedCount: 30, avgFirstResponseHours: 5 }),
            d60: emptyWindow({ closedCount: 60, avgFirstResponseHours: 10 }),
            d90: emptyWindow({ closedCount: 90, avgFirstResponseHours: 20 }),
          },
        },
      }),
    );

    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges(); // ngOnInit -> loadStats()
    await fixture.whenStable();
    fixture.detectChanges();

    expect(mockDashboardSvc.getStats).toHaveBeenCalledTimes(1);
    let text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('5.0h'); // d30 avgFirstResponseHours, the default window
    expect(text).toContain('75%'); // 30 closed / (30 closed + 10 open)

    component['setWindow']('d7');
    fixture.detectChanges();

    text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('1.0h'); // d7 avgFirstResponseHours
    expect(text).toContain('41%'); // 7 closed / (7 closed + 10 open), rounded
    expect(mockDashboardSvc.getStats).toHaveBeenCalledTimes(1); // no refetch — the window switch is local
  });

  it('shows a calm "calculating" state when snapshot.windows is null, while the live half renders normally', async () => {
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        totalOpenCount: 42,
        snapshot: { computedAt: null, refreshPending: false, windows: null },
      }),
    );

    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Statistics are being calculated');
    expect(text).not.toContain('Avg first response');
    expect(text).toContain('42'); // the live "Open emails" tile still renders
  });

  it('renders the "as of" line in a warning tone once the snapshot is more than 24h old', async () => {
    const staleIso = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        snapshot: {
          computedAt: staleIso,
          refreshPending: false,
          windows: { d7: emptyWindow(), d30: emptyWindow(), d60: emptyWindow(), d90: emptyWindow() },
        },
      }),
    );

    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['isStale']()).toBe(true);

    // Several ancestor divs also contain this text; the innermost (last in document order) is the
    // one carrying the tone class.
    const el = fixture.nativeElement as HTMLElement;
    const matches = Array.from(el.querySelectorAll('div')).filter((d) => d.textContent?.includes('Statistics as of'));
    const asOfEl = matches[matches.length - 1];
    expect(asOfEl?.classList.contains('text-warning')).toBe(true);
  });

  it('clicking refresh calls the mutation and starts polling for the new snapshot', async () => {
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        snapshot: {
          computedAt: new Date().toISOString(),
          refreshPending: false,
          windows: { d7: emptyWindow(), d30: emptyWindow(), d60: emptyWindow(), d90: emptyWindow() },
        },
      }),
    );

    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['snapshotRefreshPending']()).toBe(false);

    await component['refreshStats']();
    fixture.detectChanges(); // flush the effect that starts polling

    expect(mockDashboardSvc.refreshStats).toHaveBeenCalledTimes(1);
    expect(component['snapshotRefreshPending']()).toBe(true);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 4000);
  });

  it('shows the server-authored message when the refresh mutation is rate-limited', async () => {
    mockDashboardSvc.getStats.mockResolvedValue(
      statsFixture({
        snapshot: {
          computedAt: new Date().toISOString(),
          refreshPending: false,
          windows: { d7: emptyWindow(), d30: emptyWindow(), d60: emptyWindow(), d90: emptyWindow() },
        },
      }),
    );
    mockDashboardSvc.refreshStats.mockRejectedValue(new Error('Too many requests. Retry in 42 seconds.'));

    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();

    await component['refreshStats']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Too many requests. Retry in 42 seconds.');
    expect(component['snapshotRefreshPending']()).toBe(false);
  });

  describe('when the numbers cannot be loaded', () => {
    const pageText = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

    async function settle(): Promise<void> {
      await fixture.whenStable();
      fixture.detectChanges();
    }

    function tryAgain(): void {
      const button = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Try again',
      );
      if (!button) throw new Error('No Try again button');
      button.click();
    }

    it('says so, shows no zero or "On track", and loads on Try again', async () => {
      mockDashboardSvc.getStats.mockRejectedValueOnce(new Error('offline'));
      fixture = TestBed.createComponent(Summary);
      component = fixture.componentInstance;
      fixture.detectChanges();
      await settle();

      expect(pageText()).toContain('We couldn’t load your dashboard numbers');
      for (const claim of [
        'On track',
        'Inbox clear',
        'Open emails',
        'Coming up',
        'being calculated',
        'conversations need',
      ]) {
        expect(pageText()).not.toContain(claim);
      }

      tryAgain();
      await settle();

      expect(mockDashboardSvc.getStats).toHaveBeenCalledTimes(2);
      expect(pageText()).not.toContain('We couldn’t load your dashboard numbers');
      expect(pageText()).toContain('On track');
    });

    it('shows no number while the first load is still running', () => {
      mockDashboardSvc.getStats.mockReturnValue(new Promise(() => undefined));
      fixture = TestBed.createComponent(Summary);
      fixture.detectChanges();

      expect(pageText()).not.toContain('On track');
      expect(pageText()).not.toContain('Inbox clear');
      expect(pageText()).not.toContain('haven’t been calculated');
    });

    it('keeps the older numbers after a failed reload and says when they are from', async () => {
      vi.useFakeTimers();
      mockDashboardSvc.getStats.mockResolvedValueOnce(statsFixture({ totalOpenCount: 42 }));
      fixture = TestBed.createComponent(Summary);
      component = fixture.componentInstance;
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1000);

      mockDashboardSvc.getStats.mockRejectedValueOnce(new Error('offline'));
      await component['loadStats'](true);
      fixture.detectChanges();

      expect(pageText()).toContain('We couldn’t update the dashboard. These numbers are from');
      expect(pageText()).toContain('42');
      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
    });

    it('says which field count failed and asks for it again', async () => {
      fixture = TestBed.createComponent(Summary);
      component = fixture.componentInstance;
      const getReadyCount = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(3);
      Object.defineProperty(component, 'deliveriesSvc', { value: { getReadyCount } });

      await component['loadSignsReady']();
      expect(component['signsReadyFailed']()).toBe(true);
      expect(component['signsReady']()).toBeNull();

      component['retryFieldCounts']();
      await vi.waitFor(() => expect(component['signsReady']()).toBe(3));
      expect(component['signsReadyFailed']()).toBe(false);
    });
  });
});
