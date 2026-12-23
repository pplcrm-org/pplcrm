import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CampaignsRouter } from './trpc.router';

/**
 * `campaigns.startdate` and `enddate` are Postgres `date` columns. The database driver turns them into
 * Date objects, while the campaign form, the campaign page and the automation form read only
 * `YYYY-MM-DD` text: they showed no dates, and saving any other field stored both as empty.
 * (C2:ADMIN-1, S7:UI-1)
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

const DATES = { startdate: '2026-09-01', enddate: '2026-11-03' };

describe('campaign dates sent to the browser', () => {
  let tenantId: string;
  let caller: ReturnType<typeof CampaignsRouter.createCaller>;

  beforeEach(async () => {
    tenantId = rand();
    const userId = rand();
    const sessionId = `campaign-dates-${tenantId}`;
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Campaign dates' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `campaign-dates-${userId}@example.com`,
        password: 'x',
        first_name: 'Test',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('sessions')
      .values({ session_id: hashToken(sessionId), user_id: userId, tenant_id: tenantId, ip_address: '127.0.0.1' })
      .execute();
    caller = CampaignsRouter.createCaller({
      auth: { tenant_id: tenantId, user_id: userId, session_id: sessionId, name: 'Test Owner' },
    } as unknown as Parameters<typeof CampaignsRouter.createCaller>[0]);
  });

  afterEach(async () => {
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    for (const table of ['background_jobs', 'user_activity', 'sessions', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const addCampaign = (dates: { startdate: string | null; enddate: string | null } = DATES) =>
    caller.add({ name: 'Riverdale', kind: 'election', description: null, notes: null, ...dates });

  const datesOf = (row: { startdate?: unknown; enddate?: unknown } | undefined) => ({
    startdate: row?.startdate,
    enddate: row?.enddate,
  });

  const storedDates = (id: string) =>
    db
      .selectFrom('campaigns')
      .select((eb) => [
        eb.cast<string | null>('startdate', 'text').as('startdate'),
        eb.cast<string | null>('enddate', 'text').as('enddate'),
      ])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  it('control: stores the days that were typed, and null clears them', async () => {
    const id = String((await addCampaign()).id);
    expect(await storedDates(id)).toEqual(DATES);

    await caller.update({ id, data: { startdate: null, enddate: null } });
    expect(await storedDates(id)).toEqual({ startdate: null, enddate: null });
  });

  it('gives the edit form the text that was typed', async () => {
    const id = String((await addCampaign()).id);
    expect(datesOf(await caller.getById(id))).toEqual(DATES);
  });

  it('gives every campaign list the text that was typed', async () => {
    const id = String((await addCampaign()).id);
    const context = await caller.getContext();
    expect(datesOf(context.campaigns.find((c) => c.id === id))).toEqual(DATES);
    expect(datesOf((await caller.getSwitcherList()).find((c) => String(c.id) === id))).toEqual(DATES);
    expect(datesOf((await caller.getAll({})).rows.find((c) => String(c['id']) === id))).toEqual(DATES);
  });

  it('answers a create and a save with the text that was typed', async () => {
    const created = await addCampaign();
    expect(datesOf(created)).toEqual(DATES);
    const updated = await caller.update({ id: String(created.id), data: { name: 'Renamed' } });
    expect(datesOf(updated || undefined)).toEqual(DATES);
  });

  it('keeps an empty date empty', async () => {
    const id = String((await addCampaign({ startdate: null, enddate: DATES.enddate })).id);
    expect(datesOf(await caller.getById(id))).toEqual({ startdate: null, enddate: DATES.enddate });
  });

  it('leaves both dates alone when the form saves back what it was given', async () => {
    const id = String((await addCampaign()).id);
    const loaded = await caller.getById(id);
    // What campaign-form.ts does: a value that is not text becomes an empty box, saved as null.
    const box = (value: unknown): string | null => (typeof value === 'string' ? value : null);
    await caller.update({
      id,
      data: { description: 'New', startdate: box(loaded?.startdate), enddate: box(loaded?.enddate) },
    });
    expect(await storedDates(id)).toEqual(DATES);
  });
});
