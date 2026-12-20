import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PreconditionFailedError } from '../../../errors/app-errors';
import { BaseRepository } from '../../../lib/base.repo';
import jsendPlugin from '../../../plugins/jsend-error-handler.plugin';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import emailsApiRoute from './emails-api.route';

const { caller } = vi.hoisted(() => ({ caller: { tenant_id: '', user_id: '', role: 'admin', campaign_pin: null } }));
vi.mock('../../../lib/rest-auth', () => ({ authenticateRest: () => Promise.resolve({ ok: true, auth: caller }) }));

/** What the composer shows when a message could not be sent. */
describe('POST /api/emails/send failures', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let app: FastifyInstance;
  let campaignId: string;

  beforeEach(async () => {
    const tenant_id = (caller.tenant_id = rand());
    const id = (caller.user_id = rand());
    const audit = { createdby_id: id, updatedby_id: id };
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenant_id, name: 'Send', subscription_plan: 'movement' }).execute();
    await db
      .insertInto('authusers')
      .values({ ...audit, id, tenant_id, email: `s-${id}@example.com`, password: 'x', first_name: 'S', last_name: 'T' })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, tenant_id, admin_id: id, name: 'Office' })
      .execute();
    await db
      .insertInto('google_oauth_tokens')
      .values({
        tenant_id,
        campaign_id: campaignId,
        access_token: 'a',
        refresh_token: 'r',
        expires_at: new Date(),
        google_email: 's@example.com',
      })
      .execute();
    app = Fastify();
    await app.register(multipart);
    await app.register(jsendPlugin);
    await app.register(emailsApiRoute, { prefix: '/api/emails' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    for (const table of [
      'google_oauth_tokens',
      'email_recipients',
      'email_headers',
      'email_bodies',
      'emails',
      'campaigns',
      'authusers',
    ])
      await db.deleteFrom(table).where('tenant_id', '=', caller.tenant_id).execute();
    await db.deleteFrom('tenants').where('id', '=', caller.tenant_id).execute();
  });

  async function send(failure: Error): Promise<string> {
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(failure);
    const fields = { campaignId, to: '["a@example.com"]', subject: 'Hello', html: '<p>Hi</p>' };
    const payload = Object.entries(fields)
      .map(([name, value]) => `--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
      .join('');
    const res = await app.inject({
      method: 'POST',
      url: '/api/emails/send',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: `${payload}--b--\r\n`,
    });
    expect(res.statusCode).toBe(400);
    return res.payload;
  }

  it('shows plain text for a database error', async () => {
    const answer = await send(new Error('relation "google_oauth_tokens" does not exist'));
    expect(answer).toContain('Your email could not be sent through Google. It is saved in Drafts.');
    expect(answer).not.toContain('relation');
  });

  it('keeps a message written for people', async () => {
    expect(await send(new PreconditionFailedError('Please reconnect it in Settings.'))).toContain(
      'Please reconnect it',
    );
  });
});
