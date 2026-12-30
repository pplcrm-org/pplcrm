import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, RouteReuseStrategy, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { appRoutes } from '../app.routes';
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
