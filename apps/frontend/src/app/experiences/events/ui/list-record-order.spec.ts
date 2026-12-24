import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { injectRecordNavigation } from '../../../services/record-navigation.service';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { ShiftsGridComponent } from '../../shifts/ui/shifts-grid';
import { EventsFrontendService } from '../services/events-frontend-service';
import { EventsGridComponent } from './events-grid';

/** Reads the order of the list the way the event and shift pages do. */
@Component({ template: `record {{ id() }}: {{ nav.positionLabel() }}` })
class RecordPage {
  readonly id = input.required<string>();
  protected readonly nav = injectRecordNavigation('record', this.id);
}

const LISTS = [
  { name: 'event', list: EventsGridComponent, service: EventsFrontendService, from: 'events', to: 'events/pages' },
  {
    name: 'volunteer shift',
    list: ShiftsGridComponent,
    service: ShiftsService,
    from: 'events/shifts',
    to: 'events/shifts',
  },
] as const;

/**
 * Item 302: the list page is removed the moment one of its rows is opened, and that cancelled the
 * request for the order of the list. The opened page then had no previous and next.
 */
describe.each(LISTS)('a $name opened from its list', ({ list, service, from, to }) => {
  const rows = ['7', '8', '9'].map((id) => ({ id, name: `Record ${id}`, start_time: '2027-01-05T18:00:00Z' }));
  const page = { rows, count: rows.length };
  let api: { getAll: ReturnType<typeof vi.fn> } & Record<string, unknown>;
  let cancelAll: () => void;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    cancelAll = () => undefined;
    api = {
      getAll: vi.fn().mockResolvedValue(page),
      getAllArchived: vi.fn(),
      getMatchingIds: () => Promise.resolve(null),
      // As in trpc-service.ts, this cancels every request of the service.
      abort: () => cancelAll(),
      refreshCount: signal(0),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: from, component: list },
            { path: `${to}/:id`, component: RecordPage },
          ],
          withComponentInputBinding(),
        ),
        { provide: service, useValue: api },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: SettingsService, useValue: { snapshotSignal: signal<Record<string, unknown>>({}) } },
        { provide: TagOptionsService, useValue: { load: vi.fn(), tags: signal([]), issues: signal([]) } },
      ],
    });
  });

  it('knows its place in the list, although the list page is gone before the order arrives', async () => {
    const harness = await RouterTestingHarness.create();
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 6; i++) {
        harness.detectChanges();
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    await harness.navigateByUrl(`/${from}`);
    await settle();
    const root = harness.fixture.nativeElement as HTMLElement;

    let arrive: (answer: typeof page) => void = () => undefined;
    api.getAll.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        arrive = resolve;
        cancelAll = () => reject(new DOMException('Aborted', 'AbortError'));
      }),
    );
    root.querySelector<HTMLAnchorElement>(`tbody a[href="/${to}/8"]`)?.click();
    await settle();
    expect(TestBed.inject(Router).url).toBe(`/${to}/8`);
    expect(root.querySelector('pc-datagrid')).toBeNull();

    arrive(page);
    await settle();
    expect(root.textContent).toContain('record 8: 2 of 3 filtered');
  });
});
