import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { generateApiKey, getKeyPreview, hashApiKey } from '../../lib/api-key';
import { BaseRepository } from '../../lib/base.repo';
import { emitDomainEvent } from '../../lib/domain-events';
import { trackRequestScope } from '../../lib/request-scope';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import { addPeople, removeWorkspace, seedAutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import zapierInboundRoute from './zapier-inbound.route';

/**
 * A webhook is registered with an API key, and then the workspace loses the API: its plan does not
 * include it any more, or the workspace is suspended (A05-5).
 */
describe('webhooks of a workspace that may no longer use the API', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let app: FastifyInstance;
  let w: AutomationWorkspace;
  let key: string;
  let subscriptionId: string;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(zapierInboundRoute);
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    key = generateApiKey();
    await db
      .insertInto('workspace_api_keys')
      .values({ tenant_id: w.tenantId, slot: 1, key_hash: hashApiKey(key), key_preview: getKeyPreview(key) })
      .execute();
    const res = await ask('POST', '/subscribe', {
      event_type: 'person_created',
      hook_url: 'https://93.184.216.34/collect',
    });
    expect(res.statusCode).toBe(201);
    subscriptionId = res.json().id;
  });
  afterEach(async () => {
    await db.deleteFrom('workspace_api_keys').where('tenant_id', '=', w.tenantId).execute();
    await removeWorkspace(w);
  });

  const ask = (method: 'POST' | 'GET' | 'DELETE', url: string, payload?: object, asKey = key) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${asKey}` } });
  const setTenant = (row: object): Promise<unknown> =>
    db.updateTable('tenants').set(row).where('id', '=', w.tenantId).execute();
  const webhooks = async (): Promise<number> =>
    (await db.selectFrom('zapier_subscriptions').select('id').where('tenant_id', '=', w.tenantId).execute()).length;

  /** Creates a person event and returns how many webhook deliveries were queued for it. */
  async function deliveriesForANewPerson(firstName = 'Dana'): Promise<number> {
    const [personId] = (await addPeople(w, firstName)) as [string];
    await emitDomainEvent({ type: 'person.created', tenantId: w.tenantId, personId } as any);
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', w.tenantId).execute();
    return rows.filter(
      (r: any) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload).type === 'zapier_trigger',
    ).length;
  }

  it('control: the webhook is called while the key works', async () => {
    expect(await deliveriesForANewPerson()).toBe(1);
  });

  const LOST = [
    ['the plan has no API', { subscription_plan: 'free' }],
    ['the workspace is suspended', { suspended_at: new Date() }],
  ] as const;

  it.each(LOST)('sends no more people to the webhook once %s', async (_name, change) => {
    await setTenant(change);
    expect((await ask('GET', '/me')).statusCode).toBe(401);
    expect(await deliveriesForANewPerson()).toBe(0);
  });

  it('calls the webhook again once the plan includes the API again', async () => {
    await setTenant({ subscription_plan: 'free' });
    expect(await deliveriesForANewPerson()).toBe(0);
    await setTenant({ subscription_plan: 'movement' });
    expect(await deliveriesForANewPerson('Kim')).toBe(1);
  });

  it.each(LOST)('still removes the webhook of a Zap that is switched off once %s', async (_name, change) => {
    await setTenant(change);
    expect((await ask('DELETE', `/subscribe/${subscriptionId}`)).statusCode).toBe(200);
    expect(await webhooks()).toBe(0);
  });

  it('does not remove a webhook for an unknown key, nor add one without the API', async () => {
    expect((await ask('DELETE', `/subscribe/${subscriptionId}`, undefined, generateApiKey())).statusCode).toBe(401);
    await setTenant({ subscription_plan: 'free' });
    const hook = { event_type: 'person_updated', hook_url: 'https://93.184.216.34/other' };
    expect((await ask('POST', '/subscribe', hook)).statusCode).toBe(401);
    expect(await webhooks()).toBe(1);
  });
});
