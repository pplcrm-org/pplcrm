import { createSign, generateKeyPairSync } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { env } from '../../../../env';
import { BaseRepository } from '../../../lib/base.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import {
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
  type AutomationWorkspace,
} from '../../../lib/test-utils/automation-workspace';
import newslettersWebhookRoute from './newsletters-webhook.route';

/**
 * A13-2. Event reports of one newsletter are recounted one after another, behind a lock on its row.
 * The reports that wait for their turn must not keep the database connections that everyone needs.
 */
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

describe('event reports of one newsletter that arrive together', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = BaseRepository.dbInstance as any;
  const poolSize = Number(process.env['DB_POOL_MAX']);
  /** How long the reports ahead in the queue need: about twelve recounts of 168 ms (measured with 152,000 events). */
  const RECOUNT_MS = 2_000;

  let app: FastifyInstance;
  let savedKey: string | undefined;
  let w: AutomationWorkspace;
  let other: AutomationWorkspace;
  let newsletterId: string;
  /** Has its own connection, so that it takes nothing from the pool. */
  let firstInTurn: Client;

  beforeEach(async () => {
    savedKey = env.sendgridWebhookVerificationKey;
    env.sendgridWebhookVerificationKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    app = Fastify();
    trackRequestScope(app);
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    await app.register(newslettersWebhookRoute, { prefix: '/api/newsletters' });

    w = await seedAutomationWorkspace();
    other = await seedAutomationWorkspace();
    newsletterId = randomId();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        name: 'Large newsletter',
        subject: 'Hello',
        status: 'sent',
        total_recipients: 95_000,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
    firstInTurn = new Client({
      host: process.env['DB_HOST'],
      port: Number(process.env['DB_PORT']),
      database: process.env['DB_NAME'],
      user: process.env['DB_USER'],
      password: process.env['DB_PASSWORD'],
    });
    await firstInTurn.connect();
    await firstInTurn.query("SET app.all_tenants = 'on'");
  });

  afterEach(async () => {
    await firstInTurn.end();
    await app.close();
    env.sendgridWebhookVerificationKey = savedKey;
    await db.deleteFrom('newsletter_events').where('tenant_id', '=', w.tenantId).execute();
    await db.deleteFrom('newsletters').where('tenant_id', '=', w.tenantId).execute();
    await removeWorkspace(w);
    await removeWorkspace(other);
  });

  function report() {
    const body = JSON.stringify([
      {
        tenant_id: w.tenantId,
        newsletter_id: newsletterId,
        sg_event_id: `ev-${randomId()}`,
        sg_message_id: 'm',
        event: 'delivered',
        email: `${randomId()}@example.com`,
        timestamp: Math.floor(Date.now() / 1000),
      },
    ]);
    const timestamp = String(Math.floor(Date.now() / 1000));
    return app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: {
        'content-type': 'application/json',
        'x-twilio-email-event-webhook-signature': createSign('sha256')
          .update(timestamp + body)
          .sign(privateKey)
          .toString('base64'),
        'x-twilio-email-event-webhook-timestamp': timestamp,
      },
      payload: body,
    });
  }

  /** One report has its turn for RECOUNT_MS while `waiting` more arrive; times a read of another workspace. */
  async function otherWorkspaceWait(waiting: number): Promise<number> {
    await firstInTurn.query('BEGIN');
    const locked = await firstInTurn.query('SELECT id FROM newsletters WHERE id = $1 FOR NO KEY UPDATE', [
      newsletterId,
    ]);
    expect(locked.rowCount).toBe(1);
    const turnEnds = new Promise((resolve) => setTimeout(resolve, RECOUNT_MS)).then(() => firstInTurn.query('COMMIT'));

    const reports = Array.from({ length: waiting }, () => report());
    await new Promise((resolve) => setTimeout(resolve, 500));

    const start = performance.now();
    await db.selectFrom('campaigns').select('id').where('tenant_id', '=', other.tenantId).execute();
    const waited = performance.now() - start;

    await turnEnds;
    for (const res of await Promise.all(reports)) expect(res.statusCode).toBe(200);
    return waited;
  }

  it('control: two waiting reports leave connections for another workspace', async () => {
    expect(await otherWorkspaceWait(2)).toBeLessThan(500);
  });

  it('as many waiting reports as there are connections do not stop another workspace', async () => {
    expect(await otherWorkspaceWait(poolSize)).toBeLessThan(500);
  });
});
