import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { PublicPage } from './public-page';

@Component({
  selector: 'pc-test-host',
  imports: [PublicPage],
  template: `<pc-public-page [orgName]="org" [loading]="loading"><h1>Rally</h1></pc-public-page>`,
})
class Host {
  protected org = 'Riverside Votes';
  protected loading = false;
}

describe('PublicPage', () => {
  it('names the organization before the content of the page', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Riverside Votes');
    expect(text.indexOf('Riverside Votes')).toBeLessThan(text.indexOf('Rally'));
  });
});
