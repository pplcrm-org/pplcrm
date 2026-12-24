import { createSigner } from 'fast-jwt';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { SettingsController } from './controller';

/** REVIEW12 D4:8. Two sender addresses that are confirmed at the same moment must both be kept. */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
const KEY = 'communications.verified_emails';
const LOCK_POLL_MS = 25;
const LOCK_POLLS = 120;

async function waitForBlockedConnections(count: number): Promise<void> {
  for (let i = 0; i < LOCK_POLLS; i += 1) {
    const { rows } = await sql<{ blocked: number }>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(db);
    if ((rows[0]?.blocked ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error(`Fewer than ${count} connections waited for a lock`);
}

describe('confirming sender addresses', () => {
  let tenantId: string;
  let userId: string;

  const sign = createSigner({
    algorithm: 'HS256',
    key: process.env['SHARED_SECRET'] || env.sharedSecret,
    expiresIn: '1h',
  });
  const confirm = (email: string): Promise<unknown> =>
    new SettingsController().verifySenderEmail(sign({ purpose: 'verify-sender-email', tenant_id: tenantId, email }));
  const addresses = async (): Promise<string[]> => {
    const row = await db
      .selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', KEY)
      .executeTakeFirst();
    return [...row.value].sort();
  };

  beforeEach(async () => {
    [tenantId, userId] = [rand(), rand()];
    await db.insertInto('tenants').values({ id: tenantId, name: 'Senders' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `senders-${userId}@example.com`,
        password: 'x',
        first_name: 'S',
        verified: true,
        role: 'owner',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .updateTable('tenants')
      .set({ admin_id: userId, createdby_id: userId })
      .where('id', '=', tenantId)
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('control: one after the other keeps both, and confirming one again adds nothing', async () => {
    await confirm('one@example.com');
    await confirm('Two@example.com');
    await confirm('one@example.com');
    expect(await addresses()).toEqual(['one@example.com', 'two@example.com']);
  });

  it('two at once are both kept', async () => {
    await confirm('zero@example.com');
    const holder = await db.startTransaction().execute();
    let running: Promise<unknown>[];
    try {
      // Both requests start before either can write.
      await holder.selectFrom('settings').select('id').where('tenant_id', '=', tenantId).forUpdate().execute();
      running = ['one@example.com', 'two@example.com'].map(confirm);
      await waitForBlockedConnections(running.length);
    } finally {
      await holder.commit().execute();
    }
    await Promise.all(running);
    expect(await addresses()).toEqual(['one@example.com', 'two@example.com', 'zero@example.com']);
  });

  it('two at once are both kept when no address was confirmed before', async () => {
    await Promise.all(['one@example.com', 'two@example.com', 'three@example.com'].map(confirm));
    expect(await addresses()).toEqual(['one@example.com', 'three@example.com', 'two@example.com']);
  });
});
