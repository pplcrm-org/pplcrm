import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NewslettersController } from './controller';
import { NewslettersRepo } from './repositories/newsletters.repo';
import { BaseRepository } from '../../lib/base.repo';
import { BadRequestError, ConflictError } from '../../errors/app-errors';

const db = (BaseRepository as any)._db;
const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * MAIL-3 (REVIEW9.md / REVIEW10.md). `newsletters.send` claims any newsletter whose status is not
 * sent/queuing/sending, and resumes from the stored send position only when the status is
 * `paused`. A client that could write `status` through the generic update could therefore move a
 * sent newsletter back to `draft` and mail the whole audience again, or move a paused one to
 * `draft` and restart it from the first recipient. These tests pin the rule that closes that:
 * the generic update may only set `draft` or `scheduled`, and only on a newsletter that is
 * currently `draft` or `scheduled`.
 */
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function insertNewsletter(status: string, sendDate: Date | null = null): Promise<string> {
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
        send_date: sendDate,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  }

  async function stored(id: string): Promise<{ status: string; name: string; send_date: Date | null }> {
    const row = await db
      .selectFrom('newsletters')
      .select(['status', 'name', 'send_date'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return { status: String(row.status), name: String(row.name), send_date: row.send_date };
  }

  const future = (): Date => new Date(Date.now() + ONE_HOUR_MS);

  /** Every stored status from which a client-requested status change must be refused. */
  const LOCKED_STATUSES = ['queuing', 'sending', 'sent', 'paused', 'archived'] as const;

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

  // --- (a) the defect: a newsletter that has left draft/scheduled keeps its status ------------

  it.each(LOCKED_STATUSES)('refuses status draft on a %s newsletter and leaves it unchanged', async (status) => {
    const id = await insertNewsletter(status);

    await expect(
      controller.update({ tenant_id: tenantId, id, row: { status: 'draft', updatedby_id: userId } }),
    ).rejects.toBeInstanceOf(BadRequestError);

    expect((await stored(id)).status).toBe(status);
  });

  it.each(LOCKED_STATUSES)('refuses to schedule a %s newsletter and leaves it unchanged', async (status) => {
    const id = await insertNewsletter(status);

    await expect(
      controller.update({
        tenant_id: tenantId,
        id,
        row: { status: 'scheduled', send_date: future(), updatedby_id: userId },
      }),
    ).rejects.toBeInstanceOf(BadRequestError);

    const after = await stored(id);
    expect(after.status).toBe(status);
    expect(after.send_date).toBeNull();
  });

  it('refuses the whole update, not only the status, when the status change is not allowed', async () => {
    const id = await insertNewsletter('sent');

    await expect(
      controller.update({ tenant_id: tenantId, id, row: { status: 'draft', name: 'Renamed', updatedby_id: userId } }),
    ).rejects.toBeInstanceOf(BadRequestError);

    expect(await stored(id)).toMatchObject({ status: 'sent', name: 'Newsletter sent' });
  });

  it('says why in plain words', async () => {
    const sent = await insertNewsletter('sent');
    const paused = await insertNewsletter('paused');
    const sending = await insertNewsletter('sending');
    const attempt = (id: string) =>
      controller.update({ tenant_id: tenantId, id, row: { status: 'draft', updatedby_id: userId } });

    await expect(attempt(sent)).rejects.toThrow(/already been sent/i);
    await expect(attempt(paused)).rejects.toThrow(/paused partway through sending/i);
    await expect(attempt(sending)).rejects.toThrow(/being sent right now/i);
  });

  it('still allows an edit that does not touch the status of a sent newsletter', async () => {
    const id = await insertNewsletter('sent');

    await controller.update({ tenant_id: tenantId, id, row: { name: 'Renamed', updatedby_id: userId } });

    expect(await stored(id)).toMatchObject({ status: 'sent', name: 'Renamed' });
  });

  // --- (b) the statuses only the server writes can never be requested ------------------------

  it.each(LOCKED_STATUSES)('refuses to set status %s on a draft and leaves it a draft', async (status) => {
    const id = await insertNewsletter('draft');

    await expect(
      controller.update({ tenant_id: tenantId, id, row: { status, updatedby_id: userId } }),
    ).rejects.toBeInstanceOf(BadRequestError);

    expect((await stored(id)).status).toBe('draft');
  });

  it('refuses to add a newsletter that is already sent', async () => {
    await expect(
      controller.add({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Born sent',
        status: 'sent',
        createdby_id: userId,
        updatedby_id: userId,
      } as any),
    ).rejects.toBeInstanceOf(BadRequestError);

    const rows = await db
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('name', '=', 'Born sent')
      .execute();
    expect(rows).toHaveLength(0);
  });

  // --- (c) what the composer does must keep working ------------------------------------------

  it('saves a draft as a draft again', async () => {
    const id = await insertNewsletter('draft');

    await controller.update({
      tenant_id: tenantId,
      id,
      row: { status: 'draft', subject: 'Edited subject', send_date: null, updatedby_id: userId },
    });

    expect((await stored(id)).status).toBe('draft');
  });

  it('schedules a draft that has a future send date', async () => {
    const id = await insertNewsletter('draft');
    const when = future();

    await controller.update({
      tenant_id: tenantId,
      id,
      row: { status: 'scheduled', send_date: when, updatedby_id: userId },
    });

    const after = await stored(id);
    expect(after.status).toBe('scheduled');
    expect(after.send_date?.getTime()).toBe(when.getTime());
  });

  it('moves a scheduled newsletter back to draft', async () => {
    const id = await insertNewsletter('scheduled', future());

    await controller.update({
      tenant_id: tenantId,
      id,
      row: { status: 'draft', send_date: null, updatedby_id: userId },
    });

    expect(await stored(id)).toMatchObject({ status: 'draft', send_date: null });
  });

  it('reschedules a scheduled newsletter to a new future time', async () => {
    const id = await insertNewsletter('scheduled', future());
    const later = new Date(Date.now() + 2 * ONE_HOUR_MS);

    await controller.update({
      tenant_id: tenantId,
      id,
      row: { status: 'scheduled', send_date: later, updatedby_id: userId },
    });

    const after = await stored(id);
    expect(after.status).toBe('scheduled');
    expect(after.send_date?.getTime()).toBe(later.getTime());
  });

  // --- (d) cancelSchedule goes through the same update ---------------------------------------

  it('cancelSchedule moves a scheduled newsletter back to draft and clears its send date', async () => {
    const id = await insertNewsletter('scheduled', future());

    await controller.cancelSchedule(tenantId, id, userId);

    expect(await stored(id)).toMatchObject({ status: 'draft', send_date: null });
  });

  it('cancelSchedule refuses a sent newsletter and leaves it sent', async () => {
    const id = await insertNewsletter('sent');

    await expect(controller.cancelSchedule(tenantId, id, userId)).rejects.toBeInstanceOf(BadRequestError);

    expect((await stored(id)).status).toBe('sent');
  });

  // --- (e) the write itself is conditional, so a send that claims the row first wins ----------

  it('refuses when a send claims the newsletter between the status read and the write', async () => {
    const id = await insertNewsletter('draft');
    // The controller reads the row and sees `draft`; before it writes, a concurrent
    // newsletters.send claims the row (status → queuing). Simulated by flipping the stored status
    // immediately after that first read returns.
    const readRow = controller.getOneById.bind(controller);
    vi.spyOn(controller, 'getOneById').mockImplementationOnce(async (input) => {
      const row = await readRow(input);
      await db
        .updateTable('newsletters')
        .set({ status: 'queuing' })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', id)
        .execute();
      return row;
    });

    await expect(
      controller.update({ tenant_id: tenantId, id, row: { status: 'draft', name: 'Renamed', updatedby_id: userId } }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Nothing was written: the status the send set is intact, and so is the name.
    expect(await stored(id)).toMatchObject({ status: 'queuing', name: 'Newsletter draft' });
  });

  it('the repository write matches no row when the stored status is not draft or scheduled', async () => {
    const repo = new NewslettersRepo();
    const sending = await insertNewsletter('sending');
    const draft = await insertNewsletter('draft');

    const refused = await repo.update({ tenant_id: tenantId, id: sending, row: { status: 'draft' } });
    const written = (await repo.update({
      tenant_id: tenantId,
      id: draft,
      row: { status: 'scheduled', send_date: future() },
    })) as Record<string, unknown> | undefined;

    expect(refused).toBeUndefined();
    expect((await stored(sending)).status).toBe('sending');
    expect(written?.['status']).toBe('scheduled');
  });

  it('a status write for another tenant matches no row', async () => {
    const repo = new NewslettersRepo();
    const id = await insertNewsletter('draft');

    const result = await repo.update({ tenant_id: rand(), id, row: { status: 'scheduled', send_date: future() } });

    expect(result).toBeUndefined();
    expect((await stored(id)).status).toBe('draft');
  });
});
