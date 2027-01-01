import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, RouteReuseStrategy, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import type { OrgMode } from '@common';
import { appRoutes } from '../app.routes';
import { CORE_FEATURES } from '../features/feature-list';
import { SharedPageReuseStrategy } from '../ui/page-reuse';
import { AUDIENCE_NAV, SIGNUP_URL } from '../ui/site-nav';
import { HomePage } from './home-page';
import { environment } from '../../environments/environment';

describe('Home and audience pages', () => {
  for (const { id, path } of [{ id: null, path: '/' }, ...AUDIENCE_NAV]) {
    it('keeps signup and structured data aligned on ' + path, () => {
      TestBed.configureTestingModule({
        imports: [HomePage],
        providers: [
          provideRouter([]),
          { provide: ActivatedRoute, useValue: { data: of({ audience: id }), snapshot: { data: { audience: id } } } },
        ],
      });
      const fixture = TestBed.createComponent(HomePage);
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;
      const urls = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href*="/signup"]'), (link) => link.href);
      expect(urls.length).toBeGreaterThanOrEqual(2);
      expect([...new Set(urls)]).toEqual([id ? SIGNUP_URL + '?for=' + id : SIGNUP_URL]);
      expect(host.querySelectorAll('h1')).toHaveLength(1);
      const current = host.querySelector('.audience-bar [aria-current="page"]');
      expect(current?.getAttribute('href') ?? null).toBe(id ? path : null);
      expect(current?.getAttribute('data-audience') ?? null).toBe(id);
      const buttons = host.querySelectorAll('main .btn-primary');
      expect(Array.from(buttons, (button) => button.getAttribute('data-audience'))).toEqual([id]);
      expect(host.querySelectorAll('main nav [aria-current]')).toHaveLength(id ? 1 : 0);
      expect(host.querySelectorAll('.network-hero input[aria-label="Pause background animation"]')).toHaveLength(1);
      expect(host.querySelector('.hero-canvas')).toBeNull();
      const schema = document.head.querySelector('script[data-seo="software"]');
      expect(schema?.textContent).toContain('"url":"' + environment.siteUrl + path + '"');
      expect(host.querySelectorAll('#features')).toHaveLength(1);
      fixture.destroy();
      expect(schema?.isConnected).toBe(false);
    });
  }

  const open = (audience: OrgMode | null): HTMLElement => {
    TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { data: of({ audience }), snapshot: { data: { audience } } } },
      ],
    });
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    return fixture.nativeElement;
  };
  const words = (host: HTMLElement, selector: string): string =>
    host.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it.each([
    [null, 'Grassroots', '$49'],
    ['office', 'Movement', '$119'],
    ['campaign', 'Grassroots with the Campaign add-on', '$148'],
    ['nonprofit', 'Grassroots', '$49'],
    ['church', 'Grassroots', '$29'],
  ] as const)('prices the work that the page for %s is about', (audience, plan, total) => {
    const host = open(audience);
    expect(words(host, '[data-price] h3')).toBe(plan);
    expect(words(host, '[data-price] p')).toBe(`${total}a month, in US dollars`);
    expect(words(host, 'pc-price-band h2')).toContain(`${total} a month.`);
  });

  it('says what the plan and the add-on each cost on the page for campaigns', () => {
    expect(words(open('campaign'), '[data-price]')).toContain('Grassroots $49 + Campaign add-on $99');
  });

  it('names the cheaper plan on the page for offices, and what it lacks', () => {
    expect(words(open('office'), 'pc-price-band ul')).toContain(
      'Grassroots, $49 a month. Everything on this page except the shared inbox',
    );
  });

  it.each([
    [null, ['pc-chat-band'], ['pc-field-band']],
    ['office', ['pc-chat-band'], ['pc-field-band']],
    ['campaign', ['pc-field-band'], ['pc-chat-band']],
    ['nonprofit', [], ['pc-chat-band', 'pc-field-band']],
    ['church', [], ['pc-chat-band', 'pc-field-band']],
  ] as const)('shows the page for %s only the sections it uses', (audience, shown, hidden) => {
    const host = open(audience);
    for (const band of [...shown, 'pc-record-story', 'pc-questions-band', 'pc-feature-index', 'pc-price-band']) {
      expect(host.querySelectorAll(band)).toHaveLength(1);
    }
    for (const band of hidden) expect(host.querySelector(band)).toBeNull();
  });

  it('lists each feature with its plan, and leaves donations off the page for offices', () => {
    const features = (audience: OrgMode | null): (string | null)[] =>
      Array.from(open(audience).querySelectorAll('pc-feature-index li > a'), (link) => link.getAttribute('href'));
    const home = open(null);
    expect(home.querySelectorAll('pc-feature-index li > a')).toHaveLength(CORE_FEATURES.length);
    expect(home.querySelectorAll('pc-feature-index [data-plan]')).toHaveLength(CORE_FEATURES.length);
    TestBed.resetTestingModule();
    expect(features('office')).not.toContain('/features/fundraising');
    TestBed.resetTestingModule();
    expect(features('campaign')[0]).toBe('/canvassing');
    TestBed.resetTestingModule();
    expect(features('church')).not.toContain('/canvassing');
  });

  it.each(['/features', '/features/fundraising', '/canvassing', '/compare', '/pricing'])(
    'keeps the links to the audience pages off %s',
    async (path) => {
      TestBed.configureTestingModule({ providers: [provideRouter(appRoutes)] });
      const harness = await RouterTestingHarness.create(path);
      expect(harness.routeNativeElement?.querySelector('h1')).not.toBeNull();
      expect(harness.routeNativeElement?.querySelector('.audience-bar')).toBeNull();
    },
  );

  it('changes the content in place when the visitor picks another organization', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter(appRoutes), { provide: RouteReuseStrategy, useClass: SharedPageReuseStrategy }],
    });
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/', HomePage);
    const host = harness.routeNativeElement;
    const screenshot = host?.querySelector('pc-browser-frame img');
    const headings = new Set<string | null | undefined>();

    for (const { id, path } of [...AUDIENCE_NAV, { id: null, path: '/' }]) {
      expect(await harness.navigateByUrl(path, HomePage)).toBe(page);
      expect(harness.routeNativeElement).toBe(host);
      expect(host?.querySelector('pc-browser-frame img')).toBe(screenshot);
      headings.add(host?.querySelector('h1')?.textContent);
      expect(host?.querySelector('.audience-bar [aria-current="page"]')?.getAttribute('href') ?? null).toBe(
        id ? path : null,
      );
      expect(host?.querySelector('a[href*="/signup"]')?.getAttribute('href')).toBe(
        id ? SIGNUP_URL + '?for=' + id : SIGNUP_URL,
      );
      expect(host?.querySelector('a[href$="#features"]')?.getAttribute('href')).toBe(path + '#features');
      expect(document.head.querySelector('script[data-seo="software"]')?.textContent).toContain(
        '"url":"' + environment.siteUrl + path + '"',
      );
    }
    expect(headings.size).toBe(AUDIENCE_NAV.length + 1);
  });
});
