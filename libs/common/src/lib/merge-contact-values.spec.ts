import { describe, expect, it } from 'vitest';

import { planContactMerge } from './merge-contact-values';

describe('planContactMerge', () => {
  it('keeps a different email and mobile number in the free second fields', () => {
    const plan = planContactMerge(
      { email: 'mia@example.com', mobile: '4165550100' },
      { email: 'mia.old@example.com', mobile: '4165559999' },
    );
    expect(plan).toEqual({
      moved: [
        { from: 'email', to: 'email2', value: 'mia.old@example.com' },
        { from: 'mobile', to: 'home_phone', value: '4165559999' },
      ],
      lost: [],
    });
  });

  it('never replaces a filled value, and names what is lost', () => {
    const plan = planContactMerge(
      { email: 'a@example.com', email2: 'b@example.com', mobile: '1', home_phone: '2' },
      { email: 'c@example.com', email2: 'd@example.com', mobile: '3', home_phone: '4' },
    );
    expect(plan.moved).toEqual([]);
    expect(plan.lost.map((entry) => entry.value).sort()).toEqual(['3', '4', 'c@example.com', 'd@example.com']);
  });

  it('fills a blank field from the same field', () => {
    const plan = planContactMerge(
      { email: ' ', home_phone: null },
      { email: 'mia@example.com', email2: 'mia.work@example.com', home_phone: '4165550111' },
    );
    expect(plan.moved.map(({ from, to }) => [from, to])).toEqual([
      ['email', 'email'],
      ['email2', 'email2'],
      ['home_phone', 'home_phone'],
    ]);
  });

  it('moves nothing that the kept record already has, whatever the capitals or dashes', () => {
    const plan = planContactMerge(
      { email: 'mia@example.com', home_phone: '416-555-0100' },
      { email: 'MIA@example.com', email2: 'mia@example.com', mobile: '4165550100', home_phone: '4165550100' },
    );
    // The mobile field is blank, so it is filled although the home phone is the same number.
    expect(plan).toEqual({ moved: [{ from: 'mobile', to: 'mobile', value: '4165550100' }], lost: [] });
  });

  // idx_persons_tenant_email_unique: a second email can be another person's first email.
  it('never makes a second email the first email', () => {
    const plan = planContactMerge({ email: null, email2: 'a@example.com' }, { email2: 'b@example.com' });
    expect(plan).toEqual({ moved: [], lost: [{ from: 'email2', value: 'b@example.com' }] });
  });

  it('prefers the first email over the second when only one field is free', () => {
    const plan = planContactMerge({ email: 'a@example.com' }, { email: 'b@example.com', email2: 'c@example.com' });
    expect(plan.moved).toEqual([{ from: 'email', to: 'email2', value: 'b@example.com' }]);
    expect(plan.lost).toEqual([{ from: 'email2', value: 'c@example.com' }]);
  });
});
