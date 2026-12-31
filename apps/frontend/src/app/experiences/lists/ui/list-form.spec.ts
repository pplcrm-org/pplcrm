import { provideCustomFields } from '@frontend/testing/custom-fields';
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
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';
import { smartListState } from '../services/smart-list-from-filters';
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
  const lists = {
    add: vi.fn(),
    update: vi.fn(),
    getById: vi.fn(),
    getAll: vi.fn(),
    getConsumers: vi.fn(),
    delete: vi.fn(),
  };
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
        provideCustomFields(),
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
          useValue: {
            ...NO_ADDRESS_PARAMS,
            snapshot: { paramMap: { get: () => (mode === 'edit' ? LIST_ID : null) }, data: { mode } },
          },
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

  it('starts a smart list from the filters of the People page, with only the name left to give', async () => {
    const rules = group('root', rule('city', 'equals', 'Ottawa'));
    window.history.replaceState(smartListState({ object: 'people', rules }), '');
    try {
      await open('new');
    } finally {
      window.history.replaceState(null, '');
    }
    expect((fixture.nativeElement as HTMLElement).querySelector('pc-query-builder')?.textContent).toContain('Ottawa');
    form.goto(4);
    await settle();
    await typeName('Ottawa');
    await form.save(() => undefined);
    expect(lists.add).toHaveBeenCalledExactlyOnceWith({
      name: 'Ottawa',
      description: null,
      object: 'people',
      is_dynamic: true,
      definition: { filterModel: { tags_expression: rules }, advancedFilterModel: rules },
    });
  });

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

  const ottawa = () => group('root', rule('city', 'contains', 'Ottawa'));
  const pageText = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const button = (label: RegExp): HTMLButtonElement | undefined =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      label.test(b.textContent ?? ''),
    );
  /** The count starts after a pause in typing. */
  async function counted(): Promise<void> {
    await settle();
    await vi.waitFor(() => expect(form.counting()).toBe(false), { timeout: 3000 });
    await settle();
  }

  // F6:OUT-1. The server skips a rule without a value, so the list would hold more people than meant.
  describe('a rule without a value', () => {
    for (const isDynamic of [true, false]) {
      it(`stops the creation of a ${isDynamic ? 'smart' : 'static'} list and leads back to the rules`, async () => {
        await open('new');
        form.setDynamic(isDynamic);
        form.rulesRoot.set(
          group('root', rule('city', 'contains', 'Ottawa'), group('in', rule('email', 'equals', ' '))),
        );
        form.goto(4);
        await counted();
        await typeName('Ottawa people');
        expect(pageText()).not.toMatch(/\d matches|Matches \d|\(\d+ now\)|snapshot \d/);
        expect(fixture.nativeElement.querySelector('pc-datagrid')).toBeNull();

        button(/Create (smart|static) list/)?.click();
        await settle();

        expect(lists.add).not.toHaveBeenCalled();
        expect(alerts.showError).toHaveBeenCalledExactlyOnceWith('Complete all rules (enter a search term or value)');
        expect(form.step()).toBe(3);

        form.rulesRoot.set(ottawa());
        expect(await form.save(() => undefined, true)).toBe(true);
      });
    }

    it('does not stop a new name for a list that was stored with one', async () => {
      const blank = group('root', rule('city', 'contains', ''));
      lists.getById.mockResolvedValue({
        id: LIST_ID,
        name: 'Old',
        object: 'people',
        is_dynamic: true,
        definition: { advancedFilterModel: blank },
      });
      await open('edit');
      await typeName('New name');
      expect(await form.save(() => undefined, true)).toBe(true);
      expect(lists.update).toHaveBeenCalledExactlyOnceWith(LIST_ID, { name: 'New name' }, { skipErrorHandler: true });
    });
  });

  // F5:REC-4 is about the company form; here a typed name was saved and the stored description erased.
  it('creates one list on a double click', async () => {
    await open('new');
    form.goto(4);
    await settle();
    await typeName('Donors');
    const saved = await Promise.all([form.save(() => undefined, true), form.save(() => undefined, true)]);
    expect(saved).toEqual([true, false]);
    expect(lists.add).toHaveBeenCalledTimes(1);
  });

  it('deletes the open list only after a yes', async () => {
    lists.getById.mockResolvedValue({ id: LIST_ID, name: 'Old', object: 'people' });
    lists.getConsumers.mockResolvedValue({});
    await open('edit');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const confirm = TestBed.inject(ConfirmDialogService).confirm as ReturnType<typeof vi.fn>;

    confirm.mockResolvedValue(false);
    await form.deleteList();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(lists.delete).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();

    confirm.mockResolvedValue(true);
    await form.deleteList();
    expect(lists.delete.mock.calls).toEqual([[LIST_ID]]);
    expect(navigate).toHaveBeenCalledWith(['/lists']);
  });

  it('shows what is wrong with an empty name, and sends nothing when nothing changed', async () => {
    await open('edit');
    const done = vi.fn();
    expect(await form.save(done, true)).toBe(true);
    expect(done).toHaveBeenCalledOnce();

    await typeName('');
    expect(await form.save(done, true)).toBe(false);
    await settle();
    const box = (fixture.nativeElement as HTMLElement).querySelector('input[placeholder="List name"]');
    expect(box?.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.textContent).toContain('Give the list a name');
    expect(lists.update).not.toHaveBeenCalled();
  });

  it('shows an error instead of the form when the list cannot be loaded, and saves nothing', async () => {
    lists.getById.mockRejectedValueOnce(new Error('no connection'));
    await open('edit');
    form.payload.update((p: object) => ({ ...p, name: 'New name' }));
    expect(await form.save(() => undefined, true)).toBe(false);
    expect(lists.update).not.toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).querySelector('form')).toBeNull();

    lists.getById.mockResolvedValue({ id: LIST_ID, name: 'Old', description: 'Kept', object: 'people' });
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    buttons.find((b) => b.textContent?.includes('Try again'))?.click();
    await settle();
    await typeName('New name');
    expect(await form.save(() => undefined, true)).toBe(true);
    expect(lists.update).toHaveBeenCalledExactlyOnceWith(LIST_ID, { name: 'New name' }, { skipErrorHandler: true });
  });

  it('offers Delete in the menu of a list of your own, and not for a built-in list', async () => {
    const deletes = () => [...(fixture.nativeElement as HTMLElement).querySelectorAll('[popover] li button')];
    await open('edit');
    expect(deletes().map((b) => b.textContent?.trim())).toEqual(['Delete list']);
    // One way to delete, not a second button beside Save.
    expect(pageText().match(/Delete list/g)).toHaveLength(1);

    TestBed.resetTestingModule();
    lists.getById.mockResolvedValue({ id: LIST_ID, name: 'All Subscribers', object: 'people', system_key: 'subs' });
    await open('edit');
    expect(deletes()).toEqual([]);
    const box = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      'input[placeholder="List name"]',
    );
    expect(box?.readOnly).toBe(true);
  });

  // F6:OUT-6. The rules are kept outside the form, so the leave question did not see them.
  describe('leaving with rules that are not saved', () => {
    const asked = () => (TestBed.inject(ConfirmDialogService) as any).choose;

    it('asks first when no name was typed, and names the rules', async () => {
      await open('new');
      form.rulesRoot.set(ottawa());
      expect(form.unsavedChanges.dirtyCount()).toBe(1);
      await form.canDeactivate();
      expect(asked()).toHaveBeenCalledTimes(1);
      expect(asked().mock.calls[0][0].message).toContain('(rules)');
    });

    it('shows the empty name box when the user chooses to save', async () => {
      await open('new');
      form.goto(3);
      form.rulesRoot.set(ottawa());
      asked().mockResolvedValue('save');
      expect(await form.canDeactivate()).toBe(false);
      await settle();
      expect(form.step()).toBe(4);
      expect(pageText()).toContain('Give the list a name so you can find it later.');
      expect(lists.add).not.toHaveBeenCalled();
    });

    it('does not ask before there is a rule, after the list was saved, or for a stored list', async () => {
      await open('new');
      expect(await form.canDeactivate()).toBe(true);
      form.goto(4);
      await settle();
      await typeName('Ottawa people');
      form.rulesRoot.set(ottawa());
      expect(await form.save(() => undefined, true)).toBe(true);
      expect(await form.canDeactivate()).toBe(true);
      expect(asked()).not.toHaveBeenCalled();
    });

    it('does not ask when a stored list was only opened', async () => {
      lists.getById.mockResolvedValue({
        id: LIST_ID,
        name: 'Old',
        object: 'people',
        is_dynamic: true,
        definition: { advancedFilterModel: ottawa() },
      });
      await open('edit');
      expect(await form.canDeactivate()).toBe(true);
      expect(asked()).not.toHaveBeenCalled();
    });
  });

  // P2:FE-2, F6:OUT-7. Reading the value of a failed request throws, and that stopped the page.
  describe('when the matching people cannot be counted', () => {
    it('says so, keeps every step usable, and counts again at the next step', async () => {
      await open('new');
      persons.getAll.mockRejectedValue(new Error('statement timeout'));
      form.rulesRoot.set(ottawa());
      form.goto(3);
      await counted();
      expect(pageText()).toContain('We couldn’t count the matches');

      form.next();
      await settle();
      expect(fixture.nativeElement.querySelector('input[placeholder="List name"]')).not.toBeNull();
      await counted();
      expect(pageText()).toContain('We couldn’t count the matches');
      expect(button(/Create static list/)?.textContent?.trim()).toBe('Create static list');

      persons.getAll.mockResolvedValue({ rows: [], count: 12 });
      form.back();
      await counted();
      expect(form.matchCount()).toBe(12);
      expect(pageText()).toContain('12 matches');
    });

    // P2:FE-4. The grid and the count share one service, and a closing grid used to cancel both.
    it('keeps the count that is running when the preview grid is closed', async () => {
      await open('new');
      const running: ((answer: { rows: []; count: number }) => void)[] = [];
      persons.getAll.mockImplementation(({ limit }: { limit?: number }) =>
        limit === 1 ? new Promise((resolve) => running.push(resolve)) : Promise.resolve({ rows: [], count: 0 }),
      );
      form.rulesRoot.set(ottawa());
      form.goto(4);
      await vi.waitFor(() => expect(running).toHaveLength(1), { timeout: 3000 });
      form.back();
      await settle();
      expect(persons.abort).not.toHaveBeenCalled();
      running[0]?.({ rows: [], count: 12 });
      await counted();
      expect(form.matchCount()).toBe(12);
      form.next();
      await settle();
      expect(button(/Create static list/)?.textContent).toContain('snapshot 12');
    });
  });
});
