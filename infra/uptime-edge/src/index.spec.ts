import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The base class exists only inside Cloudflare. Like the real one, it keeps what it is given.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

import worker, { UptimeMonitor } from './index';

/**
 * The only thing that tells the operator the service is down. A test of it must show that an outage
 * sends one alert, that a refused alert is sent again, and that nothing else sends one.
 */

const API = 'https://api.example.com/healthz';
const TWILIO = 'https://api.twilio.com/';
const POSTMARK = 'https://api.postmarkapp.com/';
const RETRY_WAIT_MS = 10_000;
const TWO_MINUTES_MS = 120_000;

const settings = {
  TARGETS: JSON.stringify([{ key: 'api', url: API, expect: 200 }]),
  FAIL_THRESHOLD: '2',
  OPS_ALERT_EMAIL: 'ops@example.com',
  OPS_ALERT_SMS_COUNTRY_CODE: '1',
  ALERT_FROM_EMAIL: 'alerts@example.com',
  ALERT_FROM_NAME: 'Uptime',
  TWILIO_ACCOUNT_SID: 'AC1',
  TWILIO_AUTH_TOKEN: 'twilio-secret',
  TWILIO_FROM_NUMBER: '+15555550100',
  OPS_ALERT_SMS_NUMBER: '5555550199',
  POSTMARK_SERVER_TOKEN: 'postmark-secret',
  UPTIME_ADMIN_KEY: 'admin-key',
  HOME_REPORT_KEY: 'home-key',
};

/** Cloudflare's SQL storage, on a real SQLite database. */
function sqlStorage(): { exec: (query: string, ...values: SQLInputValue[]) => { toArray: () => unknown[] } } {
  const db = new DatabaseSync(':memory:');
  return {
    exec: (query, ...values) => {
      const rows = db.prepare(query).all(...values);
      return { toArray: () => rows };
    },
  };
}

let healthy: boolean;
let smsWorks: boolean;
let emailWorks: boolean;
let sms: string[];
let emails: string[];
let probes: number;
let monitor: UptimeMonitor;

function newMonitor(): UptimeMonitor {
  return Reflect.construct(UptimeMonitor, [{ storage: { sql: sqlStorage() } }, settings]);
}

/** One run of the two-minute schedule, including the wait before the second try. */
async function run(): Promise<void> {
  const done = monitor.runChecks();
  await vi.advanceTimersByTimeAsync(RETRY_WAIT_MS);
  await done;
  await vi.advanceTimersByTimeAsync(TWO_MINUTES_MS - RETRY_WAIT_MS);
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-06-01T12:00:00Z') });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  healthy = true;
  smsWorks = true;
  emailWorks = true;
  sms = [];
  emails = [];
  probes = 0;
  monitor = newMonitor();
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url.startsWith(TWILIO)) {
      if (!smsWorks) return Promise.resolve(new Response('refused', { status: 500 }));
      sms.push(new URLSearchParams(String(init.body)).get('Body') ?? '');
      return Promise.resolve(new Response('{}'));
    }
    if (url.startsWith(POSTMARK)) {
      if (!emailWorks) return Promise.resolve(new Response('refused', { status: 422 }));
      emails.push(String(JSON.parse(String(init.body)).Subject));
      return Promise.resolve(new Response('{}'));
    }
    expect(url).toBe(API);
    probes += 1;
    return Promise.resolve(new Response('', { status: healthy ? 200 : 503 }));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('an outage', () => {
  it('sends nothing while the service answers', async () => {
    for (let i = 0; i < 5; i++) await run();
    expect([sms, emails, probes]).toEqual([[], [], 5]);
  });

  it('sends nothing for one failed run', async () => {
    healthy = false;
    await run();
    healthy = true;
    await run();
    healthy = false;
    await run();
    expect([sms, emails]).toEqual([[], []]);
  });

  it('sends one text and one email at the second failed run, and no more while it lasts', async () => {
    healthy = false;
    await run();
    expect(emails).toEqual([]);
    for (let i = 0; i < 4; i++) await run();
    expect(emails).toEqual(['[pplCRM] DOWN: api unreachable']);
    expect(sms).toHaveLength(1);
    expect(sms[0]).toContain('First failure 2026-06-01T12:00:00.000Z');
  });

  it('sends one notice when the service is back, then can alert again', async () => {
    healthy = false;
    await run();
    await run();
    healthy = true;
    await run();
    await run();
    expect(emails).toEqual(['[pplCRM] DOWN: api unreachable', '[pplCRM] RECOVERED: api is back']);
    healthy = false;
    await run();
    await run();
    expect(emails).toHaveLength(3);
    expect(emails[2]).toBe('[pplCRM] DOWN: api unreachable');
  });

  it('sends the alert again at the next run when neither message could be sent', async () => {
    healthy = false;
    smsWorks = false;
    emailWorks = false;
    await run();
    await run();
    expect((await monitor.status()).targets[0]?.alerted).toBe(false);
    emailWorks = true;
    await run();
    await run();
    expect(emails).toEqual(['[pplCRM] DOWN: api unreachable']);
  });

  it('counts the alert as sent when only the text arrives', async () => {
    healthy = false;
    emailWorks = false;
    for (let i = 0; i < 4; i++) await run();
    expect(sms).toHaveLength(1);
  });
});

describe('checks sent by the MacBook', () => {
  it('emails at the second failing report, once, and again when it works', async () => {
    const report = (ok: boolean) => monitor.recordHomeReport([{ key: 'website', ok, detail: 'HTTP 500' }]);
    await report(false);
    expect(emails).toEqual([]);
    await report(false);
    await report(false);
    expect(emails).toEqual(['[pplCRM] Failing from the MacBook: website']);
    await report(true);
    expect(emails[1]).toBe('[pplCRM] Working again from the MacBook: website');
    expect(sms).toEqual([]);
  });

  it('emails once when the reports stop for 180 minutes', async () => {
    await run();
    expect(emails).toEqual([]);
    await monitor.recordHomeReport([{ key: 'website', ok: true, detail: 'ok' }]);
    await vi.advanceTimersByTimeAsync(179 * 60_000);
    await run();
    expect(emails).toEqual([]);
    await run();
    await run();
    expect(emails).toEqual(['[pplCRM] The MacBook at home stopped reporting']);
  });
});

describe('the web address of the Worker', () => {
  const calls = {
    runChecks: vi.fn(),
    status: vi.fn(() => Promise.resolve({ lastRunAt: null, targets: [], lastHomeReportAt: null })),
    sendTestAlert: vi.fn(() => Promise.resolve({ sms: 'sent', email: 'sent' })),
    recordHomeReport: vi.fn(() => Promise.resolve()),
  };
  const ask = (path: string, init: RequestInit = {}, extra: Partial<typeof settings> = {}): Promise<Response> =>
    worker.fetch(new Request(`https://uptime.example.com${path}`, init), {
      ...settings,
      ...extra,
      MONITOR: { idFromName: (name: string) => name, get: () => calls },
    });
  const good = JSON.stringify([{ key: 'website', ok: true, detail: 'HTTP 200' }]);

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['/test-alert', undefined],
    ['/test-alert', 'Bearer wrong'],
    ['/test-alert', 'Bearer home-key'],
    ['/home-report', undefined],
    ['/home-report', 'Bearer admin-key'],
  ])('refuses POST %s with the authorization %s', async (path, authorization) => {
    const res = await ask(path, { method: 'POST', body: good, headers: authorization ? { authorization } : {} });
    expect(res.status).toBe(403);
    expect(calls.sendTestAlert).not.toHaveBeenCalled();
    expect(calls.recordHomeReport).not.toHaveBeenCalled();
  });

  it.each(['/test-alert', '/home-report'])('refuses POST %s when no key is set', async (path) => {
    const res = await ask(
      path,
      { method: 'POST', body: good, headers: { authorization: 'Bearer ' } },
      { UPTIME_ADMIN_KEY: '', HOME_REPORT_KEY: '' },
    );
    expect(res.status).toBe(403);
  });

  it.each([
    ['text that is not JSON', 'x'],
    ['an empty list', '[]'],
    ['a key with other characters', '[{"key":"A b","ok":true,"detail":""}]'],
    ['a missing result', '[{"key":"a","detail":""}]'],
    ['more than 8,000 characters', JSON.stringify([{ key: 'a', ok: true, detail: 'x'.repeat(8_000) }])],
  ])('refuses a report that is %s', async (_case, body) => {
    const res = await ask('/home-report', { method: 'POST', body, headers: { authorization: 'Bearer home-key' } });
    expect(res.status).toBe(400);
    expect(calls.recordHomeReport).not.toHaveBeenCalled();
  });

  it('accepts a report and a test alert with the right key', async () => {
    const report = await ask('/home-report', {
      method: 'POST',
      body: good,
      headers: { authorization: 'Bearer home-key' },
    });
    expect(report.status).toBe(200);
    expect(calls.recordHomeReport).toHaveBeenCalledWith([{ key: 'website', ok: true, detail: 'HTTP 200' }]);
    const test = await ask('/test-alert', { method: 'POST', headers: { authorization: 'Bearer admin-key' } });
    expect(test.status).toBe(200);
    expect(calls.sendTestAlert).toHaveBeenCalledTimes(1);
  });

  it('shows no secret on the public status page', async () => {
    const res = await ask('/status');
    expect(res.status).toBe(200);
    const body = await res.text();
    for (const secret of ['twilio-secret', 'postmark-secret', 'admin-key', 'home-key', '5555550199'])
      expect(body).not.toContain(secret);
  });
});
