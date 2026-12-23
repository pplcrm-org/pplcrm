import { signal } from '@angular/core';
import { UndoManager } from '../undo-redo-mgr';
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('UndoManager', () => {
  let undoMgr: UndoManager;
  let mockGrid: any;
  let mockStore: any;
  let mockGridSvc: any;

  beforeEach(() => {
    undoMgr = new UndoManager();

    mockStore = {
      rows: signal<any[]>([]),
      selectedIdSet: signal<Set<string>>(new Set()),
      filterValues: signal<Record<string, any>>({}),
      sorting: signal<any[]>([]),
      pageIndex: signal<number>(0),
      pageSize: signal<number>(25),
    };

    mockGridSvc = {
      update: vi.fn().mockResolvedValue({}),
    };

    mockGrid = {
      store: mockStore,
      gridSvc: mockGridSvc,
      startIndex: vi.fn().mockReturnValue(0),
      endIndex: vi.fn().mockReturnValue(25),
      updateTableWindow: vi.fn(),
      refresh: vi.fn().mockResolvedValue(undefined),
      alertSvc: {
        showSuccess: vi.fn(),
        showError: vi.fn(),
      },
    };

    undoMgr.initialize(mockGrid);
  });

  it('should initialize with empty stacks and correct signal defaults', () => {
    expect(undoMgr.canUndo()).toBe(false);
    expect(undoMgr.canRedo()).toBe(false);
    expect(undoMgr.getUndoSize()).toBe(0);
    expect(undoMgr.getRedoSize()).toBe(0);
  });

  it('should push snapshot to undo stack and update sizes', () => {
    const snap = {
      rows: [{ id: '1', name: 'John' }],
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
    };
    undoMgr.pushUndo(snap);

    expect(undoMgr.canUndo()).toBe(true);
    expect(undoMgr.canRedo()).toBe(false);
    expect(undoMgr.getUndoSize()).toBe(1);
    expect(undoMgr.getRedoSize()).toBe(0);
  });

  it('should cap undo stack at 50 elements', () => {
    for (let i = 0; i < 55; i++) {
      undoMgr.pushUndo({
        rows: [{ id: '1', name: `Name ${i}` }],
        selectedIdSet: new Set<string>(),
        filterValues: {},
        sorting: [],
        pageIndex: 0,
        pageSize: 25,
      });
    }

    expect(undoMgr.getUndoSize()).toBe(50);
  });

  it('should restore previous state and call gridSvc.update on undo (fallback diff path)', async () => {
    // Initial state
    mockStore.rows.set([{ id: '1', name: 'John' }]);

    // Push initial snapshot without editMeta
    const originalSnap = {
      rows: [{ id: '1', name: 'John' }],
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
    };
    undoMgr.pushUndo(originalSnap);

    // Edit state
    mockStore.rows.set([{ id: '1', name: 'Johnny' }]);

    // Undo should restore original rows and update backend
    await undoMgr.undo();

    expect(mockGridSvc.update).toHaveBeenCalledWith('1', { name: 'John' });
    expect(mockStore.rows()).toEqual([{ id: '1', name: 'John' }]);
    expect(undoMgr.canUndo()).toBe(false);
    expect(undoMgr.canRedo()).toBe(true);
    expect(undoMgr.getRedoSize()).toBe(1);
  });

  it('should restore previous state and call gridSvc.update on undo (editMeta path)', async () => {
    // Initial state
    mockStore.rows.set([{ id: '1', name: 'John' }]);

    // Push initial snapshot with editMeta
    const originalSnap = {
      rows: [{ id: '1', name: 'John' }],
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
      editMeta: {
        id: '1',
        field: 'name',
        prevValue: 'John',
        newValue: 'Johnny',
      },
    };
    undoMgr.pushUndo(originalSnap);

    // Edit state (e.g. page changed or data updated, simulate navigation/different page rows)
    mockStore.rows.set([{ id: '2', name: 'Alice' }]);

    // The edited row is no longer on screen: undo updates the backend and leaves the shown rows alone
    await undoMgr.undo();

    expect(mockGridSvc.update).toHaveBeenCalledWith('1', { name: 'John' });
    expect(mockStore.rows()).toEqual([{ id: '2', name: 'Alice' }]);
  });

  // frontend-b-10 (REVIEW10 N-13): undo put back the rows, filters, sort, page and selection of the
  // moment of the edit, under a search box that still held the later search.
  describe('undo and redo of a cell edit after the grid moved on', () => {
    const editMeta = { id: '1', field: 'name', prevValue: 'John', newValue: 'Johnny' };

    beforeEach(() => {
      undoMgr.pushUndo({
        rows: [{ id: '1', name: 'John', city: 'Ottawa' }],
        selectedIdSet: new Set(['1']),
        filterValues: { city: 'Ottawa' },
        sorting: [{ id: 'name', desc: false }],
        pageIndex: 0,
        pageSize: 25,
        editMeta,
      });
      mockStore.selectedIdSet.set(new Set(['7']));
      mockStore.filterValues.set({ city: 'Toronto' });
      mockStore.sorting.set([{ id: 'city', desc: true }]);
      mockStore.pageIndex.set(2);
      mockStore.pageSize.set(50);
    });

    function expectViewUnchanged(): void {
      expect(mockStore.selectedIdSet()).toEqual(new Set(['7']));
      expect(mockStore.filterValues()).toEqual({ city: 'Toronto' });
      expect(mockStore.sorting()).toEqual([{ id: 'city', desc: true }]);
      expect(mockStore.pageIndex()).toBe(2);
      expect(mockStore.pageSize()).toBe(50);
    }

    it('keeps the view and reloads the page when the edited row is not shown', async () => {
      const shown = [{ id: '7', name: 'Alice', city: 'Toronto' }];
      mockStore.rows.set(shown);

      await undoMgr.undo();
      expect(mockGridSvc.update).toHaveBeenLastCalledWith('1', { name: 'John' });
      expect(mockStore.rows()).toEqual(shown);
      expectViewUnchanged();
      expect(mockGrid.refresh).toHaveBeenCalledTimes(1);

      await undoMgr.redo();
      expect(mockGridSvc.update).toHaveBeenLastCalledWith('1', { name: 'Johnny' });
      expect(mockStore.rows()).toEqual(shown);
      expectViewUnchanged();
      expect(mockGrid.refresh).toHaveBeenCalledTimes(2);
    });

    it('changes only the edited cell when its row is shown', async () => {
      mockStore.rows.set([
        { id: '7', name: 'Alice', city: 'Toronto' },
        { id: '1', name: 'Johnny', city: 'Moved to Toronto' },
      ]);

      await undoMgr.undo();
      expect(mockStore.rows()).toEqual([
        { id: '7', name: 'Alice', city: 'Toronto' },
        { id: '1', name: 'John', city: 'Moved to Toronto' },
      ]);
    });

    it('does not reload when the server refuses the undo', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockGridSvc.update.mockRejectedValueOnce(new Error());

      await undoMgr.undo();
      expect(mockGrid.refresh).not.toHaveBeenCalled();
      expectViewUnchanged();
    });
  });

  // frontend-b-3: update() ignores tags, so undo of a tag edit saved nothing.
  it.each(['tag', 'issue'] as const)('undo and redo of a %s edit detach and attach it', async (tagType) => {
    mockGridSvc.attachTag = vi.fn().mockResolvedValue({});
    mockGridSvc.detachTag = vi.fn().mockResolvedValueOnce(false).mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    undoMgr.pushUndo({
      rows: [],
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
      editMeta: { id: '1', field: 'labels', prevValue: ['a'], newValue: ['a', 'b'], tagType },
    });
    mockStore.rows.set([{ id: '1', labels: ['a', 'b'] }]);

    // An answer of false is a refusal: nothing changes and the step can be tried again.
    await undoMgr.undo();
    expect(mockStore.rows()).toEqual([{ id: '1', labels: ['a', 'b'] }]);
    expect(undoMgr.canUndo()).toBe(true);

    await undoMgr.undo();
    expect(mockGridSvc.detachTag).toHaveBeenLastCalledWith('1', 'b', tagType);
    expect(mockStore.rows()).toEqual([{ id: '1', labels: ['a'] }]);

    await undoMgr.redo();
    expect(mockGridSvc.attachTag).toHaveBeenCalledExactlyOnceWith('1', 'b', tagType);
    expect(mockStore.rows()).toEqual([{ id: '1', labels: ['a', 'b'] }]);
    expect(mockGridSvc.update).not.toHaveBeenCalled();
  });

  it('should re-apply change and call gridSvc.update on redo', async () => {
    // Initial state
    mockStore.rows.set([{ id: '1', name: 'John' }]);

    const originalSnap = {
      rows: [{ id: '1', name: 'John' }],
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
      editMeta: {
        id: '1',
        field: 'name',
        prevValue: 'John',
        newValue: 'Johnny',
      },
    };
    undoMgr.pushUndo(originalSnap);

    // Edit state
    mockStore.rows.set([{ id: '1', name: 'Johnny' }]);

    // Perform Undo
    await undoMgr.undo();
    expect(mockStore.rows()).toEqual([{ id: '1', name: 'John' }]);
    mockGridSvc.update.mockClear();

    // Perform Redo
    await undoMgr.redo();
    expect(mockGridSvc.update).toHaveBeenCalledWith('1', { name: 'Johnny' });
    expect(mockStore.rows()).toEqual([{ id: '1', name: 'Johnny' }]);
    expect(undoMgr.canUndo()).toBe(true);
    expect(undoMgr.canRedo()).toBe(false);
  });

  it('should call triggerCellFlash on the grid if available during undo and redo', async () => {
    mockGrid.triggerCellFlash = vi.fn();

    // Initial state
    mockStore.rows.set([{ id: '1', name: 'John' }]);

    const originalSnap = {
      rows: [{ id: '1', name: 'John' }],
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
      editMeta: {
        id: '1',
        field: 'name',
        prevValue: 'John',
        newValue: 'Johnny',
      },
    };
    undoMgr.pushUndo(originalSnap);

    // Edit state
    mockStore.rows.set([{ id: '1', name: 'Johnny' }]);

    // Undo
    await undoMgr.undo();
    expect(mockGrid.triggerCellFlash).toHaveBeenCalledWith('1', 'name');
    mockGrid.triggerCellFlash.mockClear();

    // Redo
    await undoMgr.redo();
    expect(mockGrid.triggerCellFlash).toHaveBeenCalledWith('1', 'name');
  });

  describe('when the server update fails', () => {
    const blankState = {
      selectedIdSet: new Set<string>(),
      filterValues: {},
      sorting: [],
      pageIndex: 0,
      pageSize: 25,
    };
    const editMeta = { id: '1', field: 'name', prevValue: 'John', newValue: 'Johnny' };

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    it.each([
      ['with edit details', editMeta],
      ['from the row difference', undefined],
    ])('undo %s keeps the rows as they were and can be tried again', async (_name, meta) => {
      undoMgr.pushUndo({ ...blankState, rows: [{ id: '1', name: 'John' }], ...(meta ? { editMeta: meta } : {}) });
      mockStore.rows.set([{ id: '1', name: 'Johnny' }]);
      mockGridSvc.update.mockRejectedValueOnce(new Error());

      await undoMgr.undo();

      expect(mockStore.rows()).toEqual([{ id: '1', name: 'Johnny' }]);
      expect(undoMgr.canUndo()).toBe(true);
      expect(undoMgr.canRedo()).toBe(false);
      expect(mockGrid.alertSvc.showError).toHaveBeenCalledTimes(1);
      expect(mockGrid.alertSvc.showError).toHaveBeenCalledWith(
        'We couldn’t confirm the undo. Reload to check the saved values.',
      );

      await undoMgr.undo();
      expect(mockStore.rows()).toEqual([{ id: '1', name: 'John' }]);
      expect(undoMgr.canRedo()).toBe(true);
    });

    it('redo keeps the undone rows and can be tried again', async () => {
      undoMgr.pushUndo({ ...blankState, rows: [{ id: '1', name: 'John' }], editMeta });
      mockStore.rows.set([{ id: '1', name: 'Johnny' }]);
      await undoMgr.undo();
      mockGridSvc.update.mockRejectedValueOnce(new Error());

      await undoMgr.redo();

      expect(mockStore.rows()).toEqual([{ id: '1', name: 'John' }]);
      expect(undoMgr.canRedo()).toBe(true);
      expect(mockGrid.alertSvc.showError).toHaveBeenCalledWith(
        'We couldn’t confirm the redo. Reload to check the saved values.',
      );
    });
  });
});
