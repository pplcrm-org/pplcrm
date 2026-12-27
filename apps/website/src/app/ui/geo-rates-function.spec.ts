import { afterEach, describe, expect, it, vi } from 'vitest';

import { onRequestGet } from '../../../functions/api/geo-rates';

/**
 * The Cloudflare function behind /api/geo-rates. This file is not next to it, because Cloudflare serves
 * every file under `functions/` as an address of the site.
 */
describe('the exchange rates that the pricing page asks for', () => {
  const ask = async (): Promise<unknown> => {
    const request = Object.assign(new Request('https://example.org/api/geo-rates'), { cf: { country: 'CA' } });
    return (await onRequestGet({ request })).json();
  };
  const source = (answer: () => Promise<Response>): void => vi.stubGlobal('fetch', vi.fn(answer));

  afterEach(() => vi.unstubAllGlobals());

  it('are given with the country of the visitor, and leave out what is no usable rate', async () => {
    source(async () => Response.json({ rates: { CAD: 1.37, GBP: 0, EUR: '0.9', JPY: 150 } }));
    expect(await ask()).toEqual({ country: 'CA', rates: { USD: 1, CAD: 1.37 } });
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new Error('offline'))],
    ['refuses', async () => Response.json({ rates: { CAD: 1.37 } }, { status: 429 })],
    ['answers with a page', async () => new Response('<html>')],
  ])('are only the US dollar when the source %s', async (_what, answer) => {
    source(answer);
    expect(await ask()).toEqual({ country: 'CA', rates: { USD: 1 } });
  });
});
