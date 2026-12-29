import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { appRoutes } from '../app.routes';
import { buildDocsPage } from './build-docs-page';

describe('the page of a docs article', () => {
  const open = async (address: string): Promise<HTMLElement> => {
    TestBed.configureTestingModule({ providers: [provideRouter(appRoutes, withComponentInputBinding())] });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(address);
    if (!harness.routeNativeElement) throw new Error('no page');
    return harness.routeNativeElement;
  };

  afterEach(() => vi.unstubAllGlobals());

  it('downloads that article only, and shows it with its links', async () => {
    const fetched = vi.fn().mockResolvedValue(new Response(JSON.stringify(buildDocsPage('import'))));
    vi.stubGlobal('fetch', fetched);
    const page = await open('/docs/import');
    expect(fetched).toHaveBeenCalledExactlyOnceWith('/docs/import.json');
    expect(page.querySelector('h1')?.textContent).toContain('Import from CSV');
    expect(page.textContent).toContain('Import, export & data quality');
    expect(page.querySelector('nav[aria-label="More in this topic"] a')).not.toBeNull();
  });

  it('opens the list of guides for an article that does not exist', async () => {
    // What the host answers for an address it does not know.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<!doctype html><title>Home</title>')));
    await open('/docs/not-a-guide');
    expect(TestBed.inject(Router).url).toBe('/docs');
  });
});
