import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { donationAmountPattern, onlineDonationAmountMessage } from '../../../../../../../libs/common/src';
import { DONATION_PAGE_SCRIPT } from './donation-page-script';

const CHECK = '<div id="security-check" data-sitekey="site-key"></div><p id="security-check-status"></p>';

function pageHtml(check: string): string {
  return `<form id="donation-form" action="/api/forms/submit/give?t=acme">
    <input name="email" value="dana@example.com" />
    <input id="amount" name="amount" data-pattern="${donationAmountPattern('CAD')}"
      data-min-cents="500" data-max-cents="1000000" data-message="${onlineDonationAmountMessage('CAD')}" />
    <p id="amount-error"></p>${check}
    <p id="form-error"></p><button type="submit" id="donation-submit">Next</button>
  </form>`;
}

describe('donation page script', () => {
  const assign = vi.fn();
  const fetchMock = vi.fn();
  const turnstile = { render: vi.fn(), reset: vi.fn() };
  let document: Document;
  let pageshow: (event: { persisted: boolean }) => void;

  function load(check = ''): void {
    const dom = new JSDOM(pageHtml(check));
    document = dom.window.document;
    const page = {
      location: { assign },
      turnstile,
      setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
      addEventListener: (_name: string, listener: typeof pageshow): void => void (pageshow = listener),
    };
    new Function('window', 'document', 'fetch', 'FormData', DONATION_PAGE_SCRIPT)(
      page,
      document,
      fetchMock,
      dom.window.FormData,
    );
  }

  const el = <T extends HTMLElement>(id: string): T => {
    const found = document.getElementById(id);
    if (!found) throw new Error(`no #${id} on the page`);
    return found as T;
  };
  const text = (id: string): string | null => el(id).textContent;
  const button = (): HTMLButtonElement => el<HTMLButtonElement>('donation-submit');
  const widget = (): Record<string, (value?: string) => unknown> => turnstile.render.mock.calls[0][1];
  const cloudflareScript = (): HTMLScriptElement | null => document.querySelector('script[src*="cloudflare"]');
  const finishLoading = (): void => void cloudflareScript()?.onload?.(new Event('load') as never);

  async function submit(amount = '50'): Promise<void> {
    el<HTMLInputElement>('amount').value = amount;
    button().click();
    await vi.advanceTimersByTimeAsync(0);
  }
  const answer = (status: number, body: unknown): void => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    turnstile.render.mockReturnValue('widget-1');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['', '4.99', '10000.01', '1e3', '12abc', '-5'])(
    'explains the limits for %j and sends nothing',
    async (raw) => {
      load();
      await submit(raw);
      expect(text('amount-error')).toBe(onlineDonationAmountMessage('CAD'));
      expect(el('amount').getAttribute('aria-invalid')).toBe('true');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(['5', '$10,000.00'])('sends %j and goes to the payment page', async (raw) => {
    load();
    answer(200, { redirect_url: 'https://checkout.example/session' });
    await submit(raw);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/forms/submit/give?t=acme');
    expect(init.headers.Accept).toBe('application/json');
    expect(Object.fromEntries(init.body)).toEqual({ email: 'dana@example.com', amount: raw });
    expect(assign).toHaveBeenCalledWith('https://checkout.example/session');
    expect(button().disabled).toBe(true);
  });

  it('does not load the Cloudflare script without a site key', () => {
    load();
    expect(cloudflareScript()).toBeNull();
  });

  it('keeps the button usable and explains itself while the check is unfinished', async () => {
    load(CHECK);
    finishLoading();
    expect(turnstile.render.mock.calls[0][1]).toMatchObject({ sitekey: 'site-key', action: 'donation', theme: 'auto' });
    expect(button().disabled).toBe(false);
    await submit();
    expect(text('form-error')).toContain('security check is not finished');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the token, and after a refusal shows why and runs the check again', async () => {
    load(CHECK);
    finishLoading();
    widget()['callback']?.('token-1');
    answer(400, { error: 'Donor must reside in Canada.' });
    await submit();

    expect(fetchMock.mock.calls[0][1].body.get('cf-turnstile-response')).toBe('token-1');
    expect(text('form-error')).toBe('Donor must reside in Canada.');
    expect(turnstile.reset).toHaveBeenCalledWith('widget-1');
    expect(button().disabled).toBe(false);

    await submit();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('drops an expired token', async () => {
    load(CHECK);
    finishLoading();
    widget()['callback']?.('token-1');
    widget()['expired-callback']?.();
    expect(text('security-check-status')).toContain('expired');
    await submit();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the script is blocked', (): void => void cloudflareScript()?.onerror?.(new Event('error') as never)],
    ['the script never arrives', (): void => void vi.advanceTimersByTime(15_000)],
    [
      'the widget reports an error',
      (): void => {
        finishLoading();
        widget()['error-callback']?.();
      },
    ],
  ])('says what to do when %s', async (_name, happen) => {
    load(CHECK);
    happen();
    expect(text('security-check-status')).toContain('Turn off any ad or script blocker');
    await submit();
    expect(text('form-error')).toContain('Turn off any ad or script blocker');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says nothing was submitted when the server cannot be reached', async () => {
    load();
    fetchMock.mockRejectedValue(new TypeError('failed'));
    await submit();
    expect(text('form-error')).toBe('Your donation was not submitted. Check your connection and try again.');
    expect(button().disabled).toBe(false);
  });

  it('is usable again after the Back button returns to it', async () => {
    load();
    answer(200, { redirect_url: 'https://checkout.example/session' });
    await submit();
    pageshow({ persisted: true });
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe('Next');
  });
});
