import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BaseRepository } from '../../../lib/base.repo';
import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { EmailRepo } from './email.repo';

/**
 * A06-1: Two people may share a second email address (a couple, an office address). The
 * folder list must still return every email once, and paging must still reach the oldest email.
 */
describe('inbox list when two people share a second address', () => {
  const db = BaseRepository.dbInstance;
  const repo = new EmailRepo();
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const SHARED = 'household@example.com';
  const INBOX = ALL_FOLDERS.INBOX;
  const PAGE = 25;
  const TOTAL = 80;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;

  const by = () => ({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId });
  const addPerson = (first_name: string): Promise<unknown> =>
    db
      .insertInto('persons')
      .values({
        ...by(),
        id: rand(),
        campaign_id: campaignId,
        household_id: householdId,
        first_name,
        email: `${first_name.toLowerCase()}-${rand()}@example.com`,
        email2: SHARED,
      })
      .execute();
  const page = async (offset: number): Promise<string[]> => {
    const rows = await repo.getByFolderWithAttachmentFlag(userId, tenantId, campaignId, INBOX, PAGE, offset);
    return rows.map((row) => String(row.id));
  };
  /** What the inbox page does: the next page starts after the different emails it already has. */
  const scrollToEnd = async (): Promise<Set<string>> => {
    const seen = new Set<string>();
    for (;;) {
      const before = seen.size;
      const ids = await page(seen.size);
      ids.forEach((id) => seen.add(id));
      if (ids.length < PAGE || seen.size === before) return seen;
    }
  };

  beforeEach(async () => {
    [tenantId, userId, campaignId, householdId] = [rand(), rand(), rand(), rand()];
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by(),
        id: userId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by(), id: campaignId, admin_id: userId, name: 'C' })
      .execute();
    await db
      .insertInto('households')
      .values({ ...by(), id: householdId, campaign_id: campaignId })
      .execute();
    await db
      .insertInto('emails')
      .values(
        Array.from({ length: TOTAL }, (_, i) => ({
          ...by(),
          campaign_id: campaignId,
          folder_id: INBOX,
          from_email: SHARED,
          subject: `Email ${i}`,
          date_sent: new Date(Date.UTC(2026, 10, 1, 0, i)),
        })),
      )
      .execute();
  });

  afterEach(async () => {
    for (const table of ['emails', 'persons', 'households', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('control: with one person at the address, scrolling reaches every email', async () => {
    await addPerson('Ann');
    expect(new Set(await page(0)).size).toBe(PAGE);
    expect((await scrollToEnd()).size).toBe(TOTAL);
  });

  it('returns each email once on a page', async () => {
    await addPerson('Ann');
    await addPerson('Bob');
    const ids = await page(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('scrolling reaches every email', async () => {
    await addPerson('Ann');
    await addPerson('Bob');
    expect((await scrollToEnd()).size).toBe(TOTAL);
  });
});
