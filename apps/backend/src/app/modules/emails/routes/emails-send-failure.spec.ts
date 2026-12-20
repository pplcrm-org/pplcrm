import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { PreconditionFailedError } from '../../../errors/app-errors';
import { BaseRepository } from '../../../lib/base.repo';
import jsendPlugin from '../../../plugins/jsend-error-handler.plugin';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { MsOAuthService } from '../../ms-sync/ms-oauth.service';
import emailsApiRoute from './emails-api.route';
import { trackRequestScope } from '../../../lib/request-scope';
import { bindRequestTenant } from '../../../lib/tenant-context';

const { caller } = vi.hoisted(() => ({ caller: { tenant_id: '', user_id: '', role: 'admin', campaign_pin: null } }));
vi.mock('../../../lib/rest-auth', () => ({
  authenticateRest: () => {
    // Like the real one, limit the request to the caller's workspace.
    bindRequestTenant(caller.tenant_id);
    return Promise.resolve({ ok: true, auth: caller });
  },
}));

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
    trackRequestScope(app);
    await app.register(multipart);
    await app.register(jsendPlugin);
    await app.register(emailsApiRoute, { prefix: '/api/emails' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    for (const table of [
      'background_jobs',
      'ms_oauth_tokens',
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

  async function post() {
    const fields = { campaignId, to: '["a@example.com"]', subject: 'Hello', html: '<p>Hi</p>' };
    const payload = Object.entries(fields)
      .map(([name, value]) => `--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
      .join('');
    return app.inject({
      method: 'POST',
      url: '/api/emails/send',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: `${payload}--b--\r\n`,
    });
  }

  async function send(failure: Error): Promise<string> {
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(failure);
    const res = await post();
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

  describe.each(['Microsoft', 'Gmail'] as const)('once %s has the send request', (provider) => {
    let sends: number;

    /** Answers every provider call; `answerSend` answers the one that sends the email. */
    async function provide(answerSend: () => Response): Promise<void> {
      sends = 0;
      if (provider === 'Microsoft') {
        await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', caller.tenant_id).execute();
        await db
          .insertInto('ms_oauth_tokens')
          .values({
            tenant_id: caller.tenant_id,
            campaign_id: campaignId,
            access_token: 'a',
            refresh_token: 'r',
            expires_at: new Date(),
            ms_email: 's@example.com',
          })
          .execute();
      }
      vi.spyOn(MsOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.endsWith('/send')) {
          return Promise.resolve(
            Response.json({ id: 'draft-1', internetMessageId: '<m@example.com>' }, { status: 201 }),
          );
        }
        sends++;
        return Promise.resolve().then(answerSend);
      });
    }
    const accepted = () =>
      provider === 'Microsoft' ? new Response(null, { status: 202 }) : Response.json({ id: 'gmail-1' });
    /** Makes the next `times` updates of `emails` fail, starting when the email is accepted. */
    function failUpdates(times: number): void {
      const real = db.updateTable.bind(db);
      let left = times;
      vi.spyOn(db, 'updateTable').mockImplementation((table: unknown) => {
        if (table === 'emails' && sends > 0 && left-- > 0) throw new Error('Connection terminated');
        return real(table);
      });
    }
    const saved = () =>
      db.selectFrom('emails').select(['folder_id']).where('tenant_id', '=', caller.tenant_id).execute();

    it('records the email as sent after a database failure', async () => {
      await provide(accepted);
      failUpdates(1);
      expect((await post()).statusCode).toBe(200);
      expect(sends).toBe(1);
      expect(await saved()).toEqual([{ folder_id: ALL_FOLDERS.SENT }]);
    });

    it('still answers "sent" and keeps the copy when the database stays unavailable', async () => {
      await provide(accepted);
      failUpdates(Infinity);
      expect((await post()).statusCode).toBe(200);
      expect(await saved()).toHaveLength(1);
    });

    it('says the outcome is unknown when the connection drops', async () => {
      await provide(() => {
        throw new TypeError('fetch failed');
      });
      const res = await post();
      expect(res.statusCode).toBe(400);
      expect(res.payload).toContain('Check your Sent folder before trying again');
      expect(await saved()).toEqual([{ folder_id: ALL_FOLDERS.DRAFTS }]);
    });

    it('says it was not sent when the provider refuses it', async () => {
      await provide(() => Response.json({ error: { code: 'Refused', message: 'no' } }, { status: 400 }));
      const res = await post();
      expect(res.statusCode).toBe(400);
      expect(res.payload).toContain('could not be sent');
      expect(res.payload).not.toContain('Check your Sent folder');
    });
  });
});
