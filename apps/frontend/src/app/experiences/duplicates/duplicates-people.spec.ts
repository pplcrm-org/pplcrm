import { MEMBER_NUMBER, PAID, provideCustomFields, setCustomFields, SHIRT } from '@frontend/testing/custom-fields';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { DuplicatesService } from './services/duplicates-service';
import { PeopleDuplicatesComponent } from './duplicates-people';

const person1 = {
  id: 'p1',
  first_name: 'John',
  last_name: 'Doe',
  email: 'john@example.com',
  mobile: null,
  any_electoral_area: null,
  tags: [],
  created_at: '2024-01-01T00:00:00Z',
};

const person2 = {
  id: 'p2',
  first_name: 'Johnny',
  last_name: 'Doe',
  email: 'john@example.com',
  mobile: null,
  any_electoral_area: null,
  tags: [],
  created_at: '2024-02-01T00:00:00Z',
};

describe('PeopleDuplicatesComponent', () => {
  let component: PeopleDuplicatesComponent;
  let fixture: ComponentFixture<PeopleDuplicatesComponent>;
  let mockPersonsSvc: any;
  let mockAlertSvc: any;
  let mockDialogSvc: any;
  let mockDuplicatesSvc: any;

  beforeEach(async () => {
    mockPersonsSvc = {
      getPotentialDuplicates: vi.fn().mockResolvedValue({
        groups: [{ reason: 'Same email', group_key: 'gk1', persons: [person1, person2] }],
        total: 1,
      }),
      mergePersons: vi.fn().mockResolvedValue({ id: 'p1' }),
      mergeWarning: vi.fn().mockResolvedValue(null),
      triggerRefresh: vi.fn(),
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };

    mockDialogSvc = {
      confirm: vi.fn().mockResolvedValue(true),
    };

    mockDuplicatesSvc = {
      getSweepInfo: vi.fn().mockResolvedValue({ lastSweepAt: null, queueCount: 1 }),
      countQueue: vi.fn().mockResolvedValue(1),
      dismissGroups: vi.fn().mockResolvedValue(undefined),
      restoreGroups: vi.fn().mockResolvedValue(undefined),
    };

    await TestBed.configureTestingModule({
      imports: [PeopleDuplicatesComponent],
      providers: [
        provideCustomFields(),
        provideRouter([]),
        { provide: DuplicatesService, useValue: mockDuplicatesSvc },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PeopleDuplicatesComponent);
    component = fixture.componentInstance;
  });

  it('should load duplicate groups on init and pre-select target/source by earliest created_at', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockPersonsSvc.getPotentialDuplicates).toHaveBeenCalledWith({ page: 1, pageSize: 10 });
    expect(component.totalGroups()).toBe(1);
    expect(component.groups()).toHaveLength(1);

    const [group] = component.groups();
    expect(group?.reason).toBe('Same email');
    expect(group?.items).toEqual([person1, person2]);
    // person1 was created earlier, so it should be the pre-selected target (keep) and person2 the source (merge)
    expect(group?.selectedTargetId).toBe('p1');
    expect(group?.selectedSourceId).toBe('p2');
  });

  it('should say on the page that the duplicates could not be loaded', async () => {
    mockPersonsSvc.getPotentialDuplicates.mockRejectedValue(new Error('network error'));

    fixture.detectChanges();
    await fixture.whenStable();

    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('We couldn’t load the duplicates.');
    // The page says it, so there is no second message.
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    expect(component.isLoading()).toBe(false);
    expect(component.groups()).toEqual([]);
  });

  // Sweep frontend2-12: a failed load used to read "No duplicates waiting".
  it('should not claim there are no duplicates when the load failed, and should offer to try again', async () => {
    mockPersonsSvc.getPotentialDuplicates.mockRejectedValueOnce(new Error('network error'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('No duplicates waiting');
    const retry = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) =>
      b.textContent?.includes('Try again'),
    ) as HTMLButtonElement;
    retry.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.groups()).toHaveLength(1);
    expect(fixture.nativeElement.textContent).not.toContain('Try again');
  });

  // Sweep frontend2-6: resolving a group moves the later ones forward on the server.
  describe('with more groups than fit on one page', () => {
    let queue: string[];

    const pageOf = ({ page, pageSize }: { page: number; pageSize: number }) => ({
      groups: queue.slice((page - 1) * pageSize, page * pageSize).map((key) => ({
        reason: 'Same email',
        group_key: key,
        persons: [
          { ...person1, id: `${key}-a` },
          { ...person2, id: `${key}-b` },
        ],
      })),
      total: queue.length,
    });
    const shownKeys = () => component.groups().map((group) => group.groupKey);

    const start = async (count: number) => {
      queue = Array.from({ length: count }, (_, i) => `g${i + 1}`);
      mockPersonsSvc.getPotentialDuplicates.mockImplementation((opts: { page: number; pageSize: number }) =>
        Promise.resolve(pageOf(opts)),
      );
      mockDuplicatesSvc.dismissGroups.mockImplementation((keys: string[]) => {
        queue = queue.filter((k) => !keys.includes(k));
        return Promise.resolve();
      });
      fixture.detectChanges();
      await fixture.whenStable();
    };

    it('shows the remaining groups after some on the page are dismissed', async () => {
      await start(12);
      for (let i = 0; i < 5; i++) await component.dismissGroup(0);

      expect(shownKeys()).toEqual(['g6', 'g7', 'g8', 'g9', 'g10', 'g11', 'g12']);
    });

    it('skips no group when moving to the next page', async () => {
      await start(30);
      for (let i = 0; i < 5; i++) await component.dismissGroup(0);
      const seen = new Set([...shownKeys(), 'g1', 'g2', 'g3', 'g4', 'g5']);
      component.nextPage();
      await fixture.whenStable();
      for (const key of shownKeys()) seen.add(key);

      const first20 = Array.from({ length: 20 }, (_, i) => `g${i + 1}`);
      for (const key of first20) expect(seen).toContain(key);
      expect(seen.size).toBe(25);
    });

    it('steps back when the last group of the last page is resolved', async () => {
      await start(11);
      component.nextPage();
      await fixture.whenStable();
      expect(shownKeys()).toEqual(['g11']);

      await component.dismissGroup(0);

      expect(component.currentPage()).toBe(1);
      expect(shownKeys()).toHaveLength(10);
    });

    // Finding 5: the next pair moves to the place of the dismissed one, so a second click landed on it.
    it('ignores a second click until the first verdict is stored and the page is read again', async () => {
      await start(4);
      let finish: () => void = () => undefined;
      mockDuplicatesSvc.dismissGroups.mockImplementation(
        (keys: string[]) =>
          new Promise<void>((resolve) => {
            finish = () => {
              queue = queue.filter((k) => !keys.includes(k));
              resolve();
            };
          }),
      );
      const first = component.dismissGroup(0);
      await component.dismissGroup(0);
      await component.dismissGroup(1);
      finish();
      await first;

      expect(mockDuplicatesSvc.dismissGroups).toHaveBeenCalledTimes(1);
      expect(shownKeys()).toEqual(['g2', 'g3', 'g4']);
    });

    it('offers Undo after a verdict, which brings the pair back at its place', async () => {
      await start(4);
      const all = [...queue];
      mockDuplicatesSvc.restoreGroups.mockImplementation(() => {
        queue = all;
        return Promise.resolve();
      });
      await component.dismissGroup(1);
      expect(shownKeys()).toEqual(['g1', 'g3', 'g4']);

      const undo = mockAlertSvc.showSuccess.mock.calls[0][1];
      expect(undo.label).toBe('Undo');
      undo.run();

      await vi.waitFor(() => expect(shownKeys()).toEqual(['g1', 'g2', 'g3', 'g4']));
      expect(mockDuplicatesSvc.restoreGroups).toHaveBeenCalledWith(['g2']);
      expect(component.totalGroups()).toBe(4);
    });

    it('drops the failure message when the refresh after a dismissal can read the page', async () => {
      await start(30);
      let finish: () => void = () => undefined;
      mockDuplicatesSvc.dismissGroups.mockImplementation(
        (keys: string[]) =>
          new Promise<void>((resolve) => {
            finish = () => {
              queue = queue.filter((k) => !keys.includes(k));
              resolve();
            };
          }),
      );
      const dismissed = component.dismissGroup(0);
      mockPersonsSvc.getPotentialDuplicates.mockRejectedValueOnce(new Error('offline'));
      component.nextPage();
      await vi.waitFor(() => expect(component.loadFailed()).toBe(true));

      finish();
      await dismissed;

      expect(component.loadFailed()).toBe(false);
      expect(shownKeys()[0]).toBe('g12');
    });

    it('keeps the choices made on the other cards, without the full-page spinner', async () => {
      await start(12);
      component.selectRole(1, 'g2-b', 'target');
      component.selectRole(1, 'g2-a', 'source');

      const dismissed = component.dismissGroup(0);
      expect(component.isLoading()).toBe(false);
      await dismissed;

      const [group] = component.groups();
      expect(group).toMatchObject({ groupKey: 'g2', selectedTargetId: 'g2-b', selectedSourceId: 'g2-a' });
    });
  });

  it('should update selected target/source roles and clear conflicting selection', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    // Selecting p2 as target should clear it from being the source
    component.selectRole(0, 'p2', 'target');

    const [group] = component.groups();
    expect(group?.selectedTargetId).toBe('p2');
    expect(group?.selectedSourceId).toBeUndefined();
  });

  it('should merge the selected pair, show success, and remove the resolved group', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    await component.mergeGroup(0);

    expect(mockDialogSvc.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Confirm merge', variant: 'warning' }),
    );
    expect(mockPersonsSvc.mergePersons).toHaveBeenCalledWith('p1', 'p2');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Merged into "John Doe"');
    expect(component.groups()).toEqual([]);
    expect(component.totalGroups()).toBe(0);
  });

  // S7:UI-4: these pages stay in memory and reload only when they are told to.
  it('reloads the People, Households and Companies pages after a merge', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await component.mergeGroup(0);

    expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(HouseholdsService).refreshCount()).toBe(1);
    expect(TestBed.inject(CompaniesService).refreshCount()).toBe(1);
  });

  it('control: reloads no page when the merge fails', async () => {
    mockPersonsSvc.mergePersons.mockRejectedValue(new Error('refused'));
    fixture.detectChanges();
    await fixture.whenStable();
    await component.mergeGroup(0);

    expect(mockPersonsSvc.triggerRefresh).not.toHaveBeenCalled();
  });

  it('should not merge when the confirmation dialog is rejected', async () => {
    mockDialogSvc.confirm.mockResolvedValue(false);

    fixture.detectChanges();
    await fixture.whenStable();

    await component.mergeGroup(0);

    expect(mockPersonsSvc.mergePersons).not.toHaveBeenCalled();
    expect(component.groups()).toHaveLength(1);
  });

  it('should surface the merge failure message from the service', async () => {
    mockPersonsSvc.mergePersons.mockRejectedValue(new Error('Cannot merge: person is a team captain'));

    fixture.detectChanges();
    await fixture.whenStable();

    await component.mergeGroup(0);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Cannot merge: person is a team captain');
    expect(component.groups()).toHaveLength(1);
  });

  it('should advance and reload on nextPage while respecting totalPages bounds', async () => {
    mockPersonsSvc.getPotentialDuplicates.mockResolvedValue({
      groups: [{ reason: 'Same email', group_key: 'gk1', persons: [person1, person2] }],
      total: 25,
    });

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.totalPages()).toBe(3);
    component.nextPage();
    await fixture.whenStable();

    expect(component.currentPage()).toBe(2);
    expect(mockPersonsSvc.getPotentialDuplicates).toHaveBeenLastCalledWith({ page: 2, pageSize: 10 });

    component.prevPage();
    await fixture.whenStable();
    expect(component.currentPage()).toBe(1);
  });

  it('should resolve a display name for a given item id via getDisplayNameForId', () => {
    expect(component.getDisplayNameForId([person1, person2], 'p2')).toBe('Johnny Doe');
    expect(component.getDisplayNameForId([person1, person2], undefined)).toBe('');
  });
  // Merging two people who both hold a companion volunteer record revokes one person's access to
  // the canvassing and delivery apps. The dialog has to say so before the operator commits.
  describe('companion access warning', () => {
    it('adds the warning to the confirmation message for this pair', async () => {
      mockPersonsSvc.mergeWarning.mockResolvedValue('Merging takes away Johnny Doe’s companion access.');

      fixture.detectChanges();
      await fixture.whenStable();

      await component.mergeGroup(0);

      expect(mockPersonsSvc.mergeWarning).toHaveBeenCalledWith('p1', 'p2', {
        target: 'John Doe',
        source: 'Johnny Doe',
      });
      const [opts] = mockDialogSvc.confirm.mock.calls[0];
      expect(opts.message).toContain('permanently delete this duplicate person');
      expect(opts.message).toContain('Merging takes away Johnny Doe’s companion access.');
    });

    it('leaves the confirmation alone when this pair has no consequence to report', async () => {
      fixture.detectChanges();
      await fixture.whenStable();

      await component.mergeGroup(0);

      const [opts] = mockDialogSvc.confirm.mock.calls[0];
      expect(opts.message).toContain('permanently delete this duplicate person');
      expect(opts.message).not.toContain('companion');
    });
  });
});

// C2:ADMIN-4: the merge keeps only the kept person's value and deletes the other, so the page must name it.
describe('PeopleDuplicatesComponent: what the merge will do', () => {
  const alike = {
    first_name: 'Mia',
    middle_names: null,
    last_name: 'Osei',
    email: 'mia@example.com',
    email2: 'mia.work@example.com',
    mobile: '4165550100',
    home_phone: '4165550111',
    notes: 'Prefers evening calls',
    company_name: 'Acme',
    linkedin: null,
    household_id: '9',
    any_electoral_area: null,
    tags: [],
  };
  let page: HTMLElement;

  async function show(kept: Record<string, unknown>, removed: Record<string, unknown>): Promise<void> {
    const persons = [
      { ...alike, ...kept, id: '1', created_at: '2026-01-01T00:00:00Z' },
      { ...alike, ...removed, id: '2', created_at: '2026-02-01T00:00:00Z' },
    ];
    await TestBed.configureTestingModule({
      imports: [PeopleDuplicatesComponent],
      providers: [
        provideCustomFields(),
        provideRouter([]),
        {
          provide: DuplicatesService,
          useValue: { getSweepInfo: vi.fn().mockResolvedValue({ lastSweepAt: null, queueCount: 1 }) },
        },
        {
          provide: PersonsService,
          useValue: {
            getPotentialDuplicates: vi
              .fn()
              .mockResolvedValue({ groups: [{ reason: 'Same name', group_key: 'k', persons }], total: 1 }),
          },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
      ],
    }).compileComponents();
    setCustomFields([MEMBER_NUMBER, PAID, SHIRT]);
    const fixture = TestBed.createComponent(PeopleDuplicatesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    page = fixture.nativeElement as HTMLElement;
  }

  it('says that both agree when every compared value is the same', async () => {
    await show({}, { home_phone: '416-555-0111', notes: ' Prefers evening calls ' });
    expect(page.textContent).toContain('both records already agreed');
  });

  it.each([
    ['first_name', 'Maya', 'first name Maya'],
    ['last_name', 'Oseh', 'last name Oseh'],
    ['email2', 'old@example.com', 'secondary email old@example.com'],
    ['mobile', '4165559999', 'mobile 4165559999'],
    ['home_phone', '4165558888', 'home phone 4165558888'],
    ['notes', 'Wants a lawn sign.', 'notes'],
    ['company_name', 'Beta', 'company Beta'],
  ])('names a different %s, which the merge deletes', async (field, value, named) => {
    await show({}, { [field]: value });
    expect(page.textContent).not.toContain('already agreed');
    expect(page.textContent).toContain(`the duplicate’s ${named} will be deleted, not kept`);
  });

  // Finding 6: the merge keeps them in the second fields when those are free.
  it('says that a different email and mobile number are kept in the free second fields', async () => {
    await show(
      { email2: null, home_phone: null },
      { email: 'old@example.com', email2: null, mobile: '4165559999', home_phone: null },
    );
    expect(page.textContent).toContain(
      'email old@example.com kept as secondary email and mobile 4165559999 kept as home phone',
    );
    expect(page.textContent).not.toContain('will be deleted');
  });

  it('compares the custom fields, and names the value that the merge deletes or fills in', async () => {
    await show({ custom_fields: { '7': 12 } }, { custom_fields: { '7': 15, '9': 'M' } });
    expect(page.textContent).toContain('Shirt filled in from the duplicate');
    expect(page.textContent).toContain('the duplicate’s Member number 15 will be deleted, not kept');
    const labels = [...page.querySelectorAll('tbody th')].map((th) => th.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(['Member number', 'Shirt']));
    expect(labels).not.toContain('Paid');
  });

  it('names a value that fills in a blank one as kept', async () => {
    await show({ home_phone: null, notes: ' ', company_name: null }, {});
    expect(page.textContent).toContain('home phone, company and notes filled in from the duplicate');
    expect(page.textContent).toContain('nothing overwritten');
  });

  it('does not say that both agree when they live at different addresses', async () => {
    await show({}, { household_id: '10' });
    expect(page.textContent).not.toContain('already agreed');
  });

  it('shows the values in the comparison table', async () => {
    await show({}, { home_phone: '4165558888', notes: 'Wants a lawn sign.', email2: null, company_name: 'Beta' });
    const cells = [...page.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent?.trim()),
    );
    expect(cells).toContainEqual(['Secondary email', 'mia.work@example.com', '—']);
    expect(cells).toContainEqual(['Home phone', '4165550111', '4165558888']);
    expect(cells).toContainEqual(['Company', 'Acme', 'Beta']);
    expect(cells).toContainEqual(['Notes', 'Prefers evening calls', 'Wants a lawn sign.']);
  });

  it('opens each of the two records, and shows no internal number', async () => {
    await show({}, { first_name: 'Maya' });
    const links = [...page.querySelectorAll('thead a')];
    expect(links.map((a) => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([
      ['Mia Osei', '/people/1'],
      ['Maya Osei', '/people/2'],
    ]);
    expect(page.textContent).not.toMatch(/\bID\b/);
  });
});
