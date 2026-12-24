import { describe, expect, it } from 'vitest';

import { findMentions } from './mentions';

const user = (first_name: string | null, email: string) => ({ first_name, email });
const mary = user('Mary', 'm1@example.com');
const maryAnn = user('Mary Ann', 'm2@example.com');
const jose = user('José', 'j1@example.com');
const sarah = user('Sarah', 's1@example.com');
const sarahJones = user('Sal', 'sarah.jones@example.com');
const nameless = user('', 'nameless@example.com');
const everyone = [mary, maryAnn, jose, sarah, sarahJones, nameless];

const found = (text: string, users = everyone) => findMentions(text, users).flatMap((m) => m.users);

describe('findMentions', () => {
  it.each([
    ['a full stop after the name', 'Call her @sarah.', [sarah]],
    ['three dots after the name', '@sarah...', [sarah]],
    ['a possessive', "@sarah's list", [sarah]],
    ['a name with a space', 'ask @mary ann today', [maryAnn]],
    ['a shorter name when the longer one does not end there', '@Mary Annette', [mary]],
    ['an accent typed as a separate character', '@Jose\u0301', [jose]],
    ['an email name with a dot', '@sarah.jones', [sarahJones]],
    ['an email name when there is no first name', '@nameless', [nameless]],
    ['several people', '@mary, (@josé)', [mary, jose]],
  ])('finds %s', (_name, text, expected) => {
    expect(found(text)).toEqual(expected);
  });

  it.each([
    ['a longer word', '@sarahs'],
    ['a longer accented word', '@maryé'],
    ['a dotted name nobody has', '@sarah.smith'],
    ['an underscored name nobody has', '@sarah_smith'],
    ['an email address', 'x@sarah.com and é@sarah'],
    ['a doubled sign', '@@sarah'],
    ['a sign on its own', 'meet @ 5, @'],
  ])('does not find anyone in %s', (_name, text) => {
    expect(found(text)).toEqual([]);
  });

  it('finds everyone who shares the name, and each match says where it is', () => {
    const other = user('Sarah', 's2@example.com');
    expect(findMentions('hi @SARAH!', [sarah, other])).toEqual([{ start: 3, end: 9, users: [sarah, other] }]);
  });
});
