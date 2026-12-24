import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';

import { SetupReturnBar, keepSetup } from './setup-return-bar';

@Component({ template: '' })
class EmptyPage {}

describe('the bar that leads back to the go-live wizard', () => {
  let router: Router;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: '**', component: EmptyPage }])] });
    router = TestBed.inject(Router);
  });

  it('stays through the pages of an import that started in the wizard', async () => {
    const fixture = TestBed.createComponent(SetupReturnBar);
    const text = (): string => {
      fixture.detectChanges();
      return fixture.nativeElement.textContent;
    };

    await router.navigateByUrl('/imports/new?setup=1&type=people');
    expect(text()).toContain('Back to setup');

    await router.navigate(['/imports/new'], { queryParams: { ...keepSetup(router), type: 'companies' } });
    expect(router.url).toBe('/imports/new?setup=1&type=companies');
    expect(text()).toContain('Back to setup');

    await router.navigate(['/companies'], { queryParams: keepSetup(router) });
    expect(router.url).toBe('/companies?setup=1');
    expect(text()).toContain('Back to setup');
  });

  it('adds nothing for a user who did not come from the wizard', async () => {
    await router.navigateByUrl('/imports/new?type=people');

    expect(keepSetup(router)).toEqual({});
  });
});
