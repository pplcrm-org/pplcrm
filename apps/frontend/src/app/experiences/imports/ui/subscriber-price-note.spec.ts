import { describe, expect, it } from 'vitest';

import { subscriberPriceNote, type SubscriberAllowance } from './subscriber-price-note';

const on = (change: Partial<SubscriberAllowance> = {}): SubscriberAllowance => ({
  plan: 'grassroots',
  subscribers: 0,
  paidQuantity: 1,
  interval: 'month',
  ...change,
});

describe('subscriberPriceNote', () => {
  it('names the old and the new price', () => {
    const note = subscriberPriceNote(on(), 5000);
    expect(note.kind).toBe('raises');
    expect(note.text).toContain('This adds 5,000 email subscribers. Your price goes from $29 to $69 a month.');
  });

  it('names yearly prices on annual billing', () => {
    expect(subscriberPriceNote(on({ interval: 'year' }), 5000).text).toContain('from $290 to $690 a year');
  });

  it('says that the price stays when the paid size covers them, also a size paid for until renewal', () => {
    expect(subscriberPriceNote(on(), 1000).text).toBe(
      'This adds 1,000 email subscribers. Your price stays at $29 a month.',
    );
    expect(subscriberPriceNote(on({ paidQuantity: 3 }), 2000).text).toContain('stays at $69');
  });

  it('says so when the file adds nobody', () => {
    expect(subscriberPriceNote(on(), 0).kind).toBe('same');
  });

  it('refuses only above the Free limit', () => {
    expect(subscriberPriceNote(on({ plan: 'free', subscribers: 400 }), 600).kind).toBe('same');
    const note = subscriberPriceNote(on({ plan: 'free', subscribers: 400 }), 601);
    expect(note.kind).toBe('refused');
    expect(note.text).toContain('1,001 email subscribers');
  });

  it('warns above the largest size of a paid plan', () => {
    const note = subscriberPriceNote(on(), 100_001);
    expect(note.text).toContain('to $419 a month');
    expect(note.text).toContain('the largest size of the Grassroots plan covers 100,000');
  });

  it('names no price on a plan without a price ladder', () => {
    expect(subscriberPriceNote(on({ plan: 'enterprise' }), 5000).text).toBe('This adds 5,000 email subscribers.');
  });
});
