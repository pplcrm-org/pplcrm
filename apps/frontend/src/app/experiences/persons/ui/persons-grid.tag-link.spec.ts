import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, RouterOutlet, RouteReuseStrategy, provideRouter, withComponentInputBinding } from '@angular/router';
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
 * stays in memory while another page is open, so the address must be read each time it is shown. The
 * filters are also written to the address, so a reload, Back and a copied address show the same rows.
 */
describe('the filters of People and its address', () => {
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
        // Input binding, as in the app, gives the page's own inputs the value undefined.
        provideRouter(
          [
            { path: 'people', component: PersonsGrid, data: { shouldReuse: true, key: 'persongridroot' } },
            { path: 'tags', component: Other },
            { path: 'signin', component: Other },
          ],
          withComponentInputBinding(),
        ),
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

  /** The sign-in page empties the memory of kept pages, as a reload does. What the browser saved stays. */
  const forgetPeople = (): Promise<void> => go('/signin');
  const address = (): string => decodeURIComponent(TestBed.inject(Router).url);
  /** The address follows a change after a short pause. Waits until it starts with this. */
  const addressIs = (start: string): Promise<void> =>
    vi.waitFor(async () => {
      await settle();
      if (start.endsWith('=')) expect(address().startsWith(start)).toBe(true);
      else expect(address()).toBe(start);
    });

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
    expect(text()).toContain('Tags: any of Volunteer');
    await addressIs('/people?tag=Volunteer');
  });

  it('writes every kind of filter to the address, and a copy of it shows the same rows', async () => {
    await go('/people?tag=Donor&tag=Host');
    grid().toggleIssueFilter('Transit', true);
    grid().selectListFilter('12');
    grid().filterValues.set({ last_name: { op: 'startsWith', value: 'A' } });
    grid().advFilterRoot.set({
      kind: 'group',
      id: 'root',
      conjunction: 'OR',
      rules: [{ kind: 'rule', id: 'r', field: 'city', op: 'equals', value: 'Ottawa' }],
    });
    await grid().loadPage(0);
    const shown = lastRequest();
    expect(shown).toMatchObject({ tags: ['Donor', 'Host'], issues: ['Transit'], listId: '12' });
    await vi.waitFor(async () => {
      await settle();
      expect(address()).toContain('rules=');
    });

    const copied = address();
    grid().clearAllFilters();
    await addressIs('/people');
    // Another browser has nothing saved.
    localStorage.clear();
    await go('/tags');
    await go(copied);
    const { advancedFilterModel, ...rest } = lastRequest() as Record<string, unknown>;
    const { advancedFilterModel: wanted, ...others } = shown as Record<string, unknown>;
    expect(rest).toEqual(others);
    expect(advancedFilterModel).toMatchObject({
      conjunction: 'OR',
      rules: [{ field: 'city', op: 'equals', value: 'Ottawa' }],
    });
    expect(wanted).toBeDefined();
  });

  it('restores every kind of filter together when People opens anew without any in its address', async () => {
    await go('/people');
    grid().toggleTagFilter('Donor', true);
    grid().filterValues.set({ last_name: { op: 'startsWith', value: 'A' } });
    await addressIs('/people?tag=Donor&filter=');

    await forgetPeople();
    await go('/people');
    expect(lastRequest()).toMatchObject({ tags: ['Donor'], filterModel: { last_name: { value: 'A' } } });
    await addressIs('/people?tag=Donor&filter=');
  });

  it('lets a link replace the saved filters of every kind', async () => {
    await go('/people');
    grid().toggleTagFilter('Donor', true);
    grid().filterValues.set({ last_name: { op: 'startsWith', value: 'A' } });
    await addressIs('/people?tag=Donor&filter=');

    await forgetPeople();
    await go('/people?issue=Transit');
    expect(lastRequest()).toMatchObject({ tags: [], issues: ['Transit'], filterModel: {} });
  });

  it('drops what the page does not offer, and corrects the address', async () => {
    const filter = JSON.stringify({ gone: { op: 'contains', value: 'x' }, city: { op: 'equals', value: 'Ottawa' } });
    const rules = JSON.stringify({ conjunction: 'AND', rules: [{ field: 'gone', op: 'contains', value: 'x' }] });
    await go(`/people?list=abc&rules=${encodeURIComponent(rules)}&filter=${encodeURIComponent(filter)}`);
    expect(Object.keys((lastRequest() as { filterModel: object }).filterModel)).toEqual(['city']);
    expect(lastRequest()).toMatchObject({ advancedFilterModel: undefined, listId: undefined });
    await vi.waitFor(async () => {
      await settle();
      expect(address()).not.toMatch(/gone|abc|rules/);
      expect(address()).toContain('Ottawa');
    });
  });

  it('does not bring the user back to People when they leave right after a change', async () => {
    await go('/people');
    grid().toggleTagFilter('Donor', true);
    await go('/tags');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(TestBed.inject(Router).url).toBe('/tags');
    await go('/people');
    expect(text()).toContain('Tags: any of Donor');
    await addressIs('/people?tag=Donor');
  });
});
