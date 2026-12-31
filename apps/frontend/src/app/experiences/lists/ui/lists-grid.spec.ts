import { provideCustomFields } from '@frontend/testing/custom-fields';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ListsGridComponent } from './lists-grid';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { CachedPageShownService } from '../../../routing/cached-page-shown.service';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { DATA_GRID_CONFIG } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { CAN_WRITE } from '@uxcommon/write-access';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { MAX_PAGE_SIZE } from '../../../../../../../libs/common/src';
import { writeControls } from '../../../testing/write-controls';

/**
 * The Definition column renders a stored rule set as a sentence, and a rule on the single-valued
 * electoral field is named with the active campaign's own word, so the grid needs the context.
 */
const mockCampaignContext = {
  ensureLoaded: vi.fn().mockResolvedValue(undefined),
  activeCampaignId: () => 'c1',
  activeCampaign: () => ({ id: 'c1', name: 'Office' }),
  isArchivedContext: () => false,
  seatLabel: () => 'Ward',
  seatLabelPlural: () => 'Wards',
  subdivisionLabel: () => 'Poll',
  subdivisionLabelPlural: () => 'Polls',
};

const canWrite = signal(true);

describe('ListsGridComponent', () => {
  let component: ListsGridComponent;
  let fixture: ComponentFixture<ListsGridComponent>;

  let mockRefreshSvc: any;
  let mockTagOptionsSvc: any;
  let refreshCount: ReturnType<typeof signal<number>>;

  beforeEach(async () => {
    canWrite.set(true);
    refreshCount = signal(0);

    mockRefreshSvc = {
      refreshCount,
    };

    // The grid and the counts sentence use the same service, as in the app. Without this mock the
    // real service fires a live tRPC query whose rejection can escape the test as a flaky
    // unhandled error.
    const mockListsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }),
      refreshCount: signal(0),
      abort: vi.fn(),
    };

    mockTagOptionsSvc = {
      getTagNames: vi.fn().mockResolvedValue(['tag1', 'tag2']),
    };

    await TestBed.configureTestingModule({
      imports: [ListsGridComponent],
      providers: [
        provideCustomFields(),
        provideRouter([]),
        { provide: CAN_WRITE, useValue: canWrite },

        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: DATA_GRID_CONFIG, useValue: { messages: { loadFailed: 'Failed to load' } } },
        { provide: ListsRefreshService, useValue: mockRefreshSvc },
        { provide: ListsService, useValue: mockListsSvc },
        { provide: TagOptionsService, useValue: mockTagOptionsSvc },
        { provide: CampaignContextService, useValue: mockCampaignContext },
      ],
    })
      .overrideComponent(ListsGridComponent, {
        set: { providers: [{ provide: AbstractAPIService, useExisting: ListsService }] },
      }) // Override component provider
      .compileComponents();

    fixture = TestBed.createComponent(ListsGridComponent);
    component = fixture.componentInstance;
  });

  it('shows a Viewer the lists without a control that changes something', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(writeControls(page)).toEqual(expect.arrayContaining(['New list']));

    canWrite.set(false);
    fixture.detectChanges();
    expect(writeControls(page)).toEqual([]);
  });

  it('renders the Type chip as Smart / Static', () => {
    const typeCol = component['col'].find((c) => c.field === 'is_dynamic');
    const renderer = typeCol?.cellRenderer as (params: any) => string;
    expect(renderer).toBeDefined();
    expect(renderer({ data: { is_dynamic: true }, value: true })).toContain('Smart');
    expect(renderer({ data: { is_dynamic: false }, value: false })).toContain('Static');
  });

  it('shows the Members count as a number for both smart and static lists', () => {
    const membersCol = component['col'].find((c) => c.field === 'list_size');
    const formatter = membersCol?.valueFormatter as (params: any) => any;
    expect(formatter).toBeDefined();

    // Smart lists persist members after refresh — show the real count, not N/A.
    expect(formatter({ data: { is_dynamic: true }, value: 10 })).toBe('10');
    // Static list
    expect(formatter({ data: { is_dynamic: false }, value: 42 })).toBe('42');
    expect(formatter({ data: {}, value: null })).toBe('0');
  });

  it('should call refresh when refreshCount signal increments', async () => {
    fixture.detectChanges();
    const grid = component['grid']();
    expect(grid).toBeDefined();

    const refreshSpy = vi.spyOn(grid!, 'refresh').mockResolvedValue();

    // Simulate a refresh trigger via the signal
    refreshCount.update((n) => n + 1);
    // Effect runs asynchronously; flush microtasks
    await fixture.whenStable();

    expect(refreshSpy).toHaveBeenCalled();
  });

  it('should not call refresh on initial render (refreshCount === 0)', async () => {
    fixture.detectChanges();
    const grid = component['grid']();
    expect(grid).toBeDefined();

    const refreshSpy = vi.spyOn(grid!, 'refresh').mockResolvedValue();

    // No trigger — refreshCount stays 0
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  // F6:OUT-12. The list page and the list form announce a change through different services.
  describe('the sentence with the number of lists', () => {
    const answer = (total: number) => ({
      rows: Array.from({ length: total }, (_, i) => ({ id: String(i + 1), is_dynamic: true })),
      count: total,
    });
    let lists: {
      getAll: Mock<(options: { endRow?: number }) => Promise<unknown>>;
      refreshCount: ReturnType<typeof signal<number>>;
    };

    const settle = async () => {
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      fixture.detectChanges();
    };
    /** The sentence asks for the largest page there is; the grid asks for the page on screen. */
    const isCount = (options: { endRow?: number }) => options.endRow === MAX_PAGE_SIZE;
    const requests = () => {
      const all = lists.getAll.mock.calls.map(([options]) => isCount(options));
      return { counts: all.filter((count) => count).length, rows: all.filter((count) => !count).length };
    };

    beforeEach(async () => {
      lists = TestBed.inject(ListsService) as unknown as typeof lists;
      lists.getAll.mockResolvedValue(answer(3));
      await settle();
    });

    it('says nothing until the lists are read, and nothing when they could not be read', async () => {
      fixture.destroy();
      lists.getAll.mockRejectedValue(new Error('offline'));
      fixture = TestBed.createComponent(ListsGridComponent);
      component = fixture.componentInstance;
      expect(component['summarySentence']()).toBeNull();
      await settle();
      expect(component['summarySentence']()).toBeNull();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('No lists yet');
    });

    it('is counted once when the page opens', () => {
      expect(requests()).toEqual({ counts: 1, rows: 1 });
      expect(component['summarySentence']()).toMatch(/^3 lists/);
    });

    it('is counted once, with one request for the rows, when a list was saved before the page opened', async () => {
      fixture.destroy();
      refreshCount.set(1); // ListForm.save
      lists.getAll.mockClear();
      fixture = TestBed.createComponent(ListsGridComponent);
      await settle();
      expect(requests()).toEqual({ counts: 1, rows: 1 });
    });

    it('is counted again by "Try again" after the lists could not be loaded', async () => {
      fixture.destroy();
      lists.getAll.mockRejectedValue(new Error('offline'));
      fixture = TestBed.createComponent(ListsGridComponent);
      component = fixture.componentInstance;
      await settle();
      lists.getAll.mockResolvedValue(answer(3));
      const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
      buttons.find((button) => button.textContent?.trim() === 'Try again')?.click();
      await settle();
      expect(component['summarySentence']()).toMatch(/^3 lists/);
    });

    it('is counted again after a list was deleted on its own page, or saved in the form', async () => {
      lists.getAll.mockResolvedValue(answer(2));
      lists.refreshCount.update((n) => n + 1); // ListView.deleteList
      await settle();
      expect(component['summarySentence']()).toMatch(/^2 lists/);

      lists.getAll.mockResolvedValue(answer(4));
      refreshCount.update((n) => n + 1); // ListForm.save
      await settle();
      expect(component['summarySentence']()).toMatch(/^4 lists/);
      expect(requests()).toEqual({ counts: 3, rows: 3 });
    });

    // G8-2: a colleague's list, for example.
    it.each([false, true])('is counted again, once, when the page is shown again (saved here: %s)', async (here) => {
      lists.getAll.mockClear().mockResolvedValue(answer(4));
      TestBed.inject(CachedPageShownService).notify();
      if (here) refreshCount.update((n) => n + 1);
      await settle();
      expect(component['summarySentence']()).toMatch(/^4 lists/);
      expect(requests()).toEqual({ counts: 1, rows: 1 });
    });

    it('keeps the newest answer when an older one arrives later', async () => {
      let answerOlder: (value: unknown) => void = () => undefined;
      const older = new Promise((resolve) => (answerOlder = resolve));
      let counts = 0;
      lists.getAll.mockImplementation((options) =>
        isCount(options) && ++counts === 1 ? older : Promise.resolve(answer(2)),
      );
      lists.refreshCount.update((n) => n + 1);
      await settle();
      lists.refreshCount.update((n) => n + 1);
      await settle();
      answerOlder(answer(3));
      await settle();
      expect(component['summarySentence']()).toMatch(/^2 lists/);
    });
  });
});
