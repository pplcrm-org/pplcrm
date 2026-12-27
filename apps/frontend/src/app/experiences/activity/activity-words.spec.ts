import { TestBed } from '@angular/core/testing';
import { DateFormatService } from '../../shared/services/date-format.service';
import { describeChanges, recordWord } from './activity-words';

describe('the words of the activity log', () => {
  const said = (changes: Record<string, unknown>): string =>
    describeChanges(changes, TestBed.inject(DateFormatService)).trim();

  it('says what was changed, set and cleared', () => {
    expect(
      said({
        first_name: { from: 'Jane', to: 'Janet' },
        mobile: { from: null, to: '555 0100' },
        notes: { from: 'Call later', to: '' },
      }),
    ).toBe('(changed first name from “Jane” to “Janet”, set mobile to “555 0100”, cleared notes)');
  });

  // Finding 67: read (changed status from "idle" to "refreshing").
  it('says nothing about what the system does on its own', () => {
    expect(said({ status: { from: 'idle', to: 'refreshing' } })).toBe('');
    expect(said({ list_size: { from: 1, to: 2 }, last_refreshed_at: { from: null, to: '2026-01-01' } })).toBe('');
  });

  it('names a field whose value means nothing to a reader, without the value', () => {
    expect(said({ definition: { from: { a: 1 }, to: { a: 2 } } })).toBe('(changed rules)');
    expect(said({ company_id: { from: '4', to: '9' } })).toBe('(changed company)');
  });

  it('writes a stored choice in words', () => {
    expect(said({ status: { from: 'in_progress', to: 'done' } })).toBe('(changed status from “in progress” to “done”)');
  });

  it('calls a record what it is called on the screen', () => {
    expect(['persons', 'web_forms', 'workflows', 'lists', 'volunteer_events'].map(recordWord)).toEqual([
      'person',
      'form',
      'automation',
      'list',
      'shift',
    ]);
  });
});
