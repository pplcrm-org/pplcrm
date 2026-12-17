import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ListView } from './list-view';

const POLL_MS = 1500;
const LIST_ID = 'list-1';

/**
 * The grids and tabs in the real template are irrelevant to polling and pull in heavy services, so
 * the template is reduced to the one button that starts a refresh (the real button calls the same
 * `refreshList()` handler).
 */
describe('ListView refresh polling', () => {
  let fixture: ComponentFixture<ListView>;
  let getById: ReturnType<typeof vi.fn>;
  let status: 'idle' | 'refreshing' | 'failed';
  let alerts: { showSuccess: ReturnType<typeof vi.fn>; showError: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    vi.useFakeTimers();
    status = 'refreshing';
    alerts = { showSuccess: vi.fn(), showError: vi.fn() };
    getById = vi.fn().mockImplementation(() => Promise.resolve({ id: LIST_ID, name: 'L', object: 'people', status }));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: ListsService,
          useValue: {
            getById,
            getMemberCount: vi.fn().mockResolvedValue(3),
            getListStats: vi.fn().mockResolvedValue({ newsletters: [] }),
            refreshList: vi.fn().mockResolvedValue(undefined),
          },
        },
        { provide: AlertService, useValue: alerts },
        { provide: BreadcrumbsService, useValue: { setCrumbs: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: ActivatedRoute, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(ListView, {
      set: { imports: [], template: '<button id="refresh" (click)="refreshList()">Refresh</button>' },
    });

    fixture = TestBed.createComponent(ListView);
    fixture.componentRef.setInput('id', LIST_ID);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Click refresh, let the schedule request settle, then forget the calls made so far. */
  async function startRefresh(): Promise<void> {
    (fixture.nativeElement.querySelector('#refresh') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    getById.mockClear();
  }

  it('requests the list status once per interval while the list is refreshing', async () => {
    await startRefresh();

    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(getById).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(getById).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(getById).toHaveBeenCalledTimes(4);
  });

  it('stops polling once the list is no longer refreshing and announces success', async () => {
    await startRefresh();
    status = 'idle';

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(alerts.showSuccess).toHaveBeenCalledWith('List refreshed successfully');
    getById.mockClear();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getById).not.toHaveBeenCalled();
  });

  it('stops polling and reports failure when the refresh job failed', async () => {
    await startRefresh();
    status = 'failed';

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(alerts.showError).toHaveBeenCalledWith('List refresh failed in background');
    getById.mockClear();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getById).not.toHaveBeenCalled();
  });

  it('stops polling when the component is destroyed', async () => {
    await startRefresh();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getById).toHaveBeenCalledTimes(1);

    fixture.destroy();
    getById.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(getById).not.toHaveBeenCalled();
  });

  // KNOWN DEFECT NET-5 (REVIEW8.md / REVIEW10.md) — a refresh that never finishes is polled every 1.5 s
  // without limit (400 requests in 10 minutes). Asserts the correct behaviour (back off or stop after a
  // deadline); expected to fail until fixed. When this starts failing because the code now passes,
  // change it.fails to it.
  it.fails('does not poll a refresh that never finishes more than 120 times in 10 minutes', async () => {
    await startRefresh();

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(getById.mock.calls.length).toBeLessThanOrEqual(120);
  });

  it('control for NET-5: a never-finishing refresh is still being polled after 10 minutes', async () => {
    await startRefresh();

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(getById.mock.calls.length).toBeGreaterThan(0);
  });
});
