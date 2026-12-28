import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { DocsHome } from './docs-home';

describe('DocsHome search', () => {
  function search(text: string): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(DocsHome);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const input = page.querySelector('input');
    if (!input) throw new Error('the search box is missing');
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    return page;
  }

  it('lists the guides that match, each linked to its page', () => {
    const page = search('newsletter');
    expect(page.textContent).toContain('Create and send a newsletter');
    expect(page.querySelector('a[href="/docs/newsletters"]')).not.toBeNull();
  });

  it('says when no guide matches', () => {
    expect(search('zzz-not-a-topic').textContent).toContain('No guides match');
  });
});
