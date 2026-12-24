import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateApiKey, getKeyPreview, hashApiKey } from '../../lib/api-key';
import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import { removeWorkspace, seedAutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import { PersonsService } from '../persons/services/persons.service';
import zapierInboundRoute from './zapier-inbound.route';

/**
 * Two "Create or update person" requests for one new address that arrive together (A05-9). The second
 * was answered with 500 and its fields were not stored.
 */
describe('two upserts of the same new email address', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let app: FastifyInstance;
  let w: AutomationWorkspace;
  let key: string;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(zapierInboundRoute);
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .updateTable('tenants')
      .set({ createdby_id: w.userId, placeholder_household_id: w.householdId })
      .where('id', '=', w.tenantId)
      .execute();
    await db
      .insertInto('settings')
      .values({ ...by, key: 'current_campaign', value: { id: Number(w.campaignId) } })
      .execute();
    key = generateApiKey();
    await db
      .insertInto('workspace_api_keys')
      .values({ tenant_id: w.tenantId, slot: 1, key_hash: hashApiKey(key), key_preview: getKeyPreview(key) })
      .execute();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await db
      .updateTable('tenants')
      .set({ createdby_id: null, placeholder_household_id: null })
      .where('id', '=', w.tenantId)
      .execute();
    await db.deleteFrom('workspace_api_keys').where('tenant_id', '=', w.tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', w.tenantId).execute();
    await removeWorkspace(w);
  });

  const upsert = (payload: object) =>
    app.inject({ method: 'POST', url: '/persons/upsert', payload, headers: { authorization: `Bearer ${key}` } });
  const stored = () =>
    db.selectFrom('persons').select(['first_name', 'mobile']).where('tenant_id', '=', w.tenantId).execute();

  it('control: one after the other, both are stored', async () => {
    expect((await upsert({ email: 'kim@example.com', first_name: 'Kim' })).statusCode).toBe(201);
    expect((await upsert({ email: 'kim@example.com', mobile: '4165550142' })).statusCode).toBe(200);
    expect(await stored()).toHaveLength(1);
  });

  it('together, both are answered with success', async () => {
    // Both requests have searched for the address before either of them adds the person.
    const original = PersonsService.prototype.addPerson;
    let waiting = 0;
    let release = (): void => undefined;
    const bothSearched = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(PersonsService.prototype, 'addPerson').mockImplementation(async function (this: PersonsService, ...args) {
      if (++waiting === 2) release();
      await bothSearched;
      return original.apply(this, args);
    });
    const answers = await Promise.all([
      upsert({ email: 'kim@example.com', first_name: 'Kim' }),
      upsert({ email: 'kim@example.com', mobile: '4165550142' }),
    ]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 201]);
    expect(await stored()).toEqual([{ first_name: 'Kim', mobile: '4165550142' }]);
  });
});
