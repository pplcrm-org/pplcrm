import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { DuplicatesService } from './services/duplicates-service';
import { HouseholdDuplicatesComponent } from './duplicates-households';

const household1 = {
  id: 'h1',
  street_num: '10',
  street1: 'Pine St',
  apt: '',
  city: 'Seattle',
  state: 'WA',
  zip: '98101',
  country: 'USA',
  created_at: '2024-01-01T00:00:00Z',
};

const household2 = {
  id: 'h2',
  street_num: '10',
  street1: 'Pine St',
  apt: '',
  city: 'Seattle',
  state: 'WA',
  zip: '98101',
  country: 'USA',
  created_at: '2024-03-01T00:00:00Z',
};

describe('HouseholdDuplicatesComponent', () => {
  let component: HouseholdDuplicatesComponent;
  let fixture: ComponentFixture<HouseholdDuplicatesComponent>;
  let mockHouseholdsSvc: any;
  let mockAlertSvc: any;
  let mockDialogSvc: any;
  let mockDuplicatesSvc: any;

  beforeEach(async () => {
    mockHouseholdsSvc = {
      getPotentialDuplicates: vi.fn().mockResolvedValue({
        groups: [{ reason: 'Same address', group_key: 'gk1', households: [household1, household2] }],
        total: 1,
      }),
      mergeHouseholds: vi.fn().mockResolvedValue({ id: 'h1' }),
      triggerRefresh: vi.fn(),
    };

    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    mockDuplicatesSvc = {
      getSweepInfo: vi.fn().mockResolvedValue({ lastSweepAt: null, queueCount: 1 }),
      countQueue: vi.fn().mockResolvedValue(1),
      dismissGroups: vi.fn().mockResolvedValue(undefined),
      restoreGroups: vi.fn().mockResolvedValue(undefined),
    };

    await TestBed.configureTestingModule({
      imports: [HouseholdDuplicatesComponent],
      providers: [
        provideRouter([]),
        { provide: HouseholdsService, useValue: mockHouseholdsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: DuplicatesService, useValue: mockDuplicatesSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HouseholdDuplicatesComponent);
    component = fixture.componentInstance;
  });

  it('should load household duplicate groups on init', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockHouseholdsSvc.getPotentialDuplicates).toHaveBeenCalledWith({ page: 1, pageSize: 25 });
    expect(component.groups()).toHaveLength(1);
    const [group] = component.groups();
    expect(group?.items).toEqual([household1, household2]);
    expect(group?.selectedTargetId).toBe('h1');
    expect(group?.selectedSourceId).toBe('h2');
  });

  it('should build a readable display name from street and city/state', () => {
    expect(component.getDisplayNameForId([household1], 'h1')).toBe('10 Pine St in Seattle, WA');
  });

  it('names a household without an address in words, not by its internal number', () => {
    const bare = { id: 'h9', created_at: '2024-01-01T00:00:00Z' } as any;
    expect(component.getDisplayNameForId([bare], 'h9')).toBe('Household without an address');
  });

  it('should build the full comma-separated address for display', () => {
    expect(component.getFullAddress(household1)).toBe('10 Pine St, Seattle, WA, 98101, USA');
  });

  it('compares the two households field by field and says what the merge does', async () => {
    const persons = [
      { id: 'p1', first_name: 'Ana', last_name: 'Lee', email: null },
      { id: 'p2', first_name: null, last_name: null, email: 'sam@example.com' },
    ];
    mockHouseholdsSvc.getPotentialDuplicates.mockResolvedValue({
      groups: [
        {
          reason: 'Matching Address: "10 Pine St"',
          group_key: 'gk1',
          households: [household1, { ...household2, home_phone: '555-0100', persons }],
        },
      ],
      total: 1,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    const rows = [...page.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent?.trim()),
    );
    expect(rows).toContainEqual(['Home phone', '—', '555-0100']);
    expect(rows).toContainEqual(['Members', '—', 'Ana Lee\nsam@example.com']);
    expect(page.textContent).toContain('home phone filled in from the duplicate');
    expect(page.textContent).toContain('2 members move to it');
    expect(page.textContent).not.toMatch(/\bID\b/);
  });

  // S7:UI-4: these pages stay in memory and reload only when they are told to.
  it('reloads the Households and People pages after a merge', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await component.mergeGroup(0);

    expect(mockHouseholdsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(PersonsService).refreshCount()).toBe(1);
  });

  it('should merge the selected household pair and remove the group on success', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    await component.mergeGroup(0);

    expect(mockHouseholdsSvc.mergeHouseholds).toHaveBeenCalledWith('h1', 'h2');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Merged into "10 Pine St in Seattle, WA"');
    expect(component.groups()).toEqual([]);
  });

  describe('several pairs at once', () => {
    const pair = (key: string, removed: Record<string, unknown> = {}) => ({
      reason: 'Same address',
      group_key: key,
      households: [
        { ...household1, id: `${key}-a`, home_phone: '555-0100' },
        { ...household2, id: `${key}-b`, ...removed },
      ],
    });
    const text = (): string => fixture.nativeElement.textContent as string;
    const button = (label: string): HTMLButtonElement | undefined =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
        b.textContent?.includes(label),
      );

    async function show(groups: ReturnType<typeof pair>[]): Promise<void> {
      let queue = groups;
      mockHouseholdsSvc.getPotentialDuplicates.mockImplementation(() =>
        Promise.resolve({ groups: queue, total: queue.length }),
      );
      mockHouseholdsSvc.mergeHouseholds.mockImplementation((_target: string, source: string) => {
        if (source === 'bad-b') return Promise.reject(new Error('This household is locked.'));
        queue = queue.filter((g) => !g.households.some((h) => h.id === source));
        return Promise.resolve({ success: true });
      });
      mockDuplicatesSvc.dismissGroups.mockImplementation((keys: string[]) => {
        queue = queue.filter((g) => !keys.includes(g.group_key));
        return Promise.resolve();
      });
      mockAlertSvc.showWarn = vi.fn();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      (fixture.nativeElement.querySelector('pc-duplicate-bulk-bar input') as HTMLInputElement).click();
      fixture.detectChanges();
    }

    it('merges the selected pairs after a question that names the number', async () => {
      await show([pair('g1'), pair('g2'), pair('g3')]);
      button('Merge selected (3)')?.click();
      await vi.waitFor(() => expect(component.groups()).toEqual([]));

      const [question] = mockDialogSvc.confirm.mock.calls[0];
      expect(question.title).toBe('Merge 3 pairs?');
      expect(question.message).toContain('This cannot be undone.');
      expect(mockHouseholdsSvc.mergeHouseholds.mock.calls.map((c: string[]) => c.slice(0, 2))).toEqual([
        ['g1-a', 'g1-b'],
        ['g2-a', 'g2-b'],
        ['g3-a', 'g3-b'],
      ]);
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('3 pairs merged.');
    });

    it('says how many failed and keeps those in the list', async () => {
      await show([pair('g1'), pair('bad'), pair('g3')]);
      button('Merge selected (3)')?.click();
      await vi.waitFor(() => expect(mockAlertSvc.showWarn).toHaveBeenCalled());

      expect(mockAlertSvc.showWarn).toHaveBeenCalledWith('2 merged, 1 could not be merged. This household is locked.');
      await vi.waitFor(() => expect(component.groups().map((g) => g.groupKey)).toEqual(['bad']));
    });

    it('leaves out a pair whose merge would delete a value, and says so', async () => {
      await show([pair('g1'), pair('g2', { home_phone: '555-0199' })]);
      expect(text()).toContain('home phone 555-0199');
      expect(text()).toContain('1 of your selection can only be merged one by one');

      button('Merge selected (1)')?.click();
      await vi.waitFor(() => expect(component.groups().map((g) => g.groupKey)).toEqual(['g2']));
      expect(mockHouseholdsSvc.mergeHouseholds).toHaveBeenCalledTimes(1);
    });

    it('merges nothing when the question is cancelled', async () => {
      mockDialogSvc.confirm.mockResolvedValue(false);
      await show([pair('g1')]);
      button('Merge selected (1)')?.click();
      await fixture.whenStable();
      expect(mockHouseholdsSvc.mergeHouseholds).not.toHaveBeenCalled();
      expect(component.groups()).toHaveLength(1);
    });

    it('dismisses the selected pairs together, with one Undo for all', async () => {
      await show([pair('g1'), pair('g2')]);
      button('Not duplicates (2)')?.click();
      await vi.waitFor(() => expect(component.groups()).toEqual([]));

      expect(mockDuplicatesSvc.dismissGroups).toHaveBeenCalledWith(['g1', 'g2']);
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(
        '2 pairs marked as not duplicates.',
        expect.objectContaining({ label: 'Undo' }),
      );
    });
  });
});
