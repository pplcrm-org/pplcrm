import type { Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicEventComponent } from '../experiences/events/ui/public-event';
import { PublicFormComponent } from '../experiences/forms/ui/public-form';
import { PublicVolunteerListComponent } from '../experiences/shifts/ui/public-volunteer-list';

/**
 * Only a 404 means a public page does not exist. A rate limit, an outage or a lost connection says
 * nothing about the form or event, so the page must not tell a visitor it is closed or missing.
 */
const PAGES: ReadonlyArray<readonly [string, Type<unknown>, string, string]> = [
  ['form', PublicFormComponent, 'We couldn’t load this form', 'Form not found'],
  ['event', PublicEventComponent, 'We couldn’t load this event', 'Event not found'],
  ['volunteer list', PublicVolunteerListComponent, 'We couldn’t load the volunteer shifts', 'Organization not found'],
];

const SHIFT = {
  name: 'Phone bank',
  start_time: '2027-01-05T18:00:00Z',
  end_time: '2027-01-05T20:00:00Z',
  capacity: null,
  fields: [],
};

describe('public page load states', () => {
  let shown: ComponentFixture<unknown>;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function textFor(page: Type<unknown>, reply: () => Promise<unknown>, data = {}): Promise<string> {
    globalThis.fetch = vi.fn().mockImplementation(reply) as unknown as typeof fetch;
    const route = { snapshot: { data, paramMap: { get: (): string => 'spring' } } };
    await TestBed.configureTestingModule({
      imports: [page],
      providers: [provideRouter([]), { provide: ActivatedRoute, useValue: route }],
    }).compileComponents();
    shown = TestBed.createComponent(page);
    shown.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    shown.detectChanges();
    return (shown.nativeElement as HTMLElement).textContent ?? '';
  }

  const status = (code: number) => (): Promise<unknown> =>
    Promise.resolve({
      ok: false,
      status: code,
      json: () => Promise.resolve({ error: 'We couldn’t find that event. It may have been deleted.' }),
    });

  describe.each(PAGES)('%s', (_name, page, unavailable, missing) => {
    it.each([429, 500, 502])('a %i offers another try', async (code) => {
      const text = await textFor(page, status(code));
      expect(text).toContain(unavailable);
      expect(text).toContain('Try again');
      expect(text).not.toContain(missing);
    });

    it('a lost connection offers another try', async () => {
      expect(await textFor(page, () => Promise.reject(new TypeError('Failed to fetch')))).toContain(unavailable);
    });

    it('a 404 does not', async () => {
      expect(await textFor(page, status(404))).not.toContain(unavailable);
    });
  });

  it('loads the page again when the visitor asks for another try', async () => {
    const down = { ok: false, status: 502, json: () => Promise.resolve({}) };
    const closed = { ok: true, status: 200, json: () => Promise.resolve({ status: 'closed', orgName: 'Riverton' }) };
    const replies = [down, closed];
    await textFor(PublicFormComponent, () => Promise.resolve(replies.shift()));
    shown.nativeElement.querySelector('button').click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    shown.detectChanges();
    expect(shown.nativeElement.textContent).toContain('Riverton isn’t taking new responses');
  });

  it.each([
    ['closed', { status: 'closed', orgName: 'Riverton', name: 'Phone bank' }],
    ['past', { event: SHIFT, orgName: 'Riverton', isPast: true }],
    ['full', { event: SHIFT, orgName: 'Riverton', isFull: true }],
    ['open', { event: SHIFT, orgName: 'Riverton' }],
  ])('a volunteer shift that is %s is never called an event', async (_state, answer) => {
    const reply = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
    const text = await textFor(PublicEventComponent, reply, { kind: 'volunteer' });
    expect(text).toContain('Phone bank');
    expect(text).toContain('Riverton');
    expect(text).not.toMatch(/\bevent|registration/i);
  });

  it.each([404, 500])('a volunteer shift that answers %i is not called an event', async (code) => {
    const text = await textFor(PublicEventComponent, status(code), { kind: 'volunteer' });
    expect(text).toContain('hift');
    expect(text).not.toMatch(/\bevent/i);
  });

  it.each([
    ['GBP', '£25.00'],
    ['EUR', '€25.00'],
  ])('an event page shows ticket prices in the currency the server sends (%s)', async (currency, price) => {
    const event = { name: 'Rally', start_time: '2027-01-05T18:00:00Z', end_time: '2027-01-05T20:00:00Z', fields: [] };
    const tickets = [
      { name: 'Standard', price_cents: 2500 },
      { name: 'Student', price_cents: 0 },
    ];
    const text = await textFor(PublicEventComponent, () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ event, tickets, currency }) }),
    );
    expect(text).toContain(price);
    expect(text).toContain('Free');
    expect(text).not.toContain('$');
  });

  // X1:FE-05: the times were those of the visitor's own zone (here Toronto, see vite.config.ts).
  it.each([
    ['America/Los_Angeles', 'Tuesday, January 5, 2027 · 6:00 PM – 8:00 PM PST'],
    ['Europe/Berlin', 'Wednesday, January 6, 2027 · 3:00 AM – 5:00 AM GMT+1'],
    // An answer without a zone: the one the server uses when a workspace has set none.
    [undefined, 'Tuesday, January 5, 2027 · 9:00 PM – 11:00 PM EST'],
  ])('shows event times on the clock of a workspace in %s, with the zone named', async (timeZone, times) => {
    const ev = { name: 'Rally', slug: 'rally', start_time: '2027-01-06T02:00:00Z', end_time: '2027-01-06T04:00:00Z' };
    const answer = { event: { ...ev, fields: [] }, events: [ev], timeZone };
    const reply = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
    expect(await textFor(PublicEventComponent, reply)).toContain(times);
    TestBed.resetTestingModule();
    expect(await textFor(PublicVolunteerListComponent, reply)).toContain(times);
  });

  it('says a form is closed only when the server says so', async () => {
    const text = await textFor(PublicFormComponent, () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ status: 'closed', orgName: 'Org' }) }),
    );
    expect(text).toContain('This form is closed');
  });

  // X1:FE-04: an event of an archived campaign.
  it('says that registration is closed when the server says so', async () => {
    const answer = { status: 'closed', orgName: 'Riverton', name: 'Rally' };
    const text = await textFor(PublicEventComponent, () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) }),
    );
    expect(text).toContain('Registration is closed');
    expect(text).toContain('Riverton isn’t taking registrations for Rally.');
    expect(text).not.toContain('Confirm RSVP');
  });
});
