import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, RouterOutlet, RouteReuseStrategy, provideRouter } from '@angular/router';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomRouteReuseStrategy } from '../../../routing/route-reuse-strategy';
import { AreaColumnsService } from '../../../services/area-columns.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CompaniesService } from '../../companies/services/companies-service';
import { ListsService } from '../../lists/services/lists-service';
import { HouseholdsService } from '../../households/services/households-service';
import { PersonsService } from '../services/persons-service';
import { PersonsGrid } from './persons-grid';

@Component({ template: 'other' })
class Other {}

@Component({ template: '<router-outlet />', imports: [RouterOutlet] })
class Host {}

type Options = { tags?: string[]; issues?: string[]; startRow?: number; endRow?: number };

/**
 * F4:GRID-1. The counts on the Tags and Issues pages open People with `?tag=` or `?issue=`. People
 * stays in memory while another page is open, so the address must be read each time it is shown.
 */
describe('a link to the people with one tag', () => {
  const getAll = vi.fn();
  let fixture: ComponentFixture<Host>;

  beforeEach(() => {
    localStorage.clear();
    getAll
      .mockReset()
      .mockImplementation((o: Options) =>
        Promise.resolve({ rows: [{ id: '1', first_name: (o.tags ?? []).join('+') || 'everyone' }], count: 60 }),
      );
    const zero = { count: () => Promise.resolve(0) };
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        // The same key and flag as in dashboard.routes.ts.
        provideRouter([
          { path: 'people', component: PersonsGrid, data: { shouldReuse: true, key: 'persongridroot' } },
          { path: 'tags', component: Other },
        ]),
        { provide: RouteReuseStrategy, useClass: CustomRouteReuseStrategy },
        {
          provide: PersonsService,
          useValue: { getAll, count: () => Promise.resolve(1), abort: vi.fn(), refreshCount: signal(0) },
        },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: TagOptionsService, useValue: { getTagNames: () => Promise.resolve([]) } },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: () => Promise.resolve(),
            activeCampaignId: () => 'c1',
            seatLabel: () => 'Ward',
            seatTerritoryLabel: () => 'In your ward',
            activeSeatAreaNames: () => [],
          },
        },
        { provide: AreaColumnsService, useValue: { list: () => Promise.resolve([]) } },
        { provide: ListsService, useValue: { getAll: () => Promise.resolve({ rows: [], count: 0 }) } },
        { provide: HouseholdsService, useValue: zero },
        { provide: CompaniesService, useValue: zero },
      ],
    });
    fixture = TestBed.createComponent(Host);
    // Makes the router follow the browser's Back button, as it does in the app.
    TestBed.inject(Router).initialNavigation();
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 16; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  };
  const go = async (url: string): Promise<void> => {
    await TestBed.inject(Router).navigateByUrl(url);
    await settle();
  };
  const back = async (): Promise<void> => {
    TestBed.inject(Location).back();
    await settle();
  };
  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const lastRequest = (): Options => getAll.mock.calls.at(-1)?.[0] as Options;
  const grid = (): DataGrid<'persons', unknown> =>
    fixture.debugElement.query(By.directive(DataGrid)).componentInstance as DataGrid<'persons', unknown>;

  it('filters People when People was not opened before', async () => {
    await go('/tags');
    await go('/people?tag=Donor');
    expect(lastRequest().tags).toEqual(['Donor']);
    expect(text()).toContain('Tags: any of Donor');
  });

  it('filters People, from the first page and with one request, when People was opened earlier', async () => {
    await go('/people');
    await grid().nextPage();
    await go('/tags');
    getAll.mockClear();
    await go('/people?tag=Donor');
    expect(text()).toContain('Tags: any of Donor');
    expect(getAll.mock.calls.map((call) => call[0] as Options)).toEqual([
      expect.objectContaining({ tags: ['Donor'], startRow: 0 }),
    ]);
  });

  it('shows the tag of a second link, not that of the first', async () => {
    await go('/people?tag=Donor');
    await go('/tags');
    await go('/people?tag=Volunteer');
    expect(text()).toContain('Tags: any of Volunteer');
    expect(lastRequest().tags).toEqual(['Volunteer']);
  });

  it('shows only the people of the issue when an issue follows a tag', async () => {
    await go('/people?tag=Donor');
    await go('/tags');
    await go('/people?issue=Transit');
    expect(lastRequest()).toMatchObject({ tags: [], issues: ['Transit'] });
  });

  it('applies the same link again after the filter was removed by hand', async () => {
    await go('/people?tag=Donor');
    grid().clearTagsFilter();
    await go('/tags');
    await go('/people?tag=Donor');
    expect(lastRequest().tags).toEqual(['Donor']);
  });

  it('keeps the filters that are set when People is opened without a tag', async () => {
    await go('/people');
    grid().toggleTagFilter('Volunteer', true);
    await settle();
    await go('/tags');
    await go('/people');
    expect(text()).toContain('Tags: any of Volunteer');
  });

  it('keeps the filters that were changed by hand when the browser goes back to the link', async () => {
    await go('/people?tag=Donor');
    grid().clearTagsFilter();
    grid().toggleTagFilter('Volunteer', true);
    await settle();
    await go('/tags');
    await back();
    expect(TestBed.inject(Router).url).toBe('/people?tag=Donor');
    expect(text()).toContain('Tags: any of Volunteer');
  });
});
