import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { MANY_LISTS, answerWithManyLists } from '@frontend/testing/many-lists';

import { CanvassingService } from '../services/canvassing-service';
import { CutTurfsDialog } from './cut-turfs-dialog';

describe('CutTurfsDialog', () => {
  let component: CutTurfsDialog;
  let fixture: ComponentFixture<CutTurfsDialog>;
  let mockLists: { getAllWithCounts: ReturnType<typeof vi.fn> };
  let mockCanvassing: {
    cutTurfs: ReturnType<typeof vi.fn>;
    ensureUniverseList: ReturnType<typeof vi.fn>;
    previewCut: ReturnType<typeof vi.fn>;
    workspaceHasBoundaryMap: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    mockLists = {
      // The real shape lists.getAllWithCounts returns: the people_count /
      // household_count aggregates are already collapsed into list_size.
      getAllWithCounts: vi.fn().mockResolvedValue({
        rows: [
          { id: '1', name: 'All Subscribers', object: 'people', is_dynamic: true, list_size: 35 },
          { id: '2', name: 'Doors on Main', object: 'households', is_dynamic: false, list_size: 12 },
        ],
        count: 2,
      }),
    };

    mockCanvassing = {
      cutTurfs: vi.fn(),
      ensureUniverseList: vi.fn(),
      previewCut: vi.fn(),
      workspaceHasBoundaryMap: vi.fn().mockResolvedValue(true),
    };

    await TestBed.configureTestingModule({
      imports: [CutTurfsDialog],
      providers: [
        provideRouter([]),
        { provide: ListsService, useValue: mockLists },
        { provide: CanvassingService, useValue: mockCanvassing },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CutTurfsDialog);
    component = fixture.componentInstance;
  });

  describe('the three-step wizard', () => {
    const enginePreview = {
      doors: 12,
      unplaced: 0,
      turfCount: 2,
      avgDoorsPerTurf: 6,
      bounded: true,
      already_in_turf: 0,
    };

    async function previewText(preview: Record<string, unknown>): Promise<string> {
      mockCanvassing.previewCut.mockResolvedValue({ ...enginePreview, ...preview });
      component['chooseMode']('canvass');
      component['choosePreset']('everyone');
      await component['continueToSize']();
      fixture.detectChanges();
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    }

    it('says how many doors are left out because a turf already has them', async () => {
      expect(await previewText({ already_in_turf: 40 })).toContain(
        '40 more doors are left out, because they are already in a turf',
      );
    });

    it('says that everything is covered, instead of that nobody has an address', async () => {
      const text = await previewText({ doors: 0, turfCount: 0, already_in_turf: 40 });
      expect(text).toContain('All 40 located doors here are already in a turf');
      expect(text).not.toContain('None of these people has');
    });

    it('hands the result of the cut to the page, and nothing when it is cancelled', async () => {
      const emitted: unknown[] = [];
      component.done.subscribe((result) => emitted.push(result));
      const result = { created: 2, unplaced: 0, already_in_turf: 5 };
      mockCanvassing.cutTurfs.mockResolvedValue(result);
      await component['cut']();
      component['cancel']();
      expect(emitted).toEqual([result, null]);
    });

    it('choosing GOTV pre-selects the All supporters universe, still changeable', () => {
      component['chooseMode']('gotv');

      expect(component['step']()).toBe(2);
      expect(component['universeChoice']()).toBe('supporters');
    });

    it('a list-backed preset resolves through ensureUniverseList and previews that list', async () => {
      mockCanvassing.ensureUniverseList.mockResolvedValue({ list_id: '9', name: 'All supporters', reused: false });
      mockCanvassing.previewCut.mockResolvedValue(enginePreview);
      component['chooseMode']('gotv');

      await component['continueToSize']();

      expect(mockCanvassing.ensureUniverseList).toHaveBeenCalledWith({ preset: 'supporters', days: undefined });
      expect(component['step']()).toBe(3);
      expect(mockCanvassing.previewCut).toHaveBeenCalledWith({ list_id: '9', doors_per_turf: 40, mode: 'gotv' });
    });

    it('the not-recent preset carries its day window', async () => {
      mockCanvassing.ensureUniverseList.mockResolvedValue({
        list_id: '9',
        name: 'Not canvassed in 14 days',
        reused: true,
      });
      mockCanvassing.previewCut.mockResolvedValue(enginePreview);
      component['chooseMode']('canvass');
      component['choosePreset']('not_recent');
      component['notRecentDays'].set(14);

      await component['continueToSize']();

      expect(mockCanvassing.ensureUniverseList).toHaveBeenCalledWith({ preset: 'not_recent', days: 14 });
    });

    it('Everyone is not a list: no ensure call, and the preview asks with list_id null', async () => {
      mockCanvassing.previewCut.mockResolvedValue(enginePreview);
      component['chooseMode']('canvass');
      component['choosePreset']('everyone');

      await component['continueToSize']();

      expect(mockCanvassing.ensureUniverseList).not.toHaveBeenCalled();
      expect(mockCanvassing.previewCut).toHaveBeenCalledWith({ list_id: null, doors_per_turf: 40, mode: 'canvass' });
    });

    it('a delivery cut skips list resolution: the pool is the universe, the purpose rides along', async () => {
      mockCanvassing.previewCut.mockResolvedValue(enginePreview);
      mockCanvassing.cutTurfs.mockResolvedValue({ created: 1, unplaced: 0, already_in_turf: 0 });
      component['chooseMode']('delivery');
      expect(component['travel']()).toBe('drive');
      component['choosePurpose']('yard_sign');

      await component['continueToSize']();

      expect(mockCanvassing.ensureUniverseList).not.toHaveBeenCalled();
      expect(component['step']()).toBe(3);
      expect(mockCanvassing.previewCut).toHaveBeenCalledWith({
        list_id: null,
        doors_per_turf: 40,
        mode: 'delivery',
        delivery_purpose: 'yard_sign',
      });

      await component['cut']();
      expect(mockCanvassing.cutTurfs).toHaveBeenCalledWith({
        list_id: null,
        doors_per_turf: 40,
        mode: 'delivery',
        travel: 'drive',
        delivery_purpose: 'yard_sign',
      });
    });

    it('cutting sends the chosen mode and travel with the resolved universe', async () => {
      mockCanvassing.cutTurfs.mockResolvedValue({ created: 2, unplaced: 0, already_in_turf: 0 });
      component['mode'].set('gotv');
      component['travel'].set('drive');
      component['resolvedListId'].set('9');

      await component['cut']();

      expect(mockCanvassing.cutTurfs).toHaveBeenCalledWith({
        list_id: '9',
        doors_per_turf: 40,
        mode: 'gotv',
        travel: 'drive',
      });
    });

    // frontend2-10: the select was built again and showed the first list, while the dialog kept the third.
    describe('the list select, when it is shown again', () => {
      async function selectWithThreeLists(): Promise<() => HTMLSelectElement> {
        const rows = ['1', '2', '3'].map((id) => ({ id, name: `List ${id}`, object: 'people', list_size: 1 }));
        mockLists.getAllWithCounts.mockResolvedValue({ rows, count: rows.length });
        mockCanvassing.previewCut.mockResolvedValue(enginePreview);
        await component['loadUniverses']();
        component['chooseMode']('canvass');
        component['chooseList']();
        fixture.detectChanges();
        return () => {
          fixture.detectChanges();
          const select = (fixture.nativeElement as HTMLElement).querySelector('select');
          if (!select) throw new Error('expected the list select');
          return select;
        };
      }

      it('still shows the chosen list after Back, and after a preset was tried', async () => {
        const select = await selectWithThreeLists();
        expect(select().value).toBe('');
        select().value = '3';
        select().dispatchEvent(new Event('change'));

        await component['continueToSize']();
        fixture.detectChanges();
        component['back']();
        expect(select().value).toBe('3');

        component['choosePreset']('everyone');
        fixture.detectChanges();
        component['chooseList']();
        expect(select().value).toBe('3');
      });

      it('shows no list while none is chosen', async () => {
        const select = await selectWithThreeLists();
        component['choosePreset']('everyone');
        fixture.detectChanges();
        component['chooseList']();
        expect(select().value).toBe('');
      });
    });

    it('a failed universe resolve stays on step 2 and reports the error', async () => {
      mockCanvassing.ensureUniverseList.mockRejectedValue(new Error('offline'));
      component['chooseMode']('canvass');
      component['choosePreset']('untouched');

      await component['continueToSize']();

      expect(component['step']()).toBe(2);
      expect(mockCanvassing.previewCut).not.toHaveBeenCalled();
    });
  });

  it('reads the member count from list_size for both people and household lists', async () => {
    await component['loadUniverses']();

    expect(component['universes']()).toEqual([
      { id: '1', name: 'All Subscribers', count: 35, is_dynamic: true },
      { id: '2', name: 'Doors on Main', count: 12, is_dynamic: false },
    ]);
  });

  describe('whether the workspace has a boundary map', () => {
    it('records that there is none, so the dialog can say what happens instead', async () => {
      mockCanvassing.workspaceHasBoundaryMap.mockResolvedValue(false);

      await component['loadBoundaryState']();

      expect(component['hasBoundaryMap']()).toBe(false);
    });

    it('records that there is one', async () => {
      await component['loadBoundaryState']();

      expect(component['hasBoundaryMap']()).toBe(true);
    });

    it('leaves the answer unknown when the read fails, rather than claiming there is no map', async () => {
      mockCanvassing.workspaceHasBoundaryMap.mockRejectedValue(new Error('offline'));

      await component['loadBoundaryState']();

      expect(component['hasBoundaryMap']()).toBeNull();
    });
  });

  describe('what the preview promises about boundary lines', () => {
    const enginePreview = { doors: 12, unplaced: 0, turfCount: 2, avgDoorsPerTurf: 6, already_in_turf: 0 };

    /**
     * Render the preview with the server's per-cut `bounded` answer and the workspace map
     * state pinned. The copy must follow `bounded` — whether any map EXISTS proves nothing
     * about whether one applies to this campaign's office.
     */
    async function renderedText(opts: { bounded: boolean; hasMap: boolean | null }): Promise<string> {
      if (opts.hasMap == null) mockCanvassing.workspaceHasBoundaryMap.mockRejectedValue(new Error('offline'));
      else mockCanvassing.workspaceHasBoundaryMap.mockResolvedValue(opts.hasMap);
      mockCanvassing.previewCut.mockResolvedValue({ ...enginePreview, bounded: opts.bounded });
      component['hasBoundaryMap'].set(opts.hasMap);
      // The preview only renders on the wizard's last step, with a resolved universe.
      component['resolvedListId'].set('2');
      component['step'].set(3);
      await component['refreshPreview']();
      fixture.detectChanges();
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    }

    it('promises that a turf never crosses a boundary line only when THIS cut resolved a map', async () => {
      const text = await renderedText({ bounded: true, hasMap: true });

      expect(text).toContain('never crosses a boundary line');
    });

    it('gives the possible reasons when maps exist but the cut is unbounded', async () => {
      const text = await renderedText({ bounded: false, hasMap: true });

      expect(text).toContain('does not apply to this campaign');
      expect(text).toContain('none of these doors is in one of its areas');
      expect(text).toContain('have not been matched to it yet');
      expect(text).not.toContain('never crosses a boundary line');
    });

    it('keeps the plain no-map wording when the workspace holds no maps at all', async () => {
      const text = await renderedText({ bounded: false, hasMap: false });

      expect(text).toContain('with no boundary map');
      expect(text).not.toContain('never crosses a boundary line');
      expect(text).not.toContain('does not apply to this campaign');
    });

    it('claims neither story it cannot prove when the workspace map read failed', async () => {
      const text = await renderedText({ bounded: false, hasMap: null });

      expect(text).not.toContain('never crosses a boundary line');
      expect(text).not.toContain('does not apply to this campaign');
    });
  });

  // P1:FE-4. The pickers asked for the first 100 or 200 lists, and the others could not be chosen.
  it('offers every list of the workspace', async () => {
    const lists = mockLists as { getAllWithCounts: ReturnType<typeof vi.fn<typeof answerWithManyLists>> };
    lists.getAllWithCounts.mockImplementation(answerWithManyLists);
    await component['loadUniverses']();
    expect(component['universes']()).toHaveLength(MANY_LISTS);
  });

  describe('answers that arrive out of order, and a cut that is still running', () => {
    const preview = (turfCount: number) => ({
      doors: 1200,
      unplaced: 0,
      turfCount,
      avgDoorsPerTurf: 0,
      bounded: true,
      already_in_turf: 0,
    });

    function button(label: string): HTMLButtonElement | undefined {
      const all = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button');
      return [...all].find((b) => b.textContent?.trim().startsWith(label));
    }

    async function openSizeStep(): Promise<void> {
      mockCanvassing.previewCut.mockResolvedValue(preview(30));
      component['chooseMode']('canvass');
      component['choosePreset']('everyone');
      await component['continueToSize']();
      fixture.detectChanges();
    }

    // F2:OPS-12: the slower answer for the size chosen first replaced the one on screen.
    it('previews the size chosen last, and offers no cut until its preview is there', async () => {
      await openSizeStep();
      expect(button('Cut 30 turfs')?.disabled).toBe(false);
      let answerFirst: (value: unknown) => void = () => undefined;
      let answerLast: (value: unknown) => void = () => undefined;
      mockCanvassing.previewCut
        .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
        .mockReturnValueOnce(new Promise((resolve) => (answerLast = resolve)));
      const [first, , last] = component['presets'];
      component['setDoors'](first);
      component['setDoors'](last);
      fixture.detectChanges();
      expect(button('Cut')?.disabled).toBe(true);

      answerLast(preview(20));
      await fixture.whenStable();
      answerFirst(preview(40));
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component['doorsPerTurf']()).toBe(last);
      expect(component['preview']()?.turfCount).toBe(20);
      expect(button('Cut 20 turfs')?.disabled).toBe(false);
    });

    // F2:OPS-12: a failed preview of an earlier size removed the good one and showed an error.
    it('ignores the failure of a preview that a later size replaced', async () => {
      await openSizeStep();
      let fail: (reason: Error) => void = () => undefined;
      mockCanvassing.previewCut.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
      mockCanvassing.previewCut.mockResolvedValueOnce(preview(20));
      component['setDoors'](component['presets'][0]);
      await component['refreshPreview']();
      fail(new Error('offline'));
      await fixture.whenStable();
      expect(component['preview']()?.turfCount).toBe(20);
      expect(TestBed.inject(AlertService).showError).not.toHaveBeenCalled();
    });

    // F2:OPS-12: the answer also moved the reader forward again after Back.
    it('stays on the step the reader went back to while the doors were being worked out', async () => {
      let answer: (value: unknown) => void = () => undefined;
      mockCanvassing.ensureUniverseList.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      component['chooseMode']('canvass');
      component['choosePreset']('supporters');
      const running = component['continueToSize']();
      component['back']();
      answer({ list_id: '9', name: 'All supporters', reused: false });
      await running;
      expect(component['step']()).toBe(1);
      expect(mockCanvassing.previewCut).not.toHaveBeenCalled();
      expect(component['resolving']()).toBe(false);
    });

    // F2:OPS-11
    it('cannot go back or change the size while the turfs are being cut', async () => {
      await openSizeStep();
      mockCanvassing.cutTurfs.mockReturnValue(new Promise(() => undefined));
      void component['cut']();
      fixture.detectChanges();
      expect(button('Back')?.disabled).toBe(true);
      const choices = [...(fixture.nativeElement as HTMLElement).querySelectorAll('input[type="radio"]')];
      expect(choices.length).toBeGreaterThan(0);
      expect(choices.every((choice) => choice.matches(':disabled'))).toBe(true);
      component['back']();
      expect(component['step']()).toBe(3);
    });

    // F2:OPS-11: closed during the request, the page was told nothing was cut.
    it('tells the page what was cut although the dialog was closed during the request', async () => {
      await openSizeStep();
      let finish: (value: unknown) => void = () => undefined;
      mockCanvassing.cutTurfs.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const told: unknown[] = [];
      component.done.subscribe((result) => told.push(result));
      const running = component['cut']();
      component['cancel']();
      expect(told).toEqual([]);
      const result = { created: 12, unplaced: 0, already_in_turf: 0 };
      finish(result);
      await running;
      expect(told).toEqual([result]);
    });

    it('is removed from the page when a cut fails after the dialog was closed', async () => {
      await openSizeStep();
      let fail: (reason: Error) => void = () => undefined;
      mockCanvassing.cutTurfs.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
      const told: unknown[] = [];
      component.done.subscribe((result) => told.push(result));
      const running = component['cut']();
      component['cancel']();
      fail(new Error('offline'));
      await running;
      expect(told).toEqual([null]);
      expect(TestBed.inject(AlertService).showError).toHaveBeenCalledWith('offline');
    });
  });
});
