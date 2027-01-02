import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PublicEventComponent } from './public-event';

const EVENT = {
  name: 'Spring BBQ',
  description: null,
  location_address: null,
  start_time: '2027-05-01T16:00:00Z',
  end_time: '2027-05-01T18:00:00Z',
  capacity: 10,
  contact_email: null,
  contact_phone: null,
  is_private: false,
  fields: ['first_name:required', 'mobile'],
};

/** The page where a visitor without an account registers. Loading it is covered in public-page-load-states.spec. */
describe('registering on the public event page', () => {
  const answer = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    json: () => Promise.resolve(body),
  });

  afterEach(() => vi.unstubAllGlobals());

  /** Opens the page. The first request answers with the event, every later one with `reply`. */
  async function open(kind: 'event' | 'volunteer', config: object, reply: () => Promise<unknown>) {
    const fetched = vi
      .fn<(url: string, init?: RequestInit) => Promise<unknown>>()
      .mockResolvedValueOnce(answer(200, { orgName: 'Friends of the Park', event: EVENT, ...config }))
      .mockImplementation(reply);
    vi.stubGlobal('fetch', fetched);
    const route = { snapshot: { data: { kind }, paramMap: { get: () => 'spring-bbq' } } };
    TestBed.configureTestingModule({
      imports: [PublicEventComponent],
      providers: [provideRouter([]), { provide: ActivatedRoute, useValue: route }],
    });
    const fixture = TestBed.createComponent(PublicEventComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text(fixture)).toContain('Spring BBQ');
    });
    return { fixture, posts: () => fetched.mock.calls.filter(([, init]) => init?.method === 'POST') };
  }

  const root = (fixture: ComponentFixture<unknown>) => fixture.nativeElement as HTMLElement;
  const text = (fixture: ComponentFixture<unknown>) => root(fixture).textContent ?? '';

  function type(fixture: ComponentFixture<unknown>, key: string, value: string): void {
    const input = root(fixture).querySelector<HTMLInputElement>(`[data-answer="${key}"]`);
    if (!input) throw new Error(`The page has no field ${key}.`);
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  function submit(fixture: ComponentFixture<unknown>): void {
    root(fixture)
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  describe('opened from a private preview link', () => {
    afterEach(() => window.history.replaceState(null, '', '/'));

    it('asks for the event with the word of the link, says it is a preview, and sends nothing', async () => {
      window.history.replaceState(null, '', '/e/spring-bbq?preview=a-secret-word');
      const { fixture, posts } = await open('event', { preview: true }, () => Promise.resolve(answer(200, {})));
      const asked = String(vi.mocked(fetch).mock.calls[0]?.[0]);
      expect(asked).toMatch(/\/api\/event-pages\/e\/spring-bbq\?(t=[^&]+&)?preview=a-secret-word$/);
      expect(root(fixture).querySelector('[data-testid="preview-bar"]')?.textContent).toContain('Private preview.');
      expect(root(fixture).querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
      expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, nofollow');

      type(fixture, 'first_name', 'Ada');
      submit(fixture);
      await fixture.whenStable();
      expect(posts()).toHaveLength(0);
    });

    it('is an ordinary page when the event is published, whatever the address says', async () => {
      window.history.replaceState(null, '', '/e/spring-bbq?preview=a-secret-word');
      const { fixture } = await open('event', {}, () => Promise.resolve(answer(200, {})));
      expect(root(fixture).querySelector('[data-testid="preview-bar"]')).toBeNull();
      expect(root(fixture).querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    });
  });

  it.each([
    ['event', '/api/event-pages/rsvp/spring-bbq', 'You’re registered!'],
    ['volunteer', '/api/events/signup/spring-bbq', 'You’re signed up!'],
  ] as const)('sends the answers of an %s once, also after a double click', async (kind, path, thanks) => {
    const { fixture, posts } = await open(kind, {}, () => Promise.resolve(answer(200, {})));
    type(fixture, 'first_name', 'Amy');
    type(fixture, 'email', 'amy@example.org');
    type(fixture, 'mobile', '613 555 0100');

    submit(fixture);
    submit(fixture);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text(fixture)).toContain(thanks);
    });
    expect(posts()).toHaveLength(1);
    const [url, init] = posts()[0] ?? [];
    expect(new URL(String(url), 'https://example.org').pathname).toBe(path);
    expect(JSON.parse(String(init?.body))).toEqual({
      first_name: 'Amy',
      email: 'amy@example.org',
      mobile: '613 555 0100',
    });
  });

  it('sends nothing without the required answers, and says which are missing', async () => {
    const { fixture, posts } = await open('event', {}, () => Promise.resolve(answer(200, {})));
    type(fixture, 'mobile', '613 555 0100');

    submit(fixture);

    expect(posts()).toHaveLength(0);
    const wrong = [...root(fixture).querySelectorAll('[aria-invalid="true"]')];
    expect(wrong.map((field) => field.getAttribute('data-answer'))).toEqual(['first_name', 'email']);
  });

  it('does not thank a visitor whose registration was refused, and keeps the answers for another try', async () => {
    let status = 400;
    const refusal = { error: 'This event is full.' };
    const { fixture, posts } = await open('event', {}, () => Promise.resolve(answer(status, refusal)));
    type(fixture, 'first_name', 'Amy');
    type(fixture, 'email', 'amy@example.org');

    submit(fixture);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root(fixture).querySelector('[role="alert"]')?.textContent).toContain('This event is full.');
    });
    expect(text(fixture)).not.toContain('You’re registered!');
    expect(root(fixture).querySelector<HTMLInputElement>('[data-answer="email"]')?.value).toBe('amy@example.org');

    status = 200;
    submit(fixture);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text(fixture)).toContain('You’re registered!');
    });
    expect(posts()).toHaveLength(2);
  });

  it('tells a visitor who lost the connection to ask before registering again', async () => {
    const { fixture } = await open('event', {}, () => Promise.reject(new Error('offline')));
    type(fixture, 'first_name', 'Amy');
    type(fixture, 'email', 'amy@example.org');

    submit(fixture);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text(fixture)).toContain('Check with the organizer before trying again.');
    });
    expect(text(fixture)).not.toContain('You’re registered!');
  });

  it.each([
    ['is full', { isFull: true, remaining: 0 }, 'No spots are left'],
    ['has passed', { isPast: true }, 'registration is closed'],
  ])('offers no form for an event that %s', async (_name, config, reason) => {
    const { fixture } = await open('event', config, () => Promise.resolve(answer(200, {})));
    expect(text(fixture)).toContain(reason);
    expect(root(fixture).querySelector('form')).toBeNull();
  });
});
