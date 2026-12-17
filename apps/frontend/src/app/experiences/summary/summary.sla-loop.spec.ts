import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Summary } from './summary';
import { DashboardService } from './services/dashboard.service';
import { AuthService } from '../../auth/auth-service';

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
  };
}

describe('Summary overdue-task drill-down request count', () => {
  let fixture: ComponentFixture<Summary>;
  let component: Summary;
  let dashboardSvc: any;

  beforeEach(async () => {
    dashboardSvc = {
      getStats: vi.fn().mockResolvedValue(statsFixture()),
      refreshStats: vi.fn().mockResolvedValue({ status: 'queued' }),
      getBreachedEmails: vi.fn().mockResolvedValue({ items: [], totalCount: 0, hasMore: false }),
      getBreachedTasks: vi.fn().mockResolvedValue({ items: [], totalCount: 0, hasMore: false }),
    };
    await TestBed.configureTestingModule({
      imports: [Summary],
      providers: [
        provideRouter([]),
        { provide: DashboardService, useValue: dashboardSvc },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: AuthService, useValue: { getUserSignal: () => () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Summary);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  /** Opens the tasks drill-down, then runs change detection and microtasks a fixed number of rounds. */
  async function openTasksAndFlush(rounds: number): Promise<void> {
    component['defaultSlaTab'].set('tasks');
    component['showSlaDetails'].set(true);
    for (let i = 0; i < rounds; i++) {
      fixture.detectChanges();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
  }

  it('control: a drill-down that returns rows requests the first page once', async () => {
    dashboardSvc.getBreachedTasks.mockResolvedValue({
      items: [{ id: 't1', name: 'Call back', due_at: null }],
      totalCount: 1,
      hasMore: false,
    });

    await openTasksAndFlush(5);

    expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);
    expect(component['breachedTasks']()).toHaveLength(1);
  });

  // KNOWN DEFECT ADM-2 (REVIEW8.md / REVIEW10.md) — an empty overdue-task result re-triggers the loading effect, so the request repeats.
  // Asserts the correct behaviour; expected to fail until fixed. When this starts failing because the code now passes, change it.fails to it.
  it.fails('requests the first page only once when the result is empty', async () => {
    await openTasksAndFlush(5);

    expect(dashboardSvc.getBreachedTasks).toHaveBeenCalledTimes(1);
  });
});
