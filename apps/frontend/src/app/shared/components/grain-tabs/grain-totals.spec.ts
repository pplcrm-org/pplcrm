import type { Type } from '@angular/core';
import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { CompaniesGrid } from '@experiences/companies/ui/companies-grid';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { HouseholdsGrid } from '@experiences/households/ui/households-grid';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { PersonsGrid } from '@experiences/persons/ui/persons-grid';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CachedPageShownService } from '../../../routing/cached-page-shown.service';
import { AreaColumnsService } from '../../../services/area-columns.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { DataGrid } from '../datagrid/datagrid';
import { TagOptionsService } from '../datagrid/services/tag-options.service';

const CAMPAIGN = {
  ensureLoaded: () => Promise.resolve(),
  activeCampaignId: () => 'c1',
  activeCampaign: () => ({ id: 'c1', name: 'Office' }),
  isArchivedContext: () => false,
  seatLabel: () => 'Ward',
  seatLabelPlural: () => 'Wards',
  activeSeatAreaNames: () => [],
  seatTerritoryLabel: () => 'In your ward',
};

// G8-1, G8-2. The People page has no sentence: its tab states the total. The sentence beside the grid and the numbers in the People, Households and Companies
// tabs were read when the page opened and after a delete, so they contradicted the rows and the pager.
describe.each<{ page: Type<unknown>; own: 'people' | 'households' | 'companies'; one: string; two: string }>([
  { page: PersonsGrid, own: 'people', one: '', two: '' },
  { page: HouseholdsGrid, own: 'households', one: '1 household across 1 ward', two: '2 households across 2 wards' },
  { page: CompaniesGrid, own: 'companies', one: '1 person in 1 company', two: '2 people in 2 companies' },
])('totals on the $own page', ({ page, own, one, two }) => {
  /** How many of everything the server holds. */
  let total: number;
  let fixture: ComponentFixture<unknown>;
  let services: Record<typeof own, ReturnType<typeof fakeService>>;

  function fakeService() {
    const refreshCount = signal(0);
    return {
      refreshCount,
      triggerRefresh: () => refreshCount.update((n) => n + 1),
      count: vi.fn(() => Promise.resolve(total)),
      countWithCompany: () => Promise.resolve(total),
      countDistinctAreas: () => Promise.resolve(total),
      getUnhoused: () => Promise.resolve({ count: 10 + total, household_id: '9' }),
      getMatchingIds: () => Promise.resolve(null),
      getAll: vi.fn(() =>
        Promise.resolve({ rows: Array.from({ length: total }, (_, i) => ({ id: String(i + 1) })), count: total }),
      ),
      deleteMany: () => Promise.resolve(true),
      abort: vi.fn(),
    };
  }
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  };
  const text = (): string => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
  const tabs = (): (string | undefined)[] =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('pc-grain-tabs a')].map((tab) =>
      tab.textContent?.replace(/\s+/g, ''),
    );
  const expectTwoOfEverything = (): void => {
    expect(text()).toContain(two);
    expect(tabs()).toEqual(['People2', 'Households2', 'Companies2']);
    if (own === 'households') expect(text()).toContain('12 people don');
  };

  beforeEach(async () => {
    localStorage.clear();
    total = 1;
    services = { people: fakeService(), households: fakeService(), companies: fakeService() };
    TestBed.configureTestingModule({
      imports: [page],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: services.people },
        { provide: HouseholdsService, useValue: services.households },
        { provide: CompaniesService, useValue: services.companies },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: TagOptionsService, useValue: { getTagNames: () => Promise.resolve([]) } },
        { provide: CampaignContextService, useValue: CAMPAIGN },
        { provide: AreaColumnsService, useValue: { list: () => Promise.resolve([]) } },
      ],
    });
    fixture = TestBed.createComponent(page);
    await settle();
  });

  it('are read once when the page opens', () => {
    expect(text()).toContain(one);
    expect(tabs()).toEqual(['People1', 'Households1', 'Companies1']);
    expect(services[own].getAll).toHaveBeenCalledTimes(1);
  });

  it('are read again after a record was saved in this tab', async () => {
    total = 2;
    services[own].triggerRefresh();
    await settle();
    expectTwoOfEverything();
  });

  it('are read again when the page is shown again', async () => {
    total = 2;
    TestBed.inject(CachedPageShownService).notify();
    await settle();
    expectTwoOfEverything();
  });

  it('are read again by the Refresh button', async () => {
    total = 2;
    void (
      fixture.debugElement.query(By.directive(DataGrid)).componentInstance as DataGrid<'persons', unknown>
    ).doRefresh();
    await settle();
    expectTwoOfEverything();
  });

  it('keep the newest answer when an older one arrives later', async () => {
    let answerOlder!: (count: number) => void;
    const older = new Promise<number>((resolve) => (answerOlder = resolve));
    services[own].count.mockReturnValue(older);
    services[own].triggerRefresh();
    await settle();
    total = 2;
    services[own].count.mockImplementation(() => Promise.resolve(total));
    services[own].triggerRefresh();
    await settle();
    answerOlder(1);
    await settle();
    expectTwoOfEverything();
  });
});
