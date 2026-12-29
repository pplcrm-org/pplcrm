import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';

import { searchHelpIndex } from '@common/help-index';

import { DocsHome } from './docs-home';

describe('DocsHome search', () => {
  function search(text: string, focus = true): { page: HTMLElement; update: () => void } {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(DocsHome);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const input = page.querySelector('input');
    if (!input) throw new Error('the search box is missing');
    if (focus) input.dispatchEvent(new Event('focus'));
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    return { page, update: () => fixture.detectChanges() };
  }

  it('lists the guides that match, each linked to its page', () => {
    const { page } = search('newsletter', false);
    expect(page.textContent).toContain('Create and send a newsletter');
    expect(page.querySelector('a[href="/docs/newsletters"]')).not.toBeNull();
  });

  // No title, summary or keyword has these words.
  it('finds words that are only in the text of a guide, once the text has arrived', async () => {
    const words = '214 Alder';
    expect(searchHelpIndex(words)).toEqual([]);
    const { page, update } = search(words);
    await vi.waitFor(
      () => {
        update();
        expect(page.querySelector('a[href="/docs/search"]')).not.toBeNull();
      },
      { timeout: 10_000 },
    );
  }, 15_000);

  it('says when no guide matches', () => {
    expect(search('zzz-not-a-topic').page.textContent).toContain('No guides match');
  });
});
