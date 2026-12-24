import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EditingController } from '../controllers/editing.controller';
import { EditableCellDirective } from './editable-cell.directive';

type CellRef = { id: string; field: string };

@Component({
  imports: [EditableCellDirective],
  template: `<div [pcEditable]="config"><input /></div>`,
})
class Host {
  public readonly editingCell = signal<CellRef | null>({ id: '1', field: 'first_name' });
  public readonly config: any = {
    row: { id: '1', first_name: 'Ann' },
    col: { field: 'first_name', editable: true },
    coerce: (_col: unknown, raw: unknown) => raw,
    value: () => 'Anna',
    toId: (row: { id: string }) => row.id,
    getCellValue: (row: Record<string, unknown>, col: { field: string }) => row[col.field],
    setEditingValue: vi.fn(),
    setEditingCell: (cell: CellRef | null) => this.editingCell.set(cell),
    isEditingCell: () => this.editingCell()?.id === '1' && this.editingCell()?.field === 'first_name',
  };
}

// frontend-b-7: the end of a slow save closed whichever cell was being edited by then.
describe('EditableCellDirective: a save that takes a while', () => {
  let host: Host;
  let finishSave: (saved: boolean) => void;
  const editing = { commitSingleCell: vi.fn() };

  beforeEach(() => {
    editing.commitSingleCell.mockReset();
    editing.commitSingleCell.mockReturnValue(new Promise<boolean>((resolve) => (finishSave = resolve)));
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [{ provide: EditingController, useValue: editing }],
    });
    const fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(editing.commitSingleCell).toHaveBeenCalledTimes(1);
  });

  async function saveEnds(saved: boolean): Promise<void> {
    finishSave(saved);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it.each([true, false])('closes its own editor (saved: %s)', async (saved) => {
    await saveEnds(saved);
    expect(host.editingCell()).toBeNull();
  });

  it.each([true, false])('leaves the editor open that was opened meanwhile (saved: %s)', async (saved) => {
    host.editingCell.set({ id: '2', field: 'last_name' });
    await saveEnds(saved);
    expect(host.editingCell()).toEqual({ id: '2', field: 'last_name' });
  });
});

// frontend2-2: a click inside the open editor put the saved value back over the typed text.
describe('EditableCellDirective: a click in the cell', () => {
  function click(editingCell: CellRef | null): Host {
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [{ provide: EditingController, useValue: {} }],
    });
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.editingCell.set(editingCell);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('input').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return fixture.componentInstance;
  }

  it('leaves the text alone when the cell is already being edited', () => {
    const host = click({ id: '1', field: 'first_name' });
    expect(host.config.setEditingValue).not.toHaveBeenCalled();
  });

  it.each([null, { id: '2', field: 'first_name' }])('opens the editor with the saved value from %o', (from) => {
    const host = click(from);
    expect(host.config.setEditingValue).toHaveBeenCalledExactlyOnceWith('Ann');
    expect(host.editingCell()).toEqual({ id: '1', field: 'first_name' });
  });
});
