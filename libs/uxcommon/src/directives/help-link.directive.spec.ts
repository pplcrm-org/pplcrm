import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { HelpLink } from './help-link.directive';

@Component({
  imports: [HelpLink],
  template: `<a pcHelpLink="import">Import guide</a><a pcHelpLink>Help center</a>`,
})
class Host {}

describe('HelpLink', () => {
  it('opens the web page of the article, or the list of articles, in a new tab', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://pplcrm.com/docs/import',
      'https://pplcrm.com/docs',
    ]);
    expect(links.every((a) => a.target === '_blank' && a.rel === 'noopener')).toBe(true);
  });
});
