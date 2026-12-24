import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { FastifyServer } from '../../../../fastify.server';
import { BaseRepository } from '../../../lib/base.repo';
import { bindRequestTenant } from '../../../lib/tenant-context';

const { caller } = vi.hoisted(() => ({ caller: { tenant_id: '', user_id: '', role: 'admin', campaign_pin: null } }));
vi.mock('../../../lib/rest-auth', () => ({
  authenticateRest: () => {
    bindRequestTenant(caller.tenant_id);
    return Promise.resolve({ ok: true, auth: caller });
  },
}));

/**
 * A07-3: one email can carry 10 files. The assembled server is used, because it also sets a limit (in
 * fastify.server.ts).
 *
 * No mailbox is connected, so a send whose files are accepted ends with the sentence about that.
 */
function isFastifyInstance(value: unknown): value is FastifyInstance {
  return typeof value === 'object' && value !== null && 'inject' in value && 'ready' in value;
}

describe('sending an email with many small files', () => {
  const db = BaseRepository.dbInstance;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  const campaignId = rand();
  let server: FastifyServer;
  let app: FastifyInstance;

  beforeAll(async () => {
    caller.tenant_id = rand();
    caller.user_id = rand();
    const audit = { createdby_id: caller.user_id, updatedby_id: caller.user_id };
    await db
      .insertInto('tenants')
      .values({ id: caller.tenant_id, name: 'Files', subscription_plan: 'movement' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: caller.user_id,
        tenant_id: caller.tenant_id,
        email: `f-${caller.user_id}@example.com`,
        password: 'x',
        first_name: 'F',
        last_name: 'S',
      })
      .execute();
    server = new FastifyServer();
    const instance: unknown = Reflect.get(server, 'server');
    if (!isFastifyInstance(instance)) throw new Error('no fastify instance');
    app = instance;
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await db.deleteFrom('authusers').where('tenant_id', '=', caller.tenant_id).execute();
    await db.deleteFrom('tenants').where('id', '=', caller.tenant_id).execute();
  });

  async function send(count: number): Promise<string> {
    const parts = Object.entries({ campaignId, to: '["a@example.com"]', subject: 'Photos', html: '<p>Hi</p>' }).map(
      ([name, value]) => `--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
    for (let i = 0; i < count; i++) {
      parts.push(
        `--b\r\nContent-Disposition: form-data; name="attachments"; filename="photo-${i}.jpg"\r\n` +
          `Content-Type: image/jpeg\r\n\r\nsmall\r\n`,
      );
    }
    const res = await app.inject({
      method: 'POST',
      url: '/api/emails/send',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: parts.join('') + '--b--\r\n',
    });
    return `${res.statusCode} ${res.payload}`;
  }

  it('control: takes 10 files', async () => {
    expect(await send(10)).toContain('No email dispatch method configured');
  });

  it('says how many files are allowed when there are 11', async () => {
    expect(await send(11)).toMatch(/413 .*One email can carry up to 10 attachments/);
  });
});
