import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
  [
    'volunteer list',
    PublicVolunteerListComponent,
    'We couldn’t load volunteer opportunities',
    'Organization not found',
  ],
];

describe('public page load states', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function textFor(page: Type<unknown>, reply: () => Promise<unknown>): Promise<string> {
    globalThis.fetch = vi.fn().mockImplementation(reply) as unknown as typeof fetch;
    const route = { snapshot: { data: {}, paramMap: { get: (): string => 'spring' } } };
    await TestBed.configureTestingModule({
      imports: [page],
      providers: [provideRouter([]), { provide: ActivatedRoute, useValue: route }],
    }).compileComponents();
    const fixture = TestBed.createComponent(page);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  const status = (code: number) => (): Promise<unknown> =>
    Promise.resolve({ ok: false, status: code, json: () => Promise.resolve({ error: 'Event not found.' }) });

  describe.each(PAGES)('%s', (_name, page, unavailable, missing) => {
    it.each([429, 500, 502])('a %i asks the visitor to refresh', async (code) => {
      const text = await textFor(page, status(code));
      expect(text).toContain(unavailable);
      expect(text).toContain('Refresh the page to try again.');
      expect(text).not.toContain(missing);
    });

    it('a lost connection asks the visitor to refresh', async () => {
      expect(await textFor(page, () => Promise.reject(new TypeError('Failed to fetch')))).toContain(unavailable);
    });

    it('a 404 does not', async () => {
      expect(await textFor(page, status(404))).not.toContain(unavailable);
    });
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

  it('says a form is closed only when the server says so', async () => {
    const text = await textFor(PublicFormComponent, () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ status: 'closed', orgName: 'Org' }) }),
    );
    expect(text).toContain('This form is closed');
  });
});
