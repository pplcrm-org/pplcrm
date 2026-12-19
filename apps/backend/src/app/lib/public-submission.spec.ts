import { describe, expect, it } from 'vitest';

import { TooManyRequestsError } from '../errors/app-errors';
import { checkSignupLimit, FORM_THANK_YOU_EMAILS_PER_DAY, mayThankSubmitter } from './public-submission';

/** Every test uses its own workspace and addresses, so counts left by other tests do not matter. */
const unique = () => `${Date.now()}-${Math.random()}`;

describe('mayThankSubmitter', () => {
  it('allows three thank-you emails a day for one person, however the address is typed', async () => {
    const workspace = unique();
    const email = `Person-${unique()}@example.com`;
    const answers: boolean[] = [];
    for (let i = 0; i <= FORM_THANK_YOU_EMAILS_PER_DAY; i++) {
      answers.push(await mayThankSubmitter(workspace, i % 2 ? email.toLowerCase() : email));
    }
    expect(answers).toEqual([true, true, true, false]);
    // Other people, and the same person in another workspace, are counted separately.
    expect(await mayThankSubmitter(workspace, `other-${unique()}@example.com`)).toBe(true);
    expect(await mayThankSubmitter(unique(), email)).toBe(true);
  });
});

describe('checkSignupLimit', () => {
  it('refuses the 61st sign-up in an hour from one address, for that workspace only', async () => {
    const workspace = unique();
    const address = unique();
    for (let i = 0; i < 60; i++) await checkSignupLimit('event-rsvp', workspace, address);
    await expect(checkSignupLimit('event-rsvp', workspace, address)).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(checkSignupLimit('event-rsvp', unique(), address)).resolves.toBeUndefined();
    await expect(checkSignupLimit('volunteer-signup', workspace, address)).resolves.toBeUndefined();
  });
});
