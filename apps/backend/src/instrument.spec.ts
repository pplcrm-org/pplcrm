import type { ErrorEvent, NodeOptions } from '@sentry/node';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const init = vi.hoisted(() => vi.fn());
vi.mock('@sentry/node', () => ({ init }));

/**
 * What an error report may contain when it leaves for Sentry. The privacy policy says technical
 * details only, so these run the real settings on a report filled with personal data.
 */

const LINK_CODE = 'a1'.repeat(32);
/** Every value that must never leave. None is a substring of anything harmless in the report. */
const PRIVATE = [
  'dana@example.com',
  'dana-username',
  '203.0.113.7',
  '198.51.100.9',
  'session-cookie-value',
  'bearer-value',
  'device-session-value',
  'edge-secret-value',
  'body-value',
  LINK_CODE,
];

let options: NodeOptions;
let starts = 0;

beforeAll(async () => {
  await import('./instrument');
  starts = init.mock.calls.length;
  options = init.mock.calls[0]?.[0];
});

async function sent(event: Omit<ErrorEvent, 'type'>): Promise<ErrorEvent> {
  const result = await options.beforeSend?.({ ...event, type: undefined }, {});
  if (!result) throw new Error('the report was dropped or beforeSend is not set');
  return result;
}

describe('error reports sent to Sentry', () => {
  it('starts Sentry once, for errors only', () => {
    expect(starts).toBe(1);
    expect(options.tracesSampleRate).toBe(0);
  });

  it('removes who the user is, cookies, credentials, request contents and link codes', async () => {
    const report = await sent({
      message: `Failed on /api/donor-portal/${LINK_CODE}`,
      user: { id: '42', email: 'dana@example.com', username: 'dana-username', ip_address: '203.0.113.7' },
      request: {
        method: 'POST',
        url: `https://api.example.com/api/donor-portal/${LINK_CODE}/address`,
        cookies: { refresh: 'session-cookie-value' },
        data: { street: 'body-value' },
        headers: {
          cookie: 'refresh=session-cookie-value',
          authorization: 'Bearer bearer-value',
          'x-companion-session': 'device-session-value',
          'x-pplcrm-edge-secret': 'edge-secret-value',
          'x-pplcrm-visitor-ip': '198.51.100.9',
          'user-agent': 'Browser/1',
        },
      },
      exception: { values: [{ type: 'Error', value: `no row for ${LINK_CODE}` }] },
    });

    const text = JSON.stringify(report);
    for (const value of PRIVATE) expect(text, value).not.toContain(value);
    // What is needed to find the fault stays.
    expect(report.user).toEqual({ id: '42' });
    expect(report.request?.method).toBe('POST');
    expect(report.request?.headers).toEqual({ 'user-agent': 'Browser/1' });
    expect(report.exception?.values?.[0]).toMatchObject({ type: 'Error', value: expect.stringContaining('no row') });
  });

  it('passes a report that has no request and no user', async () => {
    expect(await sent({ message: 'Job failed' })).toMatchObject({ message: 'Job failed' });
  });

  // Anything not named here is collected by default, so a new category has to be reviewed.
  it('tells Sentry to collect none of these in the first place', () => {
    const { httpHeaders, ...rest } = options.dataCollection ?? {};
    expect(rest).toEqual({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
    expect(httpHeaders).toMatchObject({
      request: {
        deny: expect.arrayContaining([
          'cookie',
          'authorization',
          'x-companion-session',
          'x-forwarded-for',
          'x-real-ip',
          'cf-connecting-ip',
          'x-pplcrm-edge-secret',
          'x-pplcrm-visitor-ip',
        ]),
      },
      response: { deny: ['set-cookie'] },
    });
  });
});
