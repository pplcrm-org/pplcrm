import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { AUDIENCE_NAV, SIGNUP_URL } from '../ui/site-nav';
import { HomePage } from './home-page';
import { environment } from '../../environments/environment';

describe('Home and audience pages', () => {
  for (const { id, path } of [{ id: null, path: '/' }, ...AUDIENCE_NAV]) {
    it('keeps signup and structured data aligned on ' + path, () => {
      TestBed.configureTestingModule({
        imports: [HomePage],
        providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { snapshot: { data: { audience: id } } } }],
      });
      const fixture = TestBed.createComponent(HomePage);
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;
      const urls = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href*="/signup"]'), (link) => link.href);
      expect(urls.length).toBeGreaterThanOrEqual(2);
      expect([...new Set(urls)]).toEqual([id ? SIGNUP_URL + '?for=' + id : SIGNUP_URL]);
      expect(host.querySelectorAll('h1')).toHaveLength(1);
      expect(host.querySelectorAll('main nav [aria-current]')).toHaveLength(id ? 1 : 0);
      expect(host.querySelectorAll('.network-hero input[aria-label="Pause background animation"]')).toHaveLength(
        id ? 0 : 1,
      );
      expect(host.querySelectorAll('.hero-canvas')).toHaveLength(id ? 1 : 0);
      const schema = document.head.querySelector('script[data-seo="software"]');
      expect(schema?.textContent).toContain('"url":"' + environment.siteUrl + path + '"');
      fixture.destroy();
      expect(schema?.isConnected).toBe(false);
    });
  }
});
