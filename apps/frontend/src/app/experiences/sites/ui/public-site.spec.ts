import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { defaultSiteContent } from '@common';

import { PublicSiteComponent, readPublicSite } from './public-site';

const SITE = {
  orgName: 'Riverside',
  tenantSlug: 'riverside',
  template: 'office',
  accent: '#23427A',
  content: { ...defaultSiteContent('office'), headline: 'How can we help?' },
  mainFormSlug: null,
  updatesFormSlug: null,
  donationSlug: null,
  showEvents: false,
  showShifts: false,
  canonicalUrl: 'https://riverside.pplforms.com/',
};

function answer(status: number, body: unknown = {}): unknown {
  return { ok: status >= 200 && status < 300, status, json: (): Promise<unknown> => Promise.resolve(body) };
}

describe('the front page of an organization’s public address', () => {
  let fixture: ComponentFixture<PublicSiteComponent>;
  let root: HTMLElement;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [PublicSiteComponent],
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): null => null } } } }],
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function open(...answers: unknown[]): Promise<ReturnType<typeof vi.fn>> {
    const fetchMock = vi.fn();
    for (const next of answers) fetchMock.mockResolvedValueOnce(next);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    fixture = TestBed.createComponent(PublicSiteComponent);
    root = fixture.nativeElement;
    await settle();
    return fetchMock;
  }

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  }

  it('shows the published website and names the browser tab after it', async () => {
    const fetchMock = await open(answer(200, SITE));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/site');
    expect(root.querySelector('.pc-site')?.getAttribute('data-site')).toBe('office');
    expect(root.textContent).toContain('How can we help?');
    expect(document.title).toContain('Riverside');
  });

  describe('opened from a private preview link', () => {
    beforeEach(() => window.history.replaceState(null, '', '/?preview=a-secret-word'));
    afterEach(() => window.history.replaceState(null, '', '/'));

    it('asks for the site with the word of the link, and says it is a preview', async () => {
      const fetchMock = await open(answer(200, SITE));
      expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/site\?(t=[^&]+&)?preview=a-secret-word$/);
      expect(root.querySelector('[data-testid="preview-bar"]')?.textContent).toContain('Private preview.');
      expect(root.querySelector('.pc-site')?.getAttribute('data-site')).toBe('office');
      // A page that may not be public is not for search engines.
      expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, nofollow');
    });

    it('says “Page not found” for a link that was turned off', async () => {
      await open(answer(404, { error: 'There is no website at this address.' }));
      expect(root.textContent).toContain('Page not found');
      expect(root.querySelector('[data-testid="preview-bar"]')).toBeNull();
    });
  });

  it('shows no preview bar on an ordinary visit', async () => {
    await open(answer(200, SITE));
    expect(root.querySelector('[data-testid="preview-bar"]')).toBeNull();
  });

  const robots = (): string | null | undefined =>
    document.head.querySelector('meta[name="robots"]')?.getAttribute('content');

  it('lets search engines list a published website, under its one address', async () => {
    await open(answer(200, SITE));
    expect(robots()).toBe('index, follow');
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      'https://riverside.pplforms.com/',
    );
  });

  it('keeps search engines away from an address with no published website', async () => {
    await open(answer(404, { error: 'There is no website at this address.' }));
    expect(robots()).toBe('noindex, nofollow');
  });

  it('says “Page not found” for an organization with no published website', async () => {
    await open(answer(404, { error: 'There is no website at this address.' }));
    expect(root.querySelector('.pc-site')).toBeNull();
    expect(root.textContent).toContain('Page not found');
  });

  it.each([429, 500, 502])('on a %s, offers to try again and does not call the page missing', async (status) => {
    await open(answer(status), answer(200, SITE));
    expect(root.textContent).toContain('We couldn’t load this page');
    expect(root.textContent).not.toContain('Page not found');

    const retry = Array.from(root.querySelectorAll('button')).find((b) => /try again/i.test(b.textContent ?? ''));
    retry?.click();
    await settle();
    expect(root.textContent).toContain('How can we help?');
  });

  it('offers to try again when the answer is not a website', async () => {
    await open(answer(200, { template: 'storefront' }));
    expect(root.textContent).toContain('We couldn’t load this page');
  });
});

describe('reading a website from the server', () => {
  it('takes a complete site as it is', () => {
    expect(readPublicSite(SITE)).toEqual(SITE);
  });

  it.each([null, 'site', [], {}, { ...SITE, template: 'storefront' }, { ...SITE, tenantSlug: '' }])(
    'refuses %j',
    (value) => {
      expect(readPublicSite(value)).toBeNull();
    },
  );

  it('falls back to the template’s own colour and drops what it does not know', () => {
    const read = readPublicSite({ ...SITE, accent: 'red', mainFormSlug: 7, showEvents: 'yes', extra: true });
    expect(read).toMatchObject({ accent: '#0B5560', mainFormSlug: null, showEvents: false });
    expect(read).not.toHaveProperty('extra');
  });
});
