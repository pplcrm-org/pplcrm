import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { wholeNumber } from './people-input';
import { MAX_CONTACTS, MAX_INBOX_USERS, MAX_SUBSCRIBERS, PriceChoices } from './price-choices';
import { whoCounts } from './price-text';

describe('what the visitor chose', () => {
  let choices: PriceChoices;
  const people = (): number[] => [choices.contacts(), choices.subscribers()];
  beforeEach(() => (choices = TestBed.inject(PriceChoices)));

  it('starts with the example of each organization', () => {
    expect(people()).toEqual([25_000, 2_500]);
    const examples = (['office', 'campaign', 'nonprofit', 'church'] as const).map((audience) => {
      choices.setAudience(audience);
      return people();
    });
    expect(examples).toEqual([
      [100_000, 2_500],
      [100_000, 2_500],
      [25_000, 2_500],
      [5_000, 1_000],
    ]);
  });

  it('keeps the visitor’s own numbers and needs for another organization', () => {
    choices.setContacts(7_123);
    choices.setNeed('inbox', true);
    choices.setAudience('campaign');
    expect(people()).toEqual([7_123, 2_500]);
    expect(choices.needs()).toEqual({ newsletters: true, inbox: true, campaign: false });
  });

  it('never has more subscribers than contacts, whichever is edited', () => {
    choices.setSubscribers(40_000);
    expect(people()).toEqual([40_000, 40_000]);
    choices.setContacts(300);
    expect(people()).toEqual([300, 300]);
    // Typing 30,000 passes through 3, which must not lose the subscribers.
    choices.setContacts(3);
    choices.setContacts(50_000);
    expect(people()).toEqual([50_000, 40_000]);
  });

  it('stays inside its limits', () => {
    choices.setSubscribers(MAX_SUBSCRIBERS + 1);
    expect(choices.subscribers()).toBe(MAX_SUBSCRIBERS);
    choices.setContacts(MAX_CONTACTS + 1);
    expect(choices.contacts()).toBe(MAX_CONTACTS);
    choices.setContacts(-1);
    expect(people()).toEqual([0, 0]);
    choices.setInboxUsers(0);
    expect(choices.inboxUsers()).toBe(1);
    choices.setInboxUsers(MAX_INBOX_USERS + 1);
    expect(choices.inboxUsers()).toBe(MAX_INBOX_USERS);
  });
});

it.each([
  ['2,500', 2_500],
  ['2 500', 2_500],
  ['2.500', 2_500],
  ['2500.4', 2_500],
  ['', 0],
  ['abc', 0],
])('reads “%s” as %i people', (typed, count) => {
  expect(wholeNumber(typed)).toBe(count);
});

it.each([
  [25_000, 2_500, 'Of your 25,000 contacts, only 2,500 count toward your subscription.'],
  [25_000, 1, 'Of your 25,000 contacts, only 1 counts toward your subscription.'],
  [25_000, 0, 'None of your 25,000 contacts count toward your subscription, so you pay the lowest price.'],
  [500, 500, 'Everyone in your database is a subscriber, so all 500 count toward your subscription.'],
  [0, 0, 'Enter how many contacts you have to see who counts toward your price.'],
])('says who counts among %i contacts with %i subscribers', (contacts, subscribers, sentence) => {
  expect(whoCounts(contacts, subscribers)).toBe(sentence);
});
