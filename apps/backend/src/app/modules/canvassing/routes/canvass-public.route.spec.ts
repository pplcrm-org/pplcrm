import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanionOpAck, CompanionOpType } from '../../../../../../../libs/common/src';
import { NotFoundError, UnauthorizedError } from '../../../errors/app-errors';
import { CanvassingController } from '../controller';
import canvassPublicRoute from './canvass-public.route';
import { trackRequestScope } from '../../../lib/request-scope';

/**
 * Regression spec for the unauthenticated Canvass Companion REST surface
 * (mounted at /api/canvass in routes.ts).
 *
 * The contract under test: handlers answer with the deliberate, client-safe
 * message of an AppError subclass, and with the route's generic fallback for
 * anything else — a raw Kysely/Postgres error (constraint/table names) or a
 * TypeError must never reach an unauthenticated caller verbatim.
 *
 * The controller is mocked at the prototype, so no rows are seeded; the route
 * plumbing (statusOf/messageOf + reply shape) is what runs for real.
 */

const VALID_RESULTS_BODY = {
  ops: [
    {
      op_id: 'spec-op-0000000001',
      type: 'door_outcome',
      payload: { household_id: '123', outcome: 'no_answer' },
    },
  ],
};

describe('canvass-public.route error sanitization', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(canvassPublicRoute);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('answers a plain Error (simulated DB failure) with the fallback message, not the raw message', async () => {
    const rawDbMessage = 'insert or update on table "turf_knocks" violates foreign key constraint "fk_tenant"';
    vi.spyOn(CanvassingController.prototype, 'getCompanionTurf').mockRejectedValue(new Error(rawDbMessage));

    const res = await app.inject({ method: 'GET', url: '/t/some-token' });

    expect(res.statusCode).toBe(500);
    const body = res.json() as { error: string };
    expect(body.error).toBe('We couldn’t load this turf. Try again.');
    expect(body.error).not.toContain('turf_knocks');
  });

  it('passes an AppError subclass message through, with its status', async () => {
    vi.spyOn(CanvassingController.prototype, 'getCompanionTurf').mockRejectedValue(
      new NotFoundError('This canvassing link is invalid or has been retired.'),
    );

    const res = await app.inject({ method: 'GET', url: '/t/some-token' });

    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: string }).error).toBe('This canvassing link is invalid or has been retired.');
  });

  it('sanitizes unexpected errors on the results sync handler too', async () => {
    vi.spyOn(CanvassingController.prototype, 'postCompanionResults').mockRejectedValue(
      new TypeError("Cannot read properties of undefined (reading 'tenant_id')"),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/t/some-token/results',
      payload: VALID_RESULTS_BODY,
    });

    expect(res.statusCode).toBe(500);
    const body = res.json() as { error: string };
    expect(body.error).toBe('We couldn’t record these results. Try again.');
    expect(body.error).not.toContain('tenant_id');
  });
});

/**
 * Per-op validation of a results batch (REVIEW10 CMP-1).
 *
 * The route used to check the whole body against one schema and answer 400 if any op failed,
 * so one unusual survey kept every other door in that batch off the server. The contract now:
 * the request as a whole is refused only when it is malformed; otherwise each op is validated
 * on its own, an op that fails comes back as a `rejected` ack with a plain reason, and the rest
 * reach the controller. The controller is mocked here — what it does with the ops it is handed
 * is covered against the real database in canvass-public.route.results.spec.ts.
 */
describe('canvass-public.route results batch validation', () => {
  let app: FastifyInstance;

  const door = (op_id: string, household_id = '123'): Record<string, unknown> => ({
    op_id,
    type: 'door_outcome',
    payload: { household_id, outcome: 'no_answer' },
  });
  /** A door outcome the vocabulary does not contain: valid envelope entry, invalid op. */
  const badOutcome = (op_id: string): Record<string, unknown> => ({
    op_id,
    type: 'door_outcome',
    payload: { household_id: '123', outcome: 'left_a_flyer' },
  });

  /** Acks every op it is handed as applied, and records what it was handed. */
  function ackingController(method: 'postCompanionResults' | 'postCompanionResultsBySession'): {
    received: () => CompanionOpType[][];
  } {
    const received: CompanionOpType[][] = [];
    const answer = (ops: CompanionOpType[]): Promise<{ acks: CompanionOpAck[] }> => {
      received.push(ops);
      return Promise.resolve({ acks: ops.map((op): CompanionOpAck => ({ op_id: op.op_id, status: 'applied' })) });
    };
    if (method === 'postCompanionResults') {
      vi.spyOn(CanvassingController.prototype, method).mockImplementation((_token, _session, ops) => answer(ops));
    } else {
      vi.spyOn(CanvassingController.prototype, method).mockImplementation((_session, _turf, ops) => answer(ops));
    }
    return { received: () => received };
  }

  beforeAll(async () => {
    app = Fastify({ logger: false });
    trackRequestScope(app);
    await app.register(canvassPublicRoute);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const ENDPOINTS = [
    ['/t/some-token/results', 'postCompanionResults'],
    ['/turf/42/results', 'postCompanionResultsBySession'],
  ] as const;

  describe.each(ENDPOINTS)('POST %s', (url, method) => {
    it('hands the controller only the valid ops and answers the invalid one as rejected, in order', async () => {
      const controller = ackingController(method);

      const res = await app.inject({
        method: 'POST',
        url,
        payload: { ops: [door('op-valid-0001'), badOutcome('op-invalid-01'), door('op-valid-0002', '124')] },
      });

      expect(res.statusCode).toBe(200);
      expect(controller.received().map((ops) => ops.map((op) => op.op_id))).toEqual([
        ['op-valid-0001', 'op-valid-0002'],
      ]);
      const { acks } = res.json() as { acks: CompanionOpAck[] };
      expect(acks).toEqual([
        { op_id: 'op-valid-0001', status: 'applied' },
        { op_id: 'op-invalid-01', status: 'rejected', error: 'This result is not in a form pplCRM can save.' },
        { op_id: 'op-valid-0002', status: 'applied' },
      ]);
    });

    it('still asks the controller (which checks the session) when every op is invalid', async () => {
      const controller = ackingController(method);

      const res = await app.inject({ method: 'POST', url, payload: { ops: [badOutcome('op-invalid-01')] } });

      expect(res.statusCode).toBe(200);
      expect(controller.received()).toEqual([[]]);
      expect((res.json() as { acks: CompanionOpAck[] }).acks).toEqual([
        { op_id: 'op-invalid-01', status: 'rejected', error: 'This result is not in a form pplCRM can save.' },
      ]);
    });

    it('answers a dead session with 401 and no per-op results, even when every op is invalid', async () => {
      vi.spyOn(CanvassingController.prototype, method).mockRejectedValue(
        new UnauthorizedError('Verification required.'),
      );

      const res = await app.inject({ method: 'POST', url, payload: { ops: [badOutcome('op-invalid-01')] } });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'Verification required.' });
    });

    it.each([
      ['a body that is not an object', 'not json at all'],
      ['a missing ops list', { results: [] }],
      ['ops that is not a list', { ops: { op_id: 'op-valid-0001' } }],
      ['an empty ops list', { ops: [] }],
      ['an entry that is not an object', { ops: ['op-valid-0001'] }],
      ['an entry with no op_id', { ops: [{ type: 'door_outcome', payload: { household_id: '1' } }] }],
      ['an entry whose op_id is too short to be a key', { ops: [{ ...door('short') }] }],
    ])('refuses the whole request with 400 for %s, without reaching the controller', async (_label, payload) => {
      const controller = ackingController(method);

      const res = await app.inject({
        method: 'POST',
        url,
        payload,
        headers: { 'content-type': 'application/json' },
      });

      expect(res.statusCode).toBe(400);
      expect(controller.received()).toEqual([]);
    });

    it('accepts a batch at the size cap and refuses one past it with 400', async () => {
      const controller = ackingController(method);
      const opsOf = (n: number): Record<string, unknown>[] =>
        Array.from({ length: n }, (_, i) => door(`op-cap-${String(i).padStart(6, '0')}`));

      const atCap = await app.inject({ method: 'POST', url, payload: { ops: opsOf(200) } });
      expect(atCap.statusCode).toBe(200);
      expect((atCap.json() as { acks: CompanionOpAck[] }).acks).toHaveLength(200);

      const pastCap = await app.inject({ method: 'POST', url, payload: { ops: opsOf(201) } });
      expect(pastCap.statusCode).toBe(400);
      expect(controller.received()).toHaveLength(1);
    });
  });

  it.each([
    [
      'an op type this server does not know',
      { op_id: 'op-reason-001', type: 'teleport', payload: { household_id: '1' } },
      'This kind of result is not one this version of pplCRM can save.',
    ],
    [
      'a note past the length limit',
      { op_id: 'op-reason-002', type: 'survey', payload: { household_id: '1', notes: 'n'.repeat(2001) } },
      'The note is too long.',
    ],
    [
      'an email the server does not accept',
      { op_id: 'op-reason-003', type: 'survey', payload: { household_id: '1', contact_email: 'sam@example.com,' } },
      'The email address is not one pplCRM can accept.',
    ],
    [
      'a person id that is still a device placeholder',
      {
        op_id: 'op-reason-004',
        type: 'person_result',
        payload: { household_id: '1', person_id: 'tmp-abc', result: 'moved' },
      },
      'The person this result was recorded for cannot be identified.',
    ],
    [
      'a recorded_at that is not a timestamp',
      {
        ...{ op_id: 'op-reason-005', type: 'clear_outcome', payload: { household_id: '1' } },
        recorded_at: 'yesterday',
      },
      'The time this result was recorded cannot be read.',
    ],
    [
      'a payload that is missing',
      { op_id: 'op-reason-006', type: 'door_outcome' },
      'This result is not in a form pplCRM can save.',
    ],
  ])('gives a plain reason, never the validator text, for %s', async (_label, op, reason) => {
    ackingController('postCompanionResultsBySession');

    const res = await app.inject({ method: 'POST', url: '/turf/42/results', payload: { ops: [op] } });

    expect(res.statusCode).toBe(200);
    const [ack] = (res.json() as { acks: CompanionOpAck[] }).acks;
    expect(ack).toEqual({ op_id: op.op_id, status: 'rejected', error: reason });
    // Nothing of the schema or of what was sent is echoed back.
    expect(res.body).not.toMatch(/expected|received|invalid_|Invalid input|too_big|payload\.|tmp-abc|example\.com/);
  });

  it('accepts a survey that carries only a note, with no support level', async () => {
    const controller = ackingController('postCompanionResultsBySession');
    const noteOnly = {
      op_id: 'op-note-only-1',
      type: 'survey',
      payload: { household_id: '123', person_id: null, support: null, notes: 'Dog in the yard. Use the side gate.' },
    };

    const res = await app.inject({ method: 'POST', url: '/turf/42/results', payload: { ops: [noteOnly] } });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { acks: CompanionOpAck[] }).acks).toEqual([{ op_id: 'op-note-only-1', status: 'applied' }]);
    const [op] = controller.received()[0] ?? [];
    expect(op?.type === 'survey' ? op.payload.notes : null).toBe('Dog in the yard. Use the side gate.');
  });

  it('keeps the per-address rate limit in front of validation: the request past the limit is a 429', async () => {
    const controller = ackingController('postCompanionResultsBySession');
    const remoteAddress = '203.0.113.77';
    const send = (): Promise<{ statusCode: number }> =>
      app.inject({ method: 'POST', url: '/turf/42/results', remoteAddress, payload: { ops: [door('op-rate-00001')] } });

    const RATE_MAX = 600;
    for (let i = 0; i < RATE_MAX; i++) expect((await send()).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(429);
    expect(controller.received()).toHaveLength(RATE_MAX);
  });
});
