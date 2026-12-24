import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventsFrontendService } from '../services/events-frontend-service';
import { ShiftsGridComponent } from '../../shifts/ui/shifts-grid';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { placesTaken } from './event-tabs';
import { EventsGridComponent } from './events-grid';

/** The grid's ngOnInit starts work that whenStable() does not track. */
async function flushGrid(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 5; i++) {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const START = '2027-01-05T18:00:00Z';
const LISTS = [
  {
    name: 'event pages',
    page: EventsGridComponent,
    service: EventsFrontendService,
    base: '/events/pages',
    row: { id: '7', name: 'Rally', start_time: START, location_address: 'Hall', registrations_count: 3, capacity: 50 },
    shows: ['Rally', 'January 5, 2027, 1:00 PM EST', 'Hall', '3 of 50', 'Draft'],
  },
  {
    name: 'volunteer shifts',
    page: ShiftsGridComponent,
    service: ShiftsService,
    base: '/events/shifts',
    row: { id: '9', name: 'Cleanup', start_time: START, location_address: 'Park', volunteers_count: 4, capacity: null },
    shows: ['Cleanup', 'January 5, 2027, 1:00 PM EST', 'Park', '4'],
  },
] as const;

describe.each(LISTS)('the list of $name', ({ name, page, service, base, row, shows }) => {
  let fixture: ComponentFixture<unknown>;
  let api: Record<string, unknown> & { getAll: ReturnType<typeof vi.fn>; getAllArchived: ReturnType<typeof vi.fn> };

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

  async function open(rows: object[]): Promise<void> {
    api.getAll.mockResolvedValue({ rows, count: rows.length });
    fixture = TestBed.createComponent<unknown>(page);
    await flushGrid(fixture);
  }

  beforeEach(async () => {
    api = {
      getAll: vi.fn(),
      getAllArchived: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      abort: vi.fn(),
      refreshCount: signal(0),
    };
    const settings = { 'organization.timezone': 'America/Toronto' };
    await TestBed.configureTestingModule({
      imports: [page],
      providers: [
        provideRouter([]),
        { provide: service, useValue: api },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: SettingsService, useValue: { snapshotSignal: signal<Record<string, unknown>>(settings) } },
        { provide: TagOptionsService, useValue: { load: vi.fn(), tags: signal([]), issues: signal([]) } },
      ],
    }).compileComponents();
  });

  it('shows each one with its time, place and number of people, and links to its page', async () => {
    await open([row]);
    for (const value of shows) expect(text()).toContain(value);
    const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody a')];
    expect(links.map((link) => link.getAttribute('href'))).toContain(`${base}/${row.id}`);
  });

  // The grid has no tick boxes, and used to keep the old rows on screen when the count did not change.
  it('swaps the upcoming one for the past one when there is one of each', async () => {
    api.getAllArchived.mockResolvedValue({ rows: [{ ...row, id: '99', name: 'Long over' }], count: 1 });
    await open([row]);
    const grid = fixture.debugElement.query(By.directive(DataGrid)).componentInstance as DataGrid<'events', unknown>;
    grid.toggleArchiveModePublic();
    await flushGrid(fixture);
    expect(text()).toContain('Long over');
    expect(text()).not.toContain(row.name);
  });

  it('says when nothing is upcoming, and asks for past ones from the archive button', async () => {
    await open([]);
    expect(text()).toContain(`No upcoming ${name}`);
    expect(api.getAllArchived).not.toHaveBeenCalled();

    const grid = fixture.debugElement.query(By.directive(DataGrid)).componentInstance as DataGrid<'events', unknown>;
    grid.toggleArchiveModePublic();
    await flushGrid(fixture);
    expect(api.getAllArchived).toHaveBeenCalledTimes(1);
    expect(text()).toContain(`No past ${name}`);
  });
});

it('counts people against the places only when there is a limit', () => {
  expect(placesTaken(12, 50)).toBe('12 of 50');
  expect(placesTaken('12', null)).toBe('12');
  expect(placesTaken(null, 0)).toBe('0 of 0');
});
