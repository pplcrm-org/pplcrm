import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loggablePath, requestLogging } from './request-logging';

const PINO_INFO = 30;
const PINO_ERROR = 50;

describe('loggablePath', () => {
  it.each([
    ['/persons.getAll?input=%7B%22search%22%3A%22jane%40example.com%22%7D', '/persons.getAll'],
    ['/api/files/download/7?token=abc', '/api/files/download/7'],
    ['/api/canvass/t/SECRET', '/api/canvass/t/[redacted]'],
    ['/api/canvass/t/SECRET/results?x=1', '/api/canvass/t/[redacted]/results'],
    ['/api/companion/approve/SECRET', '/api/companion/approve/[redacted]'],
    ['/api/companion/organizer/SECRET/decide', '/api/companion/organizer/[redacted]/decide'],
    ['/api/donor-portal/SECRET', '/api/donor-portal/[redacted]'],
    ['/api/donor-portal/SECRET/receipts/4/download', '/api/donor-portal/[redacted]/receipts/4/download'],
    ['/api/unsubscribe/SECRET/', '/api/unsubscribe/[redacted]/'],
    ['/api/tenant-approval/SECRET', '/api/tenant-approval/[redacted]'],
  ])('%s is logged as %s', (url, logged) => {
    expect(loggablePath(url)).toBe(logged);
  });

  it.each(['/', '/healthz', '/api/donor-portal/request-link', '/api/canvass/turf/12/results', '/api/companion/access'])(
    '%s is logged unchanged',
    (url) => {
      expect(loggablePath(url)).toBe(url);
    },
  );
});

describe('health check log lines', () => {
  const lines: Record<string, unknown>[] = [];
  let app: FastifyInstance;
  let healthy = true;

  beforeAll(async () => {
    app = fastify(requestLogging({ write: (line) => void lines.push(JSON.parse(line)) }));
    for (const url of ['/healthz', '/healthz/worker']) {
      app.get(url, (_req, reply) => reply.code(healthy ? 200 : 503).send({}));
    }
    app.get('/other', (_req, reply) => reply.send({}));
    await app.ready();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    lines.length = 0;
    healthy = true;
  });

  it.each(['/healthz', '/healthz/worker'])('%s writes nothing at info when it passes', async (url) => {
    await app.inject({ method: 'GET', url });
    expect(lines).toEqual([]);
  });

  it.each(['/healthz', '/healthz/worker'])('%s writes an error line naming the route when it fails', async (url) => {
    healthy = false;
    await app.inject({ method: 'GET', url });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: PINO_ERROR, req: { url }, res: { statusCode: 503 } });
  });

  it('control: another route still writes its two info lines', async () => {
    await app.inject({ method: 'GET', url: '/other' });
    expect(lines.map((line) => [line['level'], line['msg']])).toEqual([
      [PINO_INFO, 'incoming request'],
      [PINO_INFO, 'request completed'],
    ]);
  });
});
