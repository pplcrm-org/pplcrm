import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BOT_CHECK_UNAVAILABLE, BotCheck } from './bot-check';

type Callback = (token?: string) => unknown;

describe('BotCheck', () => {
  const turnstile = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };
  let options: Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    turnstile.render.mockImplementation((_element: HTMLElement, given: Record<string, unknown>) => {
      options = given;
      return 'widget-1';
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  async function show() {
    const fixture = TestBed.createComponent(BotCheck);
    fixture.componentRef.setInput('siteKey', 'site-key');
    fixture.componentRef.setInput('action', 'signup');
    const tokens: string[] = [];
    fixture.componentInstance.token.subscribe((token) => tokens.push(token));
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, tokens, call: (name: string, token?: string) => (options[name] as Callback)(token) };
  }

  it('passes on a token, and clears it when it expires or is used', async () => {
    vi.stubGlobal('turnstile', turnstile);
    const { fixture, tokens, call } = await show();
    expect(options).toMatchObject({ sitekey: 'site-key', action: 'signup' });

    call('callback', 'abc');
    call('expired-callback');
    call('callback', 'def');
    fixture.componentInstance.reset();
    expect(tokens).toEqual(['abc', '', 'def', '']);
    expect(turnstile.reset).toHaveBeenCalledWith('widget-1');

    fixture.destroy();
    expect(turnstile.remove).toHaveBeenCalledWith('widget-1');
  });

  it('says that the check cannot run when its script is blocked', async () => {
    const { fixture } = await show();
    const script = document.head.querySelector<HTMLScriptElement>('script[src*="challenges.cloudflare.com"]');
    script?.onerror?.(new Event('error'));
    await vi.waitFor(() => expect(fixture.componentInstance.unavailable()).toBe(true));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(BOT_CHECK_UNAVAILABLE);
  });
});
