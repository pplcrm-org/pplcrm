import { afterEach, describe, expect, it, vi } from 'vitest';

import { FRAME_HEIGHT_MESSAGE, framedPageCode, framedPageEmbed, reportFrameHeight } from './embed-code';

/** Puts the pasted code on the page the way a website builder does, and runs its script. */
function paste(code: string): HTMLIFrameElement {
  const holder = document.createElement('div');
  holder.innerHTML = code;
  document.body.append(holder);
  const script = holder.querySelector('script')?.textContent ?? '';
  // The test runs what a visitor's browser would run. The text comes from our own function.
  new Function(script)();
  const frame = holder.querySelector('iframe');
  if (!frame) throw new Error('The code has no frame');
  return frame;
}

function heightMessage(source: Window | null, data: unknown): MessageEvent {
  return new MessageEvent('message', { data, source });
}

describe('the code that shows a public page on another website', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('frames the page, and a name with quotes cannot end the attribute it is in', () => {
    const page = new DOMParser().parseFromString(
      framedPageCode('https://org.example/f/one?a=1&b=2', 'Say "yes" <now>'),
      'text/html',
    );
    const frame = page.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe('https://org.example/f/one?a=1&b=2');
    expect(frame?.getAttribute('title')).toBe('Say "yes" <now>');
    expect(page.querySelectorAll('iframe')).toHaveLength(1);
  });

  it('keeps the script on one line, for builders that break pasted code at line ends', () => {
    const lines = framedPageCode('https://org.example/f/one', 'Signup').split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^<script>.*<\/script>$/);
  });

  it('makes the frame as tall as the page in it says it is', () => {
    const frame = paste(framedPageCode('https://org.example/f/one', 'Signup'));
    expect(frame.getAttribute('height')).toBe('640');

    window.dispatchEvent(heightMessage(frame.contentWindow, { type: FRAME_HEIGHT_MESSAGE, height: 912.4 }));
    expect(frame.style.height).toBe('913px');

    window.dispatchEvent(heightMessage(frame.contentWindow, { type: FRAME_HEIGHT_MESSAGE, height: 300 }));
    expect(frame.style.height).toBe('300px');
  });

  it('listens only to the page inside the frame, and only to a real height', () => {
    const frame = paste(framedPageCode('https://org.example/f/one', 'Signup'));
    const other = paste(framedPageCode('https://org.example/e/two', 'Rally'));

    // Another window, such as an advertisement on the same page.
    window.dispatchEvent(heightMessage(window, { type: FRAME_HEIGHT_MESSAGE, height: 50 }));
    for (const data of [null, 'tall', { type: 'other', height: 50 }, { type: FRAME_HEIGHT_MESSAGE, height: -5 }]) {
      window.dispatchEvent(heightMessage(frame.contentWindow, data));
    }
    window.dispatchEvent(heightMessage(frame.contentWindow, { type: FRAME_HEIGHT_MESSAGE, height: '9px;width:1px' }));
    expect(frame.style.height).toBe('');

    window.dispatchEvent(heightMessage(other.contentWindow, { type: FRAME_HEIGHT_MESSAGE, height: 480 }));
    expect(other.style.height).toBe('480px');
    expect(frame.style.height).toBe('');
  });

  it('tells the page around the frame how tall the content is', () => {
    const postMessage = vi.fn();
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    const content = document.createElement('div');
    vi.spyOn(content, 'getBoundingClientRect').mockReturnValue({ height: 701.2 } as DOMRect);

    const stop = reportFrameHeight(content);
    expect(postMessage).toHaveBeenCalledWith({ type: FRAME_HEIGHT_MESSAGE, height: 702 }, '*');
    stop();
  });

  it('gives a page one code, and none while it has no address', () => {
    expect(framedPageEmbed('', 'Rally', 'The RSVP page', 'the event')).toEqual([]);
    const [only, ...rest] = framedPageEmbed('https://org.example/e/rally', 'Rally', 'The RSVP page', 'the event');
    expect(rest).toEqual([]);
    expect(only?.code).toContain('src="https://org.example/e/rally"');
    expect(only?.hint).toContain('The RSVP page shows there and changes by itself when you edit the event here.');
  });
});
