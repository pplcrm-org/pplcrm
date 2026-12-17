import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NewslettersController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

const db = (BaseRepository as any)._db;
const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('NewslettersController.update — status guard', () => {
  const controller = new NewslettersController();
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeAll(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant Newsletter Status' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `test-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Status Guard Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterAll(async () => {
    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function insertNewsletter(status: string): Promise<string> {
    const id = rand();
    await db
      .insertInto('newsletters')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: `Newsletter ${status}`,
        status,
        subject: 'Original subject',
        html_content: '<p>Body</p>',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  }

  async function storedStatus(id: string): Promise<string> {
    const row = await db
      .selectFrom('newsletters')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return String(row.status);
  }

  it('control: updating the subject of a draft newsletter works', async () => {
    const id = await insertNewsletter('draft');

    await controller.update({ tenant_id: tenantId, id, row: { subject: 'New subject', updatedby_id: userId } });

    const row = await db
      .selectFrom('newsletters')
      .select(['subject', 'status'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row.subject).toBe('New subject');
    expect(row.status).toBe('draft');
  });

  // KNOWN DEFECT MAIL-3 (REVIEW9.md / REVIEW10.md) — the generic update accepts status 'draft' on a sent newsletter, which lets it be sent again.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  it.fails('MAIL-3: setting status to draft on a sent newsletter is refused or leaves it sent', async () => {
    const id = await insertNewsletter('sent');

    // Either outcome is acceptable: the call is refused, or it is accepted but the status stays 'sent'.
    await controller
      .update({ tenant_id: tenantId, id, row: { status: 'draft', updatedby_id: userId } })
      .catch(() => undefined);

    expect(await storedStatus(id)).toBe('sent');
  });
});
