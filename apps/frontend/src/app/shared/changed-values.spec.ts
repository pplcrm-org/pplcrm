import { describe, expect, it } from 'vitest';

import { changedValues } from './changed-values';

const STORED = {
  name: 'Rosa',
  phone: '555-0100',
  notes: null as string | null,
  start: new Date('2027-08-01T18:00:00Z'),
  tags: ['a', 'b'],
  street: 'Elm',
  city: 'Ottawa',
  lat: null as number | null,
};

describe('changedValues', () => {
  it('keeps the changed field only', () => {
    expect(changedValues(STORED, { ...STORED, name: 'Rosie' })).toEqual({ name: 'Rosie' });
  });

  it('keeps nothing when nothing changed, also when dates and lists are new objects', () => {
    const same = { ...STORED, start: new Date(STORED.start), tags: [...STORED.tags] };
    expect(changedValues(STORED, same)).toEqual({});
  });

  it.each([
    ['an empty text', { phone: '' }],
    ['null', { phone: null }],
    ['an empty list', { tags: [] }],
    ['false', { phone: false }],
  ])('keeps a field that was cleared to %s', (_what, change) => {
    expect(changedValues<Record<string, unknown>>(STORED, { ...STORED, ...change })).toEqual(change);
  });

  it('keeps a changed date and a changed list', () => {
    const change = { start: new Date('2027-08-02T18:00:00Z'), tags: ['a'] };
    expect(changedValues(STORED, { ...STORED, ...change })).toEqual(change);
  });

  it('keeps all fields of a group when one of them changed, and none when none did', () => {
    const groups = [['street', 'city', 'lat']] as const;
    expect(changedValues(STORED, { ...STORED, street: 'Oak' }, groups)).toEqual({
      street: 'Oak',
      city: 'Ottawa',
      lat: null,
    });
    expect(changedValues(STORED, { ...STORED, name: 'Rosie' }, groups)).toEqual({ name: 'Rosie' });
  });

  it('leaves out of a group what the form does not hold now', () => {
    const { lat: _lat, ...current } = { ...STORED, street: 'Oak' };
    expect(changedValues<Partial<typeof STORED>>(STORED, current, [['street', 'lat']])).toEqual({ street: 'Oak' });
  });

  it('keeps everything when the stored values are not known', () => {
    expect(changedValues(null, STORED)).toEqual(STORED);
  });

  it('does not change what it is given', () => {
    const current = { ...STORED, name: 'Rosie' };
    changedValues(STORED, current);
    expect(current).toEqual({ ...STORED, name: 'Rosie' });
  });
});
