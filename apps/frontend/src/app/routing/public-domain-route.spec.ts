import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UrlSegment, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { appRoutes } from '../app.routes';
import * as publicPages from '../shared/public-pages';
import { isSupporterPage, publicDomainNotFoundRoute } from './public-domain-route';

const PUBLIC_DOMAIN = vi.hoisted(() => ({ value: false }));
vi.mock('../shared/public-pages', async (original) => ({
  ...(await original<typeof publicPages>()),
  isPublicDomain: (): boolean => PUBLIC_DOMAIN.value,
}));

@Component({ template: 'staff app' })
class StaffApp {}

const segments = (path: string): UrlSegment[] =>
  path
    .split('/')
    .filter(Boolean)
    .map((part) => new UrlSegment(part, {}));

async function textAt(path: string): Promise<string> {
  TestBed.configureTestingModule({
    providers: [provideRouter([publicDomainNotFoundRoute, { path: '**', component: StaffApp }])],
  });
  const harness = await RouterTestingHarness.create(path);
  return harness.fixture.nativeElement.textContent;
}

describe('addresses on the public domains', () => {
  it.each(['/', '/dashboard', '/signin', '/people/1', '/f', '/f/spring/more', '/volunteer/x', '/constructor'])(
    '%s is not found, and opens neither the staff app nor the sign-in page',
    async (path) => {
      PUBLIC_DOMAIN.value = true;
      const text = await textAt(path);
      expect(text).toContain('Page not found');
      expect(text).not.toContain('staff app');
    },
  );

  it('leaves the staff domain as it is', async () => {
    PUBLIC_DOMAIN.value = false;
    expect(await textAt('/dashboard')).toContain('staff app');
  });

  it('comes before every other route', () => {
    expect(appRoutes[0]).toBe(publicDomainNotFoundRoute);
  });

  it.each(['f/:slug', 'e/:slug', 'v/:slug', 'g', 'g/:token', 'volunteer', 'confirm-subscription'])(
    'lets the supporter page %s open',
    (path) => {
      expect(appRoutes.some((route) => route.path === path)).toBe(true);
      expect(isSupporterPage(segments(path))).toBe(true);
    },
  );
});
