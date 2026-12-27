import type { Kysely } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { MsOAuthService } from '../ms-sync/ms-oauth.service';
import { GoogleOAuthService, NEEDS_FULL_SYNC } from './google-oauth.service';

/**
 * Every campaign connects its own mailbox. What is recorded about one connection, and a request to read
 * its recent mail again, must not reach the mailbox of another campaign or another workspace.
 */
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const POSITION = 'stored-position';

const PROVIDERS = [
  {
    provider: 'Google',
    table: 'google_oauth_tokens',
    service: (db: Kysely<Models>) => new GoogleOAuthService(db, { clientId: 'x', clientSecret: 'x', redirectUri: 'x' }),
  },
  {
    provider: 'Microsoft',
    table: 'ms_oauth_tokens',
    service: (db: Kysely<Models>) =>
      new MsOAuthService(db, { clientId: 'x', clientSecret: 'x', redirectUri: 'x', tenantId: 'x' }),
  },
] as const;

describe.each(PROVIDERS)('the $provider mailbox of one campaign', ({ table, service }) => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let campaignId: string;

  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;

  /** A workspace whose campaigns are all connected and read up to POSITION; returns the campaign ids. */
  async function addWorkspace(id: string, campaigns: number): Promise<string[]> {
    const userId = rand();
    const audit = { tenant_id: id, createdby_id: userId, updatedby_id: userId };
    await db().insertInto('tenants').values({ id, name: 'Mailboxes' }).execute();
    await db()
      .insertInto('authusers')
      .values({ ...audit, id: userId, email: `${userId}@example.com`, password: 'x', first_name: 'S', role: 'owner' })
      .execute();
    const ids = Array.from({ length: campaigns }, rand);
    for (const campaign_id of ids) {
      await db()
        .insertInto('campaigns')
        .values({ ...audit, id: campaign_id, admin_id: userId, name: `Campaign ${campaign_id}` })
        .execute();
      await db()
        .insertInto(table)
        .values({
          tenant_id: id,
          campaign_id,
          user_id: userId,
          access_token: 'a',
          refresh_token: 'r',
          expires_at: new Date(),
          delta_link: POSITION,
        })
        .execute();
    }
    return ids;
  }

  /** [stored position, stored error] of every connection, the campaign under test first. */
  async function connections(): Promise<[string | null, string | null][]> {
    const rows: { campaign_id: string; delta_link: string | null; last_sync_error: string | null }[] = await db()
      .selectFrom(table)
      .select(['campaign_id', 'delta_link', 'last_sync_error'])
      .where('campaign_id', 'in', [campaignId, ...others])
      .execute();
    const byCampaign = new Map(rows.map((r) => [String(r.campaign_id), r]));
    return [campaignId, ...others].map((id) => {
      const row = byCampaign.get(id);
      return [row?.delta_link ?? null, row?.last_sync_error ?? null];
    });
  }
  let others: string[];

  beforeEach(async () => {
    tenantId = rand();
    const [own, second] = (await addWorkspace(tenantId, 2)) as [string, string];
    campaignId = own;
    others = [second, ...(await addWorkspace(rand(), 1))];
  });

  it('a request to read recent mail again changes only that mailbox', async () => {
    await service(ctx.trx).resetDeltaLink(tenantId, campaignId);
    expect(await connections()).toEqual([
      [NEEDS_FULL_SYNC, null],
      [POSITION, null],
      [POSITION, null],
    ]);
  });

  it('a failed sync is recorded on that mailbox only, and keeps its position', async () => {
    await service(ctx.trx).recordSyncError(tenantId, campaignId, 'The sync failed.');
    expect(await connections()).toEqual([
      [POSITION, 'The sync failed.'],
      [POSITION, null],
      [POSITION, null],
    ]);
  });
});
