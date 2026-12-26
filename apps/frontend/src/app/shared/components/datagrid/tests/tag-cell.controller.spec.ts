import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { AbstractAPIService } from '@frontend/services/api/abstract-api.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TagCellController } from '../controllers/tag-cell.controller';
import { DataGrid } from '../datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from '../datagrid.tokens';
import type { ColumnDef } from '../grid-defaults';
import { TagOptionsService } from '../services/tag-options.service';
import { NO_ADDRESS_PARAMS } from '../../../../testing/no-address-params';

const TAGS: ColumnDef = { field: 'tags', headerName: 'Tags', editable: true, tagColumn: true };
const ISSUES: ColumnDef = {
  field: 'topics',
  headerName: 'Issues',
  editable: true,
  tagColumn: true,
  cellRendererParams: { tagType: 'issue' },
};

describe('tag cells in the grid', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let grid: DataGrid<'persons', unknown>;
  let controller: TagCellController;
  let svc: any;
  let alerts: any;

  const row = () => grid.rows()[0] as Record<string, any>;
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  beforeEach(async () => {
    localStorage.clear();
    // The server's copy, so that a reload shows what was really saved.
    const saved: Record<string, string[]> = { tag: ['a'], issue: ['roads'] };
    svc = {
      refreshCount: signal(0),
      getAll: vi.fn(() =>
        Promise.resolve({ rows: [{ id: '1', name: 'Alice', tags: saved['tag'], topics: saved['issue'] }], count: 1 }),
      ),
      getTags: vi.fn((_id: string, type: string) => Promise.resolve(saved[type])),
      attachTag: vi.fn((_id: string, name: string, type: string) => {
        saved[type] = [...(saved[type] ?? []), name];
        return new Promise((resolve) => setTimeout(() => resolve({}), 0));
      }),
      detachTag: vi.fn((_id: string, name: string, type: string) => {
        saved[type] = (saved[type] ?? []).filter((tag) => tag !== name);
        return Promise.resolve({ removed: true });
      }),
      update: vi.fn().mockResolvedValue({}),
      abort: vi.fn(),
    };
    alerts = { showSuccess: vi.fn(), showError: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        { provide: AbstractAPIService, useValue: svc },
        { provide: AlertService, useValue: alerts },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        {
          provide: TagOptionsService,
          useValue: { getTagNames: vi.fn().mockResolvedValue([]), invalidate: vi.fn() },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', [{ field: 'name', headerName: 'Name', editable: true }, TAGS, ISSUES]);
    grid = fixture.componentInstance;
    controller = fixture.debugElement.injector.get(TagCellController);
    await flush();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // frontend-b-3: each edit stored two undo steps, and undo sent the tags to update(), which ignores them.
  it.each([
    ['tag', TAGS, 'tags', 'a'],
    ['issue', ISSUES, 'topics', 'roads'],
  ])('stores one undo step for an edited %s, and undo and redo save it', async (type, col, field, first) => {
    // The grid renders while the request runs, as it does in the browser.
    const saving = controller.persistTagSelection(row(), col, [first, 'b']);
    await flush();
    await saving;
    await flush();
    expect(svc.attachTag).toHaveBeenCalledExactlyOnceWith('1', 'b', type);
    expect(row()[field]).toEqual([first, 'b']);
    expect(grid.undoMgr.getUndoSize()).toBe(1);

    await grid.undoMgr.undo();
    await flush();
    expect(svc.detachTag).toHaveBeenCalledExactlyOnceWith('1', 'b', type);
    expect(row()[field]).toEqual([first]);

    svc.attachTag.mockClear();
    await grid.undoMgr.redo();
    await flush();
    expect(svc.attachTag).toHaveBeenCalledExactlyOnceWith('1', 'b', type);
    expect(row()[field]).toEqual([first, 'b']);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('undo leaves a tag that somebody else added in the meantime', async () => {
    await svc.attachTag('1', 'theirs', 'tag');
    await controller.persistTagSelection(row(), TAGS, ['a', 'b']);
    await flush();
    expect(row()['tags']).toEqual(['a', 'theirs', 'b']);

    await grid.undoMgr.undo();
    await flush();
    expect(svc.detachTag).toHaveBeenCalledExactlyOnceWith('1', 'b', 'tag');
    expect(row()['tags']).toEqual(['a', 'theirs']);
  });

  it('puts the tags back without an undo step or a saved flash when the edit fails', async () => {
    svc.attachTag.mockRejectedValue(new Error('offline'));

    await controller.persistTagSelection(row(), TAGS, ['a', 'b']);
    await flush();

    expect(row()['tags']).toEqual(['a']);
    expect(grid.undoMgr.getUndoSize()).toBe(0);
    expect(grid['flashedCells']().size).toBe(0);
    expect(alerts.showError).toHaveBeenCalledWith('We couldn’t update the tags. Try again.');
  });

  // frontend-b-7: the end of a slow save closed whichever cell was being edited by then.
  describe('closing the editor after a save', () => {
    let finishSave: () => void;

    beforeEach(() => {
      const save = new Promise<void>((resolve) => (finishSave = resolve));
      svc.attachTag.mockReturnValue(save);
      svc.update.mockReturnValue(save);
    });

    const commits: [string, () => Promise<void>][] = [
      [
        'tags',
        () => {
          grid['editingValue'].set(['a', 'b']);
          return controller.commitTagColumn(row(), TAGS);
        },
      ],
      [
        'name',
        () => {
          grid['editingValue'].set('Alicia');
          return grid['commitEdit'](row(), { field: 'name', editable: true });
        },
      ],
    ];

    it.each(commits)('closes the %s editor when it is still the open one', async (field, commit) => {
      grid.editingCell.set({ id: '1', field });
      const saving = commit();
      finishSave();
      await saving;
      expect(grid.editingCell()).toBeNull();
    });

    it.each(commits)('leaves another cell open when a slow %s save finishes', async (field, commit) => {
      grid.editingCell.set({ id: '1', field });
      const saving = commit();
      grid.editingCell.set({ id: '2', field: 'name' });
      finishSave();
      await saving;
      expect(grid.editingCell()).toEqual({ id: '2', field: 'name' });
    });
  });
});
