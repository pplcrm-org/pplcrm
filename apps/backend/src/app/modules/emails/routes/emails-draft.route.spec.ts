import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { BaseRepository } from '../../../lib/base.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import type { AuthenticateRestOptions, RestAuthContext } from '../../../lib/rest-auth';
import { bindRequestTenant } from '../../../lib/tenant-context';
import jsendPlugin from '../../../plugins/jsend-error-handler.plugin';
import { EmailsController } from '../controller';
import emailsApiRoute from './emails-api.route';

const { caller } = vi.hoisted(() => {
  const auth: RestAuthContext = { tenant_id: '', user_id: '', role: 'admin', verified: true, campaign_pin: null };
  return { caller: auth };
});
vi.mock('../../../lib/rest-auth', () => ({
  authenticateRest: (_req: unknown, options: AuthenticateRestOptions = {}) => {
    if (options.requireWrite && caller.role === 'viewer') {
      return Promise.resolve({ ok: false, status: 403, error: 'Viewers are not allowed to make changes.' });
    }
    // Like the real one, limit the request to the caller's workspace.
    bindRequestTenant(caller.tenant_id);
    return Promise.resolve({ ok: true, auth: caller });
  },
}));

// inbox-edge-6: a draft with a pasted picture was refused by the 100,000-character limit of the
// tRPC procedure, and anything over 1 MiB by the server's limit for JSON bodies.
describe('POST /api/emails/drafts', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let app: FastifyInstance;
  let campaignId: string;
  let otherCampaignId: string;

  beforeEach(async () => {
    const tenant_id = (caller.tenant_id = rand());
    const id = (caller.user_id = rand());
    caller.role = 'admin';
    caller.campaign_pin = null;
    const audit = { createdby_id: id, updatedby_id: id };
    campaignId = rand();
    otherCampaignId = rand();
    await db.insertInto('tenants').values({ id: tenant_id, name: 'Drafts', subscription_plan: 'movement' }).execute();
    await db
      .insertInto('authusers')
      .values({ ...audit, id, tenant_id, email: `d-${id}@example.com`, password: 'x', first_name: 'D', last_name: 'T' })
      .execute();
    for (const campaign of [campaignId, otherCampaignId]) {
      await db
        .insertInto('campaigns')
        .values({ ...audit, id: campaign, tenant_id, admin_id: id, name: `Campaign ${campaign}` })
        .execute();
    }
    app = Fastify();
    trackRequestScope(app);
    await app.register(multipart);
    await app.register(jsendPlugin);
    await app.register(emailsApiRoute, { prefix: '/api/emails' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    for (const table of ['email_drafts', 'emails', 'campaigns', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', caller.tenant_id).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', caller.tenant_id).execute();
  });

  function save(fields: Record<string, string>) {
    const parts = Object.entries({ campaignId, ...fields }).map(
      ([name, value]) => `--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
    return app.inject({
      method: 'POST',
      url: '/api/emails/drafts',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: `${parts.join('')}--b--\r\n`,
    });
  }

  const rows = () => db.selectFrom('email_drafts').selectAll().where('tenant_id', '=', caller.tenant_id).execute();

  it('saves a 2 MB draft and reads it back unchanged', async () => {
    const html = `<p>${'a'.repeat(2 * 1024 * 1024)}</p>`;
    const res = await save({ html, subject: 'Big', to: '["a@example.com"]', cc: '[]', bcc: '["b@example.com"]' });
    expect(res.statusCode).toBe(200);
    const id: string = res.json().data.id;
    // Only the id: the client already has the text.
    expect(res.json()).toEqual({ status: 'success', data: { id } });

    const draft = await new EmailsController().getDraft(caller.tenant_id, caller.user_id, id, 'owner');
    expect(draft.body_html).toBe(html);
    expect(draft).toMatchObject({ subject: 'Big', to_list: ['a@example.com'], bcc_list: ['b@example.com'] });
  });

  it('updates the draft it is given, and removes scripts from it', async () => {
    const id: string = (await save({ html: '<p>one</p>' })).json().data.id;
    const answering = JSON.stringify({ emailId: '42', kind: 'reply' });
    const res = await save({ id, html: '<p>two</p><script>x</script>', answering });
    expect(res.json().data).toEqual({ id });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({
      body_html: '<p>two</p>',
      meta: { answering: { emailId: '42', kind: 'reply' } },
    });
  });

  // shared2-6: an unfinished address blocked the save. Only sending needs valid addresses.
  it('saves an unfinished address and a 998-character subject, and reads them back', async () => {
    const subject = 'a'.repeat(998);
    const res = await save({ to: '["Jane"]', cc: '["Bob at the office"]', subject });
    expect(res.statusCode).toBe(200);
    const draft = await new EmailsController().getDraft(caller.tenant_id, caller.user_id, res.json().data.id, 'owner');
    expect(draft).toMatchObject({ subject, to_list: ['Jane'], cc_list: ['Bob at the office'] });
  });

  it('refuses a message over the limit with a 413 instead of cutting it', async () => {
    const res = await save({ html: 'a'.repeat(10 * 1024 * 1024 + 1) });
    expect(res.statusCode).toBe(413);
    expect(res.json().message).toContain('The message is over the 10 MB limit');
    expect(await rows()).toEqual([]);
  });

  it('refuses bad input with a 400', async () => {
    const many = JSON.stringify(Array.from({ length: 101 }, (_, i) => `p${i}@example.com`));
    const bad: Record<string, string>[] = [
      { to: many },
      { cc: JSON.stringify(['x'.repeat(321)]) },
      { bcc: '{not json' },
      { subject: 'a'.repeat(999) },
      { answering: '{"emailId":"x","kind":"reply"}' },
      { campaignId: '' },
      { id: 'abc' },
    ];
    for (const fields of bad) expect((await save(fields)).statusCode).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it("refuses an Editor another campaign, and another campaign's draft", async () => {
    const theirs: string = (await save({ campaignId: otherCampaignId, subject: 'Before' })).json().data.id;
    caller.role = 'user';
    caller.campaign_pin = campaignId;

    expect((await save({ campaignId: otherCampaignId })).statusCode).toBe(403);
    expect((await save({ id: theirs, subject: 'After' })).statusCode).toBe(403);
    expect((await save({ subject: 'Own' })).statusCode).toBe(200);
    expect((await rows()).map((r: { subject: string }) => r.subject).sort()).toEqual(['Before', 'Own']);
  });

  // A04-1: an Admin can answer an email of a campaign that is not the selected one.
  it('files a new draft of an answer in the campaign of the email it answers', async () => {
    const original = await db
      .insertInto('emails')
      .values({
        tenant_id: caller.tenant_id,
        createdby_id: caller.user_id,
        updatedby_id: caller.user_id,
        campaign_id: otherCampaignId,
        folder_id: ALL_FOLDERS.INBOX,
        from_email: 'voter@example.com',
        subject: 'Question',
        is_favourite: false,
        status: 'open',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const answering = JSON.stringify({ emailId: String(original.id), kind: 'forward' });

    const id: string = (await save({ answering })).json().data.id;
    const draft = await new EmailsController().getDraft(caller.tenant_id, caller.user_id, id, 'owner');
    expect(draft.campaign_id).toBe(otherCampaignId);

    // A member of the other campaign may not answer it at all.
    caller.role = 'user';
    caller.campaign_pin = campaignId;
    expect((await save({ answering })).statusCode).toBe(403);
    expect(await rows()).toHaveLength(1);
  });

  it('refuses a Viewer, and a draft that does not exist', async () => {
    expect((await save({ id: '999999999' })).statusCode).toBe(404);
    caller.role = 'viewer';
    expect((await save({ subject: 'x' })).statusCode).toBe(403);
    expect(await rows()).toEqual([]);
  });

  it('refuses a workspace whose plan has no inbox', async () => {
    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', caller.tenant_id).execute();
    expect((await save({ subject: 'x' })).statusCode).toBe(403);
  });
});
