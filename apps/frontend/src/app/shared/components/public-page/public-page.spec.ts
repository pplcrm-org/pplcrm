import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FRAME_HEIGHT_MESSAGE } from '../../embed-code';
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
  afterEach(() => vi.restoreAllMocks());

  it('names the organization before the content of the page', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Riverside Votes');
    expect(text.indexOf('Riverside Votes')).toBeLessThan(text.indexOf('Rally'));
  });

  // A form pasted into another website stood in a frame of a fixed height: a long form scrolled inside it.
  it('tells the website around it how tall it is, and says nothing when it is not in a frame', async () => {
    const postMessage = vi.fn();
    const own = vi.spyOn(window, 'postMessage');
    const alone = TestBed.createComponent(Host);
    alone.detectChanges();
    await alone.whenStable();
    expect(own).not.toHaveBeenCalled();

    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 480 } as DOMRect);
    const framed = TestBed.createComponent(Host);
    framed.detectChanges();
    await framed.whenStable();
    expect(postMessage).toHaveBeenCalledWith({ type: FRAME_HEIGHT_MESSAGE, height: 480 }, '*');
  });
});
