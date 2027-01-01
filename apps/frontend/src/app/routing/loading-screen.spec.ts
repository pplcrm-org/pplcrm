import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { environment } from '../../environments/environment.prod';
import { PUBLIC_ROUTE_PREFIXES } from './public-routes';

/** The script in index.html that decides what is shown until the app has loaded. */
const html = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(([, text]) =>
  text.includes('data-public-page'),
);

/** Whether the page at this address loads without the outline of the staff app. */
function loadsAsPublicPage(hostname: string, pathname: string): boolean {
  const setAttribute = vi.fn();
  new Function('location', 'document', script?.[1] ?? '')(
    { hostname, pathname },
    { documentElement: { setAttribute } },
  );
  return setAttribute.mock.calls.length > 0;
}

describe('the screen shown before the app has loaded', () => {
  it.each(PUBLIC_ROUTE_PREFIXES)('is neutral at %s in the staff app', (prefix) => {
    expect(loadsAsPublicPage('app.pplcrm.com', prefix.endsWith('/') ? `${prefix}spring` : prefix)).toBe(true);
  });

  it.each(['/', '/dashboard', '/people/12', '/forms', '/volunteer-access', '/events', '/givers'])(
    'is the staff outline at %s in the staff app',
    (path) => expect(loadsAsPublicPage('app.pplcrm.com', path)).toBe(false),
  );

  it('is neutral at every address of a public domain', () => {
    expect(loadsAsPublicPage(environment.publicBaseDomain, '/')).toBe(true);
    expect(loadsAsPublicPage(`riverton.${environment.publicBaseDomain}`, '/dashboard')).toBe(true);
  });

  it('is neutral at every address of an organization’s own domain', () => {
    expect(loadsAsPublicPage('www.riversidechurch.org', '/')).toBe(true);
    expect(loadsAsPublicPage('give.riversidechurch.org', '/dashboard')).toBe(true);
  });

  it.each(['app.pplcrm.com', 'pplcrm-app.pages.dev', 'preview-1.pplcrm-app.pages.dev', 'localhost', '127.0.0.1'])(
    'is the staff outline on %s, where the staff app is served',
    (host) => expect(loadsAsPublicPage(host, '/dashboard')).toBe(false),
  );

  it('agrees with the app about which domains the staff app is served on', () => {
    for (const staff of environment.staffDomains) {
      expect(loadsAsPublicPage(`app.${staff}`, '/dashboard')).toBe(false);
    }
  });
});
