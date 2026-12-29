import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonPicker } from './person-picker';

describe('PersonPicker', { timeout: 15_000 }, () => {
  let fixture: ComponentFixture<PersonPicker>;
  const persons = { getAll: vi.fn() };
  const alerts = { showError: vi.fn() };
  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: PersonsService, useValue: persons },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent(PersonPicker);
    fixture.componentRef.setInput('inputId', 'who');
    fixture.detectChanges();
  });

  function type(text: string): void {
    const box = page().querySelector<HTMLInputElement>('#who');
    if (!box) throw new Error('no search box');
    box.value = text;
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  // waitFor's default second is too short on a busy computer.
  const shows = (text: string): Promise<void> =>
    vi.waitFor(
      () => {
        fixture.detectChanges();
        expect(page().textContent).toContain(text);
      },
      { timeout: 10_000 },
    );

  it('finds a person, takes the choice and lets it be removed', async () => {
    persons.getAll.mockResolvedValue({
      rows: [
        { id: 7, first_name: 'Jo', last_name: 'Park', email: 'jo@example.org' },
        { id: 8, first_name: null, last_name: null, email: 'info@example.org' },
      ],
    });
    type('jo');
    await shows('info@example.org');
    expect(persons.getAll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ searchStr: 'jo' }));
    page().querySelector<HTMLButtonElement>('li button')?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.person()).toEqual({ id: '7', name: 'Jo Park' });

    page().querySelector<HTMLButtonElement>('button[aria-label="Remove Jo Park"]')?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.person()).toBeNull();
    expect(page().querySelector('#who')).not.toBeNull();
  });

  it('reports each choice and keeps the search box when the page collects several people', async () => {
    const picked = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);
    fixture.componentRef.setInput('several', true);
    fixture.componentRef.setInput('exclude', ['8']);
    fixture.componentRef.setInput('only', { filterModel: { volunteer_status: { op: 'equals', value: 'active' } } });
    persons.getAll.mockResolvedValue({
      rows: [
        { id: 7, first_name: 'Jo', last_name: 'Park', mobile: '613 555 0100' },
        { id: 8, first_name: 'Jo', last_name: 'Reid' },
      ],
    });
    type('jo');
    await shows('613 555 0100');
    expect(persons.getAll).toHaveBeenCalledWith(expect.objectContaining({ filterModel: expect.anything() }));
    expect(page().textContent).not.toContain('Jo Reid');

    page().querySelector<HTMLButtonElement>('li button')?.click();
    fixture.detectChanges();
    expect(picked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: '7', name: 'Jo Park' }));
    expect(page().querySelector<HTMLInputElement>('#who')?.value).toBe('');

    fixture.componentRef.setInput('exclude', ['7', '8']);
    type('jo');
    await shows('Nobody else matches “jo”.');
  });

  it('compares a full name with names', async () => {
    persons.getAll.mockResolvedValue({ rows: [] });
    type('Jo  Park');
    await shows('Nobody matches “Jo Park”.');
    expect(persons.getAll).toHaveBeenCalledWith(
      expect.objectContaining({ filterModel: { name: { op: 'contains', value: 'Jo Park' } } }),
    );
  });

  it('does not say that nobody matches when the search failed', async () => {
    persons.getAll.mockRejectedValue(new TypeError('offline'));
    type('jo');
    await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledWith('We couldn’t search your people. Try again.'));
    fixture.detectChanges();
    expect(page().textContent).not.toContain('Nobody matches');
  });
});
