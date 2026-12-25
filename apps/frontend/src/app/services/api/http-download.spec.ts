import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { downloadWithAuthHeader } from './http-download';
import { TokenService } from './token-service';

const URL_OF_FILE = 'https://api.example.org/api/files/download/7';

/** Read once: a token built again a second later must still be the same token. */
const EXPIRES = Math.floor(Date.now() / 1000) + 600;

/** A token of user `u1`; `issued` makes each one different. */
function tokenFor(issued: number): string {
  const payload = { user_id: 'u1', tenant_id: 't1', iat: issued, exp: EXPIRES };
  return `header.${btoa(JSON.stringify(payload))}.signature`;
}

// F4:SHR-12
describe('downloading a file with the sign-in token', () => {
  const originalFetch = globalThis.fetch;
  let tokens: TokenService;
  /** The token the server accepts now, or null when it accepts none. */
  let accepted: string | null;
  /** What a renewal gives, or null when the session has ended. */
  let renewed: string | null;
  let sent: string[];
  let renewals: number;
  let saved: string[];

  beforeEach(() => {
    tokens = new TokenService();
    tokens.setAuthToken(tokenFor(1));
    accepted = tokenFor(1);
    renewed = tokenFor(2);
    sent = [];
    renewals = 0;
    saved = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== URL_OF_FILE) {
        renewals++;
        return Promise.resolve(renewed === null ? sessionGone() : renewal(renewed));
      }
      const authorization = new Headers(init?.headers).get('Authorization') ?? '';
      sent.push(authorization);
      return Promise.resolve(new Response('file', { status: authorization === `Bearer ${accepted}` ? 200 : 401 }));
    });
    URL.createObjectURL = vi.fn(() => 'blob:file');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
  });

  afterEach(() => {
    tokens.ngOnDestroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('sends the current token once and saves the file (control)', async () => {
    await downloadWithAuthHeader(URL_OF_FILE, tokens, 'receipt.pdf');
    expect(sent).toEqual([`Bearer ${tokenFor(1)}`]);
    expect(renewals).toBe(0);
    expect(saved).toEqual(['receipt.pdf']);
  });

  it('renews a token the server refuses, then sends the request again and saves the file', async () => {
    accepted = tokenFor(2);
    await downloadWithAuthHeader(URL_OF_FILE, tokens, 'receipt.pdf');
    expect(sent).toEqual([`Bearer ${tokenFor(1)}`, `Bearer ${tokenFor(2)}`]);
    expect(renewals).toBe(1);
    expect(saved).toEqual(['receipt.pdf']);
  });

  it('gives up after one renewal when the server refuses the new token too', async () => {
    accepted = null;
    await expect(downloadWithAuthHeader(URL_OF_FILE, tokens, 'receipt.pdf')).rejects.toThrow('status 401');
    expect(sent).toHaveLength(2);
    expect(renewals).toBe(1);
    expect(saved).toEqual([]);
  });

  it('does not send the request again when the session has ended', async () => {
    accepted = null;
    renewed = null;
    await expect(downloadWithAuthHeader(URL_OF_FILE, tokens, 'receipt.pdf')).rejects.toThrow('status 401');
    expect(sent).toHaveLength(1);
    expect(renewals).toBe(1);
  });

  it('uses the token that another request renewed meanwhile, without a second renewal', async () => {
    accepted = tokenFor(3);
    const answering = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const answer = answering(input, init);
      tokens.setAuthToken(tokenFor(3));
      return answer;
    };
    await downloadWithAuthHeader(URL_OF_FILE, tokens, 'receipt.pdf');
    expect(sent).toEqual([`Bearer ${tokenFor(1)}`, `Bearer ${tokenFor(3)}`]);
    expect(renewals).toBe(0);
  });

  it.each([403, 404, 500])('does not renew or repeat after status %i', async (status) => {
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response('', { status })));
    await expect(downloadWithAuthHeader(URL_OF_FILE, tokens, 'receipt.pdf')).rejects.toThrow(`status ${status}`);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

function renewal(token: string): Response {
  return Response.json({ result: { data: { json: { auth_token: token } } } });
}

function sessionGone(): Response {
  const error = { json: { message: 'No session', code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401 } } };
  return Response.json({ error }, { status: 401 });
}
