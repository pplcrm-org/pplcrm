import { type WritableSignal, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { writeControls } from '@frontend/testing/write-controls';

import { VolunteerService } from '../../../services/api/volunteer-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PersonsService } from '../../persons/services/persons-service';
import { type RosterRow, ShiftRoster, toRosterRow } from './shift-roster';

const PEOPLE = [
  ['s1', 'Ann', 'Ash'],
  ['s2', 'Bo', 'Birch'],
  ['s3', 'Cy', 'Cedar'],
] as const;

const people = (change: Partial<RosterRow> = {}): RosterRow[] =>
  PEOPLE.map(([id, first_name, last_name]) => ({
    ...toRosterRow({ id, person_id: `p-${id}`, status: 'signed_up', first_name, last_name }),
    ...change,
  }));

describe('ShiftRoster', () => {
  let fixture: ComponentFixture<ShiftRoster>;
  let canWrite: WritableSignal<boolean>;
  let persons: { getAll: ReturnType<typeof vi.fn> };
  let alerts: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
  let dialogs: { confirm: ReturnType<typeof vi.fn> };
  let volunteers: Record<'updateShift' | 'signupVolunteer' | 'deleteShift', ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    canWrite = signal(true);
    persons = { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) };
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    dialogs = { confirm: vi.fn().mockResolvedValue(true) };
    volunteers = {
      updateShift: vi.fn().mockImplementation(async (id: string) => ({ id })),
      signupVolunteer: vi.fn(),
      deleteShift: vi.fn().mockResolvedValue(true),
    };
    TestBed.configureTestingModule({
      imports: [ShiftRoster],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: alerts },
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: PersonsService, useValue: persons },
        { provide: VolunteerService, useValue: volunteers },
      ],
    });
  });

  /** A shift of two hours and forty minutes, so the length in half hours is 2.5. */
  function open(roster: RosterRow[]): void {
    fixture = TestBed.createComponent(ShiftRoster);
    fixture.componentRef.setInput('eventId', 'v-1');
    fixture.componentRef.setInput('start', '2026-08-01T09:00:00Z');
    fixture.componentRef.setInput('end', '2026-08-01T11:40:00Z');
    fixture.componentRef.setInput('roster', roster);
    fixture.detectChanges();
  }

  const page = (): HTMLElement => fixture.nativeElement;
  const row = (id: string): RosterRow | undefined => fixture.componentInstance.roster().find((r) => r.id === id);
  const sent = (): unknown[][] => volunteers.updateShift.mock.calls.map((call) => call.slice(0, 2));

  function control<T extends Element>(label: string): T {
    const found = page().querySelector<T>(`[aria-label="${label}"]`);
    if (!found) throw new Error(`No control named "${label}"`);
    return found;
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }

  async function pick(name: string, status: string): Promise<void> {
    const select = control<HTMLSelectElement>(`Status of ${name}`);
    select.value = status;
    select.dispatchEvent(new Event('change'));
    await settle();
  }

  function type(label: string, text: string): HTMLInputElement {
    const input = control<HTMLInputElement>(label);
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    return input;
  }

  async function typeAndLeave(label: string, text: string): Promise<void> {
    type(label, text).dispatchEvent(new Event('blur'));
    await settle();
  }

  const markAll = (): HTMLButtonElement | undefined =>
    [...page().querySelectorAll('button')].find((button) => button.textContent?.includes('Mark all attended'));

  describe('one row', () => {
    it('saves a status when it is chosen', async () => {
      open(people());
      await pick('Ann Ash', 'no_show');
      expect(sent()).toEqual([['s1', { status: 'no_show' }]]);
      expect(row('s1')?.status).toBe('no_show');
    });

    it('fills in the length of the shift for someone who attended', async () => {
      open(people());
      await pick('Ann Ash', 'attended');
      expect(sent()).toEqual([['s1', { status: 'attended', hours_worked: 2.5 }]]);
      expect(control<HTMLInputElement>('Hours worked by Ann Ash').value).toBe('2.5');
    });

    it('keeps the hours that are already there, also zero', async () => {
      open(people({ hours_worked: 0 }));
      await pick('Ann Ash', 'attended');
      expect(sent()).toEqual([['s1', { status: 'attended' }]]);
    });

    it.each([
      ['2026-08-03T09:00:00Z', 24],
      ['2026-08-01T09:05:00Z', 0.5],
      ['2026-08-01T08:00:00Z', undefined],
    ])('fills in at most a day and never a negative length: ends %s', async (end, hours) => {
      open(people());
      fixture.componentRef.setInput('end', end);
      await pick('Ann Ash', 'attended');
      expect(volunteers.updateShift.mock.calls[0]?.[1].hours_worked).toBe(hours);
    });

    it('shows the old status again when the server refuses the new one', async () => {
      open(people({ status: 'cancelled' }));
      volunteers.updateShift.mockRejectedValue(new Error('This event is already at full capacity.'));
      await pick('Ann Ash', 'signed_up');
      expect(alerts.showError).toHaveBeenCalledWith('Ann Ash: This event is already at full capacity.');
      expect(control<HTMLSelectElement>('Status of Ann Ash').value).toBe('cancelled');
    });

    it('says so when somebody else removed the volunteer', async () => {
      open(people());
      volunteers.updateShift.mockResolvedValue(undefined);
      await pick('Ann Ash', 'attended');
      expect(alerts.showError).toHaveBeenCalledWith(expect.stringContaining('No longer on this shift'));
    });

    it.each([
      ['3', 3],
      ['0', 0],
      ['1,5', 1.5],
      ['', null],
    ])('saves typed hours "%s" when the field is left', async (text, hours_worked) => {
      open(people({ status: 'attended', hours_worked: 2 }));
      await typeAndLeave('Hours worked by Ann Ash', text);
      expect(sent()).toEqual([['s1', { hours_worked }]]);
      expect(fixture.componentInstance.unsavedCount()).toBe(0);
    });

    it.each(['25', '-1', 'two'])('does not send the hours "%s" and says why', async (text) => {
      open(people({ status: 'attended', hours_worked: 2 }));
      await typeAndLeave('Hours worked by Ann Ash', text);
      expect(volunteers.updateShift).not.toHaveBeenCalled();
      expect(page().textContent).toContain('Not saved. Enter 0 to 24.');
      expect(await fixture.componentInstance.saveTyped()).toBe(1);
    });

    it('sends nothing when the text is the same as before', async () => {
      open(people({ notes: 'Van' }));
      type('Notes on Ann Ash', 'Vans');
      await typeAndLeave('Notes on Ann Ash', 'Van');
      expect(volunteers.updateShift).not.toHaveBeenCalled();
      expect(fixture.componentInstance.unsavedCount()).toBe(0);
    });

    it('keeps typed notes when saving them fails', async () => {
      open(people());
      volunteers.updateShift.mockRejectedValue(new Error('Refused'));
      await typeAndLeave('Notes on Ann Ash', 'Van');
      expect(alerts.showError).toHaveBeenCalledWith('Ann Ash: Refused');
      expect(control<HTMLInputElement>('Notes on Ann Ash').value).toBe('Van');
      expect(fixture.componentInstance.unsavedCount()).toBe(1);
    });

    it('keeps what is typed when the roster is read again and when another row is saved', async () => {
      open(people({ status: 'attended', hours_worked: 1 }));
      type('Hours worked by Bo Birch', '5');
      await typeAndLeave('Hours worked by Ann Ash', '3');
      fixture.componentRef.setInput('roster', people({ status: 'attended', hours_worked: 1 }));
      fixture.detectChanges();
      expect(control<HTMLInputElement>('Hours worked by Bo Birch').value).toBe('5');
      expect(fixture.componentInstance.unsavedCount()).toBe(1);
    });

    // F2:UNPROVEN-1: the answer of the save marked the row as saved and read it again.
    it.each([
      ['a status', () => pick('Ann Ash', 'attended')],
      ['notes', () => typeAndLeave('Notes on Ann Ash', 'Van')],
      ['the same field', () => typeAndLeave('Hours worked by Ann Ash', '2')],
    ])('keeps the hours typed while %s is being saved', async (_what, save) => {
      open(people({ status: 'attended', hours_worked: 1 }));
      let finish: (row: object) => void = () => undefined;
      volunteers.updateShift.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      await save();
      type('Hours worked by Ann Ash', '3');
      finish({ id: 's1' });
      await settle();
      expect(control<HTMLInputElement>('Hours worked by Ann Ash').value).toBe('3');
      expect(fixture.componentInstance.unsavedCount()).toBe(1);
    });

    it('sends two values of one field in the order they were typed', async () => {
      open(people({ status: 'attended', hours_worked: 1 }));
      let finish: (row: object) => void = () => undefined;
      volunteers.updateShift.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      await typeAndLeave('Hours worked by Ann Ash', '2');
      await typeAndLeave('Hours worked by Ann Ash', '3');
      expect(sent()).toHaveLength(1);
      finish({ id: 's1' });
      await settle();
      expect(sent()).toEqual([
        ['s1', { hours_worked: 2 }],
        ['s1', { hours_worked: 3 }],
      ]);
      expect(row('s1')?.hours_worked).toBe(3);
    });

    it('removes a volunteer only after the question is confirmed', async () => {
      open(people());
      dialogs.confirm.mockResolvedValueOnce(false);
      control<HTMLButtonElement>('Remove Ann Ash from the shift').click();
      await settle();
      expect(volunteers.deleteShift).not.toHaveBeenCalled();

      control<HTMLButtonElement>('Remove Ann Ash from the shift').click();
      await settle();
      expect(volunteers.deleteShift.mock.calls[0]?.[0]).toBe('s1');
      expect(row('s1')).toBeUndefined();
    });
  });

  describe('Mark all attended', () => {
    const undo = (): void => alerts.showSuccess.mock.calls[0]?.[1].run();

    it('marks everyone still signed up and fills in hours only where there are none', async () => {
      const [ann, bo, cy] = people() as [RosterRow, RosterRow, RosterRow];
      open([ann, { ...bo, hours_worked: 1 }, { ...cy, status: 'no_show' }]);
      markAll()?.click();
      await settle();
      expect(sent()).toEqual([
        ['s1', { status: 'attended', hours_worked: 2.5 }],
        ['s2', { status: 'attended' }],
      ]);
      expect(alerts.showSuccess).toHaveBeenCalledWith(
        '2 volunteers marked as attended',
        expect.objectContaining({ label: 'Undo' }),
      );
      expect(markAll()).toBeUndefined();
    });

    it('puts back the status and hours, but not of someone changed since', async () => {
      open(people());
      markAll()?.click();
      await settle();
      await pick('Cy Cedar', 'no_show');
      volunteers.updateShift.mockClear();
      undo();
      await settle();
      expect(sent()).toEqual([
        ['s1', { status: 'signed_up', hours_worked: null }],
        ['s2', { status: 'signed_up', hours_worked: null }],
      ]);
      expect(fixture.componentInstance.roster().map((r) => r.status)).toEqual(['signed_up', 'signed_up', 'no_show']);
    });

    it('names the people it could not mark, and undoes only the others', async () => {
      open(people());
      volunteers.updateShift.mockResolvedValueOnce({ id: 's1' }).mockRejectedValueOnce(new Error('Refused'));
      markAll()?.click();
      await settle();
      expect(alerts.showError).toHaveBeenCalledWith('Not marked as attended: Bo Birch. Refused');
      expect(alerts.showSuccess.mock.calls[0]?.[0]).toBe('2 volunteers marked as attended');
      expect(row('s2')?.status).toBe('signed_up');
      volunteers.updateShift.mockClear();
      undo();
      await settle();
      expect(sent().map(([id]) => id)).toEqual(['s1', 's3']);
    });
  });

  describe('adding a volunteer', () => {
    const match = { id: 'p-9', first_name: 'Al', last_name: 'Birch', email: 'al@example.com' };

    async function search(text: string): Promise<void> {
      const box = page().querySelector<HTMLInputElement>('#shift-roster-search');
      if (!box) throw new Error('no search box');
      const asked = persons.getAll.mock.calls.length;
      box.value = text;
      box.dispatchEvent(new Event('input'));
      await vi.waitFor(() => expect(persons.getAll.mock.calls.length).toBeGreaterThan(asked));
      await settle();
    }

    const offered = (): HTMLButtonElement[] => [
      ...page().querySelectorAll<HTMLButtonElement>('pc-person-picker li button'),
    ];

    it('asks the server by volunteer status and leaves out people already on the shift', async () => {
      open(people());
      persons.getAll.mockResolvedValue({ rows: [{ id: 'p-s1', first_name: 'Ann' }, match] });
      await search('birch');
      // C5:FORMS-3: by volunteer status, because most volunteers do not have the old `volunteer` tag.
      expect(persons.getAll).toHaveBeenCalledWith(
        expect.objectContaining({ searchStr: 'birch', volunteerStatus: ['prospective', 'active', 'inactive'] }),
      );
      expect(offered().map((b) => b.textContent)).toEqual([expect.stringContaining('Al Birch')]);
    });

    it('signs the person up and shows them in the list', async () => {
      open(people());
      persons.getAll.mockResolvedValue({ rows: [match] });
      volunteers.signupVolunteer.mockResolvedValue({ id: 's9', person_id: 'p-9', status: 'signed_up' });
      await search('al');
      offered()[0]?.click();
      await settle();
      expect(volunteers.signupVolunteer.mock.calls[0]?.[0]).toEqual({
        event_id: 'v-1',
        person_id: 'p-9',
        status: 'signed_up',
      });
      expect(row('s9')).toMatchObject({ first_name: 'Al', status: 'signed_up' });
      expect(alerts.showSuccess).toHaveBeenCalledWith('Al Birch added to the shift');
    });

    it('does not put a late answer on the next shift', async () => {
      open(people());
      persons.getAll.mockResolvedValue({ rows: [match] });
      let finish: (row: object) => void = () => undefined;
      volunteers.signupVolunteer.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      await search('al');
      offered()[0]?.click();
      fixture.componentRef.setInput('eventId', 'v-2');
      fixture.componentRef.setInput('roster', []);
      fixture.detectChanges();
      finish({ id: 's9', person_id: 'p-9', status: 'signed_up' });
      await settle();
      expect(fixture.componentInstance.roster()).toEqual([]);
    });

    it('says who the search covers when it finds nobody, and not that when it failed', async () => {
      open(people());
      await search('nobody');
      const covers = 'volunteer status of Prospective, Active or Inactive';
      expect(page().textContent?.replace(/\s+/g, ' ')).toContain(covers);
      persons.getAll.mockRejectedValue(new Error('No connection'));
      await search('someone');
      expect(alerts.showError).toHaveBeenCalledWith('No connection');
      expect(page().textContent?.replace(/\s+/g, ' ')).not.toContain(covers);
    });
  });

  it('shows a Viewer the values without controls', () => {
    canWrite.set(false);
    open(people({ status: 'attended', hours_worked: 2, notes: 'Has a van' }));
    expect(writeControls(page())).toEqual([]);
    expect(page().querySelector('input, select, button')).toBeNull();
    expect(page().textContent).toContain('Attended');
    expect(page().textContent).toContain('2 hours');
    expect(page().textContent).toContain('Has a van');
  });

  it('reads the hours of the database, which sends them as text', () => {
    expect(toRosterRow({ id: 1, person_id: 2, status: 'attended', hours_worked: '3.00' })).toMatchObject({
      id: '1',
      person_id: '2',
      hours_worked: 3,
    });
  });
});
