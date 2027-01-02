import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicFormComponent } from './public-form';

/**
 * The public form page is the one place in the product that assigns an API-supplied string to
 * `window.location.href` — a raw navigation Angular's sanitizer never inspects. A `javascript:`
 * value arriving in the submit response would execute as script on the workspace's own public
 * form origin, so the component re-checks the value at the sink even though the server filters it
 * too. These specs pin that check.
 *
 * **How navigation is observed, and its one limit.** `window.location` cannot be replaced in the
 * jsdom this repo runs — `Object.defineProperty`, `vi.spyOn(window, 'location', 'get')` and
 * `vi.stubGlobal('location', …)` all throw `Cannot redefine property` — and `public-form.ts` has no
 * `redirectTo()` seam of the kind `billing-settings.ts` uses. What jsdom does perform for real is a
 * same-document fragment navigation, so the accept case redirects to a `#fragment` on the current
 * document and asserts `window.location.href` actually changed.
 *
 * The refuse case cannot be asserted that way, because jsdom never performs a `javascript:`
 * navigation either. It is asserted two ways instead: `window.location.href` is unchanged, and the
 * page lands on the thank-you state — which is the branch the component only reaches by refusing
 * the value, and which goes red if the check is removed.
 */

const FIELDS = [{ key: 'email', label: 'Email', type: 'text', on: true, required: true }];

const FORM_CONFIG = {
  status: 'open',
  orgName: 'Spec Org',
  form: {
    id: 'form-1',
    name: 'Join us',
    description: null,
    submit_label: 'Send',
    thanks_title: 'Thanks!',
    thanks_body: 'Your response has been recorded.',
    redirect_url: null,
    fields: FIELDS,
  },
};

function jsonResponse(body: unknown): unknown {
  return { ok: true, status: 200, json: (): Promise<unknown> => Promise.resolve(body) };
}

/** Lets every pending promise in the component's fetch chain settle. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('PublicFormComponent — post-submit redirect', () => {
  let fixture: ComponentFixture<PublicFormComponent>;
  let component: any;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PublicFormComponent],
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): string => 'join-us' } } } }],
    }).compileComponents();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  /**
   * Renders the page, fills in the one required field, and submits — with the submit response
   * carrying `redirectUrl`. Reports the page state the component settled on and the browser
   * address before and after, so a caller can assert on either.
   */
  async function submitWithRedirect(
    redirectUrl: unknown,
  ): Promise<{ state: string; hrefBefore: string; hrefAfter: string }> {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(FORM_CONFIG))
      .mockResolvedValueOnce(jsonResponse({ success: true, redirect_url: redirectUrl }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    fixture = TestBed.createComponent(PublicFormComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    // `ngOnInit` fires `void this.load()`, a bare promise chain the fixture does not track, so
    // `whenStable()` alone returns before the config has landed.
    await flushMicrotasks();
    fixture.detectChanges();

    // The config must have loaded, or the submit below would be a no-op and every assertion
    // downstream would pass for the wrong reason.
    expect(component.state()).toBe('open');

    component.setValue('email', 'visitor@example.com');
    const hrefBefore = window.location.href;
    await component.submit();

    // No branch here goes through the error path; if one did, "not thanks" would be meaningless.
    expect(component.submitError()).toBeNull();
    return { state: component.state(), hrefBefore, hrefAfter: window.location.href };
  }

  const REFUSED = [
    'javascript:alert(document.domain)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'https://accounts.example.org@evil.test/',
    'not a url at all',
  ];

  it.each(REFUSED)('does not navigate to %s — it shows the thank-you state instead', async (value) => {
    const res = await submitWithRedirect(value);

    expect(res.state).toBe('thanks');
    expect(res.hrefAfter).toBe(res.hrefBefore);
  });

  it('shows the thank-you state when there is no redirect at all', async () => {
    const res = await submitWithRedirect(null);

    expect(res.state).toBe('thanks');
    expect(res.hrefAfter).toBe(res.hrefBefore);
  });

  it('navigates when the value is an ordinary http URL', async () => {
    // jsdom refuses cross-document navigation, so a real destination could only ever be asserted
    // indirectly. A same-document fragment URL is the one navigation jsdom performs for real, and
    // it is an ordinary `http:` URL as far as the guard is concerned — so this asserts the browser
    // address actually changed, not merely that a branch was taken. The full set of schemes and
    // URL shapes the guard accepts is covered where the guard itself lives, in
    // libs/common/src/lib/schemas/web-forms.schema.spec.ts; both callers run the same function.
    const target = `${window.location.origin}${window.location.pathname}#redirected`;

    const res = await submitWithRedirect(target);

    expect(res.hrefAfter).toBe(target);
    expect(res.hrefAfter).not.toBe(res.hrefBefore);
    // The thank-you state is never reached: the component navigates and returns.
    expect(res.state).toBe('open');
  });

  // X1:FE-11. The browser needs a moment to leave the page, and the form stays usable meanwhile.
  it('sends the response once when the visitor clicks again while the next page is loading', async () => {
    await submitWithRedirect(`${window.location.origin}${window.location.pathname}#next`);
    fixture.detectChanges();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button[type="submit"]');
    expect(button.disabled).toBe(true);

    await component.submit();
    // The form's settings, then one response.
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('can send again when the visitor comes back with the Back button', async () => {
    await submitWithRedirect(`${window.location.origin}${window.location.pathname}#next`);
    const show = (persisted: boolean): boolean => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
      return component.submitting();
    };
    // The browser says this on every first load too; only `persisted` means the page was kept as it was.
    expect(show(false)).toBe(true);
    expect(show(true)).toBe(false);
  });
});

describe('PublicFormComponent — a visitor who cannot see the page', () => {
  const fields = [
    { key: 'full_name', label: 'Full name', type: 'text', on: true, required: true },
    { key: 'email', label: 'Email', type: 'text', on: true, required: true, help: 'We reply here.' },
    { key: 'mobile', label: 'Mobile phone', type: 'text', on: true, required: false },
    {
      key: 'help_with',
      label: 'How can you help?',
      type: 'checks',
      on: true,
      required: true,
      options: ['Calls', 'Doors'],
    },
    { key: 'yard_sign', label: 'I would like a yard sign', type: 'checkbox', on: true, required: false },
    { key: 'comments', label: 'Anything else?', type: 'area', on: true, required: false },
  ];
  const originalFetch = globalThis.fetch;
  let fixture: ComponentFixture<PublicFormComponent>;
  let fetchMock: ReturnType<typeof vi.fn>;
  const page = (): HTMLElement => fixture.nativeElement;

  beforeEach(async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ...FORM_CONFIG, form: { ...FORM_CONFIG.form, fields } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await TestBed.configureTestingModule({
      imports: [PublicFormComponent],
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): string => 'join-us' } } } }],
    }).compileComponents();
    fixture = TestBed.createComponent(PublicFormComponent);
    document.body.appendChild(page()); // focus only works on attached elements
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();
  });

  afterEach(() => {
    page().remove();
    globalThis.fetch = originalFetch;
  });

  const control = (label: string): HTMLInputElement => {
    const found = Array.from(page().querySelectorAll('label')).find((el) => el.textContent?.trim().startsWith(label));
    const el = found && page().querySelector<HTMLInputElement>(`#${found.htmlFor}`);
    if (!el) throw new Error(`No control for ${label}`);
    return el;
  };
  const describedBy = (el: Element | null): string =>
    (el?.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
      .join(' ');
  const answer = (label: string, value: string): void => {
    control(label).value = value;
    control(label).dispatchEvent(new Event('input'));
  };
  const submit = async (): Promise<void> => {
    page()
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
  };

  it('connects every label, says what is required, and groups the checkboxes', () => {
    expect(control('Full name').getAttribute('aria-required')).toBe('true');
    expect(control('Anything else?').tagName).toBe('TEXTAREA');
    expect(control('Anything else?').getAttribute('aria-required')).toBe('false');
    expect(describedBy(control('Email'))).toBe('We reply here.');

    const group = page().querySelector('fieldset');
    expect(group?.querySelector('legend')?.textContent).toContain('How can you help?');
    expect(group?.querySelector('legend')?.textContent).toContain('(required)');
    expect(group?.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
  });

  it('offers saved contact details and the right keyboard', () => {
    expect([control('Email').type, control('Email').autocomplete]).toEqual(['email', 'email']);
    expect([control('Mobile phone').type, control('Mobile phone').autocomplete]).toEqual(['tel', 'tel']);
    expect(control('Full name').autocomplete).toBe('name');
  });

  it('moves the cursor to the first empty required field, connected to its error', async () => {
    await submit();
    expect(document.activeElement).toBe(control('Full name'));
    expect(control('Full name').getAttribute('aria-invalid')).toBe('true');
    expect(describedBy(control('Full name'))).toBe('Full name is required.');
    expect(fetchMock).toHaveBeenCalledTimes(1); // the form itself, no submission
  });

  it('moves the cursor to an incomplete email address and does not send it', async () => {
    answer('Full name', 'Robin Park');
    answer('Email', 'robin@');
    page().querySelector<HTMLInputElement>('fieldset input')?.click();
    await submit();
    expect(document.activeElement).toBe(control('Email'));
    expect(describedBy(control('Email'))).toContain('Enter a complete email address');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('moves the cursor into a group of checkboxes that needs a choice', async () => {
    answer('Full name', 'Robin Park');
    answer('Email', 'robin@example.com');
    await submit();
    expect(document.activeElement).toBe(page().querySelector('fieldset input'));
    expect(describedBy(document.activeElement)).toBe('How can you help? is required.');
  });
});

describe('PublicFormComponent — opened from a private preview link', () => {
  const originalFetch = globalThis.fetch;
  let fixture: ComponentFixture<PublicFormComponent>;
  let fetchMock: ReturnType<typeof vi.fn>;
  const page = (): HTMLElement => fixture.nativeElement;

  async function open(answer: unknown, address: string): Promise<void> {
    window.history.replaceState(null, '', address);
    fetchMock = vi.fn().mockResolvedValue(jsonResponse(answer));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await TestBed.configureTestingModule({
      imports: [PublicFormComponent],
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): string => 'join-us' } } } }],
    }).compileComponents();
    fixture = TestBed.createComponent(PublicFormComponent);
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();
  }

  afterEach(() => {
    window.history.replaceState(null, '', '/');
    globalThis.fetch = originalFetch;
  });

  it('asks for the draft with the word of the link, says it is a preview, and sends nothing', async () => {
    await open({ ...FORM_CONFIG, preview: true }, '/f/join-us?preview=a-secret-word');
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/forms\/f\/join-us\?(t=[^&]+&)?preview=a-secret-word$/);
    expect(page().querySelector('[data-testid="preview-bar"]')?.textContent).toContain('Private preview.');
    const send = page().querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(send?.disabled).toBe(true);

    await (fixture.componentInstance as unknown as { submit(): Promise<void> }).submit();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, nofollow');
  });

  // The router sets the inputs it has no value for to undefined; the page then showed as a bare part of another page.
  it('is a whole page, with the organization’s name, when the router leaves its inputs undefined', async () => {
    await open(FORM_CONFIG, '/f/join-us');
    for (const name of ['embeddedSlug', 'tenant', 'definition', 'inert'])
      fixture.componentRef.setInput(name, undefined);
    fixture.detectChanges();
    expect(page().querySelector('pc-public-page')).not.toBeNull();
    expect(page().querySelector('h1')?.textContent).toContain('Join us');
    expect(document.title).toContain('Join us');
  });

  it('is the ordinary form once it is published, even from the old link', async () => {
    await open(FORM_CONFIG, '/f/join-us?preview=a-secret-word');
    expect(page().querySelector('[data-testid="preview-bar"]')).toBeNull();
    expect(page().querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it('sends no word when the address has none', async () => {
    await open(FORM_CONFIG, '/f/join-us');
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('preview=');
  });
});

describe('PublicFormComponent — as a part of the organization’s website', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse(FORM_CONFIG));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await TestBed.configureTestingModule({
      imports: [PublicFormComponent],
      // The address of a website has no form in it.
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): null => null } } } }],
    }).compileComponents();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function embed(inputs: Record<string, unknown>): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(PublicFormComponent);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('loads the form it is given, for the organization it is given', async () => {
    const root = await embed({ embeddedSlug: 'join us', tenant: 'riverside' });
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/forms\/f\/join%20us\?t=riverside$/);
    expect(root.querySelector('form')?.getAttribute('aria-label')).toBe('Join us');
  });

  it('is the form alone: no page around it and no heading of its own', async () => {
    const root = await embed({ embeddedSlug: 'join-us', tenant: 'riverside' });
    expect(root.querySelector('pc-public-page')).toBeNull();
    expect(root.querySelector('h1')).toBeNull();
    expect(root.querySelector('button[type="submit"]')?.textContent).toContain('Send');
  });

  it('keeps its field ids apart from another form on the same page', async () => {
    const first = await embed({ embeddedSlug: 'join-us', tenant: 'riverside' });
    const second = await embed({ embeddedSlug: 'news', tenant: 'riverside' });
    const idOf = (root: HTMLElement): string | undefined => root.querySelector('input')?.id;
    expect(idOf(first)).toBeTruthy();
    expect(idOf(first)).not.toBe(idOf(second));
  });

  it('sends nothing from a preview', async () => {
    const root = await embed({ embeddedSlug: 'join-us', tenant: 'riverside', inert: true });
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    expect(root.textContent).toContain('This is a preview. Nothing is sent from here.');
  });

  it.each([
    [
      'closed',
      jsonResponse({ status: 'closed', orgName: 'Spec Org' }),
      'This form isn’t taking new responses right now.',
    ],
    [
      'missing',
      { ok: false, status: 404, json: (): Promise<unknown> => Promise.resolve({}) },
      'This form isn’t available right now.',
    ],
  ])('says in one line, not a whole page, that the form is %s', async (_what, response, line) => {
    fetchMock.mockResolvedValue(response);
    const root = await embed({ embeddedSlug: 'join-us', tenant: 'riverside' });
    expect(root.querySelector('form')).toBeNull();
    expect(root.querySelector('pc-public-page')).toBeNull();
    expect(root.textContent?.trim()).toBe(line);
  });
});
