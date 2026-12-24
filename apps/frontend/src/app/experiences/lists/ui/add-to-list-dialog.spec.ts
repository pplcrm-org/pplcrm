import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListsService } from '../services/lists-service';
import { AddToListDialog } from './add-to-list-dialog';

const ROWS = [
  { id: '1', name: 'Door knockers', object: 'people', is_dynamic: false, list_size: 4 },
  { id: '2', name: 'Everyone in Ward 4', object: 'people', is_dynamic: true, list_size: 90 },
  { id: '3', name: 'Yard signs', object: 'households', is_dynamic: false, list_size: 12 },
];

describe('AddToListDialog', () => {
  let fixture: ComponentFixture<AddToListDialog>;
  let done: ReturnType<typeof vi.fn>;
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const lists = { getAll: vi.fn(), add: vi.fn(), addMembers: vi.fn(), triggerRefresh: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    lists.getAll.mockResolvedValue({ rows: ROWS, count: ROWS.length });
    lists.add.mockResolvedValue({ id: '9' });
    lists.addMembers.mockResolvedValue({ added: 2, already: 1 });
    TestBed.configureTestingModule({
      providers: [
        { provide: AlertService, useValue: alerts },
        { provide: ListsService, useValue: lists },
      ],
    });
  });

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function open(object: 'people' | 'households' = 'people'): Promise<void> {
    fixture = TestBed.createComponent(AddToListDialog);
    fixture.componentRef.setInput('ids', ['7', '8', '9']);
    fixture.componentRef.setInput('object', object);
    done = vi.fn();
    fixture.componentInstance.done.subscribe(done);
    fixture.detectChanges();
    await settle();
  }
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const select = (): HTMLSelectElement | null => el().querySelector('select');
  const button = (): HTMLButtonElement => el().querySelector('button[type=submit].btn-primary') as HTMLButtonElement;
  const labels = (): string[] => [...(select()?.options ?? [])].map((o) => o.text.trim());

  async function choose(value: string): Promise<void> {
    const box = select() as HTMLSelectElement;
    box.value = value;
    box.dispatchEvent(new Event('change'));
    await settle();
  }
  async function submit(): Promise<void> {
    (el().querySelector('#add-to-list-form') as HTMLFormElement).dispatchEvent(new Event('submit'));
    await settle();
  }

  it('offers only static lists of the same kind, and a new list', async () => {
    await open();
    expect(labels()).toEqual(['Choose a list', 'Door knockers (4)', 'New list…']);
    expect(el().textContent).toContain('Add 3 people to a list');
    expect(button().disabled).toBe(true);
  });

  it('adds the records and says how many were on the list already', async () => {
    await open();
    await choose('1');
    await submit();
    expect(lists.addMembers).toHaveBeenCalledWith({ list_id: '1', member_ids: ['7', '8', '9'] });
    expect(alerts.showSuccess).toHaveBeenCalledWith('Added 2 people to “Door knockers”. 1 person was already on it.');
    expect(done).toHaveBeenCalledWith(true);
  });

  it('makes a new static list of the records', async () => {
    await open();
    await choose('new');
    expect(button().disabled).toBe(true);
    const name = el().querySelector('#add-to-list-name') as HTMLInputElement;
    name.value = '  Canvass party ';
    name.dispatchEvent(new Event('input'));
    await settle();
    await submit();
    expect(lists.add).toHaveBeenCalledWith({
      name: 'Canvass party',
      object: 'people',
      is_dynamic: false,
      member_ids: ['7', '8', '9'],
    });
    expect(alerts.showSuccess).toHaveBeenCalledWith('Created “Canvass party” with 3 people.');
  });

  it('asks for a name at once when there is no static list yet', async () => {
    lists.getAll.mockResolvedValue({ rows: [ROWS[1]], count: 1 });
    await open('households');
    expect(select()).toBeNull();
    expect(el().textContent).toContain('You have no static list of households yet.');
  });

  it('stays open with the choice when the server refuses', async () => {
    lists.addMembers.mockRejectedValue(new Error('refused'));
    await open();
    await choose('1');
    await submit();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
  });

  it('sends one request when the button is pressed twice', async () => {
    await open();
    await choose('1');
    const form = el().querySelector('#add-to-list-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));
    form.dispatchEvent(new Event('submit'));
    await settle();
    expect(lists.addMembers).toHaveBeenCalledTimes(1);
  });
});
