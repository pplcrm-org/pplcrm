import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';

import { appRoutes } from '../app.routes';
import { isPublicRoute } from './public-routes';
import { documentLocation } from './session-end';

describe('old help addresses in the app', () => {
  // No session is set up here: a reader who is not signed in is sent to the article too, not to the sign-in page.
  it.each([
    ['/help/import', 'https://pplcrm.com/docs/import'],
    ['/help', 'https://pplcrm.com/docs'],
  ])('%s continues to the website', async (address, page) => {
    const replace = vi.spyOn(documentLocation, 'replace').mockReturnValue();
    TestBed.configureTestingModule({ providers: [provideRouter([...appRoutes])] });
    await TestBed.inject(Router).navigateByUrl(address);
    expect(replace).toHaveBeenCalledExactlyOnceWith(page);
    replace.mockRestore();
    // Otherwise the session check at start-up loads the sign-in page at the same time.
    expect(isPublicRoute(address)).toBe(true);
  });
});
