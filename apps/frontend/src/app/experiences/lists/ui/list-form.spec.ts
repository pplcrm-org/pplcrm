import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SearchService } from '../../../services/api/search-service';
import { TagOptionsService } from '../../../shared/components/datagrid/services/tag-options.service';
import type { QueryBuilderGroupNode, QueryBuilderNode } from '../../../../../../../libs/common/src';
import { ListForm } from './list-form';

const LIST_ID = '7';

const rule = (field: string, op: string, value: string): QueryBuilderNode => ({
  kind: 'rule',
  id: `${field}-rule`,
  field,
  op,
  value,
});
const group = (id: string, ...rules: QueryBuilderNode[]): QueryBuilderGroupNode => ({
  kind: 'group',
  id,
  conjunction: 'AND',
  rules,
});

describe('ListForm', () => {
  let fixture: ComponentFixture<ListForm>;
  // The wizard's state is protected; the specs drive it the way the template does.
  let form: any;
  const alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() };
  const lists = { add: vi.fn(), update: vi.fn(), getById: vi.fn(), getAll: vi.fn() };
  const entityService = () => ({
    refreshCount: () => 0,
    count: vi.fn().mockResolvedValue(0),
    getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    getAllArchived: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    getMatchingIds: vi.fn().mockResolvedValue(null),
    abort: vi.fn(),
  });
  let persons: ReturnType<typeof entityService>;
  let households: ReturnType<typeof entityService>;

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  };

  async function open(mode: 'new' | 'edit'): Promise<void> {
    persons = entityService();
    households = entityService();
    await TestBed.configureTestingModule({
      imports: [ListForm],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: alerts },
        { provide: PersonsService, useValue: persons },
        { provide: HouseholdsService, useValue: households },
        { provide: ListsService, useValue: lists },
        { provide: ListsRefreshService, useValue: { trigger: vi.fn() } },
        { provide: TagsService, useValue: {} },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), choose: vi.fn() } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: vi.fn().mockResolvedValue(undefined), seatLabel: () => 'Ward' },
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: { get: () => (mode === 'edit' ? LIST_ID : null) }, data: { mode } } },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ListForm);
    form = fixture.componentInstance;
    await settle();
  }

  /** Types into the name box, which is what marks the field as changed. */
  async function typeName(name: string): Promise<void> {
    const box = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      'input[placeholder="List name"]',
    );
    if (!box) throw new Error('The name box is not on the page');
    box.value = name;
    box.dispatchEvent(new Event('input'));
    await settle();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    lists.add.mockResolvedValue({ id: LIST_ID });
    lists.update.mockResolvedValue({ id: LIST_ID });
    lists.getAll.mockResolvedValue({ rows: [], count: 0 });
    lists.getById.mockResolvedValue({ id: LIST_ID, name: 'Old', object: 'people', is_dynamic: true });
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  for (const object of ['people', 'households'] as const) {
    for (const isDynamic of [true, false]) {
      it(`saves a ${isDynamic ? 'smart' : 'static'} ${object} list from its rules alone`, async () => {
        await open('new');
        TestBed.inject(SearchService).doSearchImmediate('smith');
        const rules = group('root', rule(object === 'people' ? 'volunteer_status' : 'tags', 'eq', 'active'));
        form.setObject(object);
        form.setDynamic(isDynamic);
        form.rulesRoot.set(rules);
        form.goto(4);
        await settle();
        await typeName('Active');

        await form.save(() => undefined);

        expect(lists.add).toHaveBeenCalledExactlyOnceWith({
          name: 'Active',
          description: null,
          object,
          is_dynamic: isDynamic,
          definition: { filterModel: { tags_expression: rules }, advancedFilterModel: rules },
        });
      });
    }

    it(`previews ${object} without the text in the top search box`, async () => {
      await open('new');
      TestBed.inject(SearchService).doSearchImmediate('smith');
      form.setObject(object);
      form.rulesRoot.set(group('root', rule('city', 'contains', 'Ottawa')));
      form.goto(4);
      await settle();

      const svc = object === 'people' ? persons : households;
      const previewRequests = svc.getAll.mock.calls.map(([options]) => options).filter((o) => o.endRow != null);
      expect(previewRequests.length).toBeGreaterThan(0);
      for (const options of previewRequests) expect(options.searchStr || '').toBe('');
      expect(TestBed.inject(SearchService).hasGridConsumer()).toBe(false);
    });
  }

  describe('leaving after a save', () => {
    let dirtyWhenLeaving: number[];

    async function openWithTypedName(mode: 'new' | 'edit'): Promise<void> {
      await open(mode);
      dirtyWhenLeaving = [];
      vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => {
        dirtyWhenLeaving.push(form.unsavedChanges.dirtyCount());
        return Promise.resolve(true);
      });
      if (mode === 'new') form.goto(4);
      await settle();
      await typeName('Donors');
      expect(form.unsavedChanges.dirtyCount()).toBe(1);
    }

    for (const mode of ['new', 'edit'] as const) {
      it(`has no unsaved changes left once a ${mode === 'new' ? 'new' : 'changed'} list is saved`, async () => {
        await openWithTypedName(mode);
        const done = vi.fn(() => dirtyWhenLeaving.push(form.unsavedChanges.dirtyCount()));
        expect(await form.save(done)).toBe(true);
        expect(done).toHaveBeenCalledTimes(1);
        expect(dirtyWhenLeaving).toEqual([0, 0]);
      });
    }

    it('stays on the form, still unsaved, when the save fails', async () => {
      await openWithTypedName('new');
      lists.add.mockRejectedValue(new Error('A list with this name already exists.'));
      const done = vi.fn();
      expect(await form.save(done)).toBe(false);
      expect(alerts.showError).toHaveBeenCalledWith('A list with this name already exists.');
      expect(done).not.toHaveBeenCalled();
      expect(dirtyWhenLeaving).toEqual([]);
      expect(form.unsavedChanges.dirtyCount()).toBe(1);
    });
  });

  describe('changing between people and households', () => {
    it('removes the rules households do not have, and says so', async () => {
      await open('new');
      const city = rule('city', 'contains', 'Ottawa');
      form.rulesRoot.set(
        group(
          'root',
          rule('first_name', 'contains', 'Ann'),
          city,
          group('nested', rule('email', 'contains', '@example.com')),
        ),
      );
      form.setObject('households');
      expect(form.rulesRoot()).toEqual(group('root', city));
      expect(alerts.showInfo).toHaveBeenCalledExactlyOnceWith(
        'Removed 2 rules because they do not apply to households.',
      );
    });

    it('removes the rules people do not have', async () => {
      await open('new');
      form.setObject('households');
      form.rulesRoot.set(group('root', rule('street2', 'contains', 'Unit')));
      form.setObject('people');
      expect(form.rulesRoot().rules).toEqual([]);
      expect(alerts.showInfo).toHaveBeenCalledExactlyOnceWith('Removed 1 rule because it does not apply to people.');
    });

    it('leaves the rules alone when the type stays the same or every rule still applies', async () => {
      await open('new');
      const rules = group('root', rule('first_name', 'contains', 'Ann'));
      form.rulesRoot.set(rules);
      form.setObject('people');
      expect(form.rulesRoot()).toBe(rules);
      form.rulesRoot.set(group('root', rule('city', 'contains', 'Ottawa')));
      form.setObject('households');
      expect(form.rulesRoot().rules).toHaveLength(1);
      expect(alerts.showInfo).not.toHaveBeenCalled();
    });
  });
});
