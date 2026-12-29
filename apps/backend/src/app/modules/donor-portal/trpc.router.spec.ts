import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { PortalLinksRepo } from './repositories/portal-links.repo';
import { DonorPortalRouter } from './trpc.router';

/**
 * What staff do with a donor's private link: send it, and stop it. The link opens the donor's giving
 * history, so a link that was sent to the wrong person must be possible to stop on every plan.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

interface Office {
  tenantId: string;
  userId: string;
  campaignId: string;
  householdId: string;
  sessionToken: string;
}

async function office(plan: string): Promise<Office> {
  const [tenantId, userId, campaignId, householdId] = [rand(), rand(), rand(), rand()];
  const sessionToken = `donor-link-${rand()}`;
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Giving', slug: `test-${tenantId}`, subscription_plan: plan })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...by,
      id: userId,
      email: `staff-${userId}@example.com`,
      password: 'x',
      first_name: 'Sam',
      last_name: 'Staff',
      role: 'owner',
      verified: true,
    })
    .execute();
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(sessionToken),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ ...by, id: campaignId, admin_id: userId, name: 'Office', kind: 'office' })
    .execute();
  await db
    .insertInto('households')
    .values({ ...by, id: householdId, campaign_id: campaignId })
    .execute();
  return { tenantId, userId, campaignId, householdId, sessionToken };
}

async function donor(at: Office, email: string | null): Promise<string> {
  const row = await db
    .insertInto('persons')
    .values({
      tenant_id: at.tenantId,
      createdby_id: at.userId,
      updatedby_id: at.userId,
      campaign_id: at.campaignId,
      household_id: at.householdId,
      first_name: 'Dana',
      email,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

async function remove(tenantId: string): Promise<void> {
  for (const table of [
    'background_jobs',
    'user_activity',
    'donor_portal_links',
    'persons',
    'households',
    'campaigns',
    'sessions',
    'authusers',
  ] as const) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('staff actions on a donor’s private link', () => {
  const links = new PortalLinksRepo();
  let ours: Office;
  let theirs: Office;

  beforeEach(async () => {
    ours = await office('grassroots');
    theirs = await office('grassroots');
  });
  afterEach(async () => {
    await remove(ours.tenantId);
    await remove(theirs.tenantId);
  });

  const staff = (at: Office) =>
    DonorPortalRouter.createCaller({
      auth: { tenant_id: at.tenantId, user_id: at.userId, session_id: at.sessionToken },
    } as never);
  const opens = async (at: Office, personId: string, token: string): Promise<boolean> => {
    const link = await links.resolveByToken(token);
    return link != null && String(link.tenant_id) === at.tenantId && String(link.person_id) === personId;
  };
  const tokenOf = (url: string | null): string => {
    if (url == null) throw new Error('expected the link to be returned');
    return new URL(url).pathname.split('/').pop() ?? '';
  };
  const activity = async (at: Office): Promise<string[]> =>
    (await db.selectFrom('user_activity').select('activity').where('tenant_id', '=', at.tenantId).execute()).map(
      (row) => row.activity,
    );
  const mails = async (at: Office): Promise<Record<string, unknown>[]> =>
    (await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', at.tenantId).execute()).map(
      (row) => row.payload as Record<string, unknown>,
    );

  it('sending emails the donor one working link', async () => {
    const dana = await donor(ours, 'dana@example.com');
    const sent = await staff(ours).sendLink({ personId: dana });

    expect(sent.emailed).toBe(true);
    expect(await opens(ours, dana, tokenOf(sent.url))).toBe(true);
    const queued = await mails(ours);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ to: 'dana@example.com', audience: 'contact' });
    expect(String(queued[0]?.['text'])).toContain(sent.url);
    expect(await activity(ours)).toEqual(['Sent a giving-portal link']);
  });

  it('sending says so when there is no address to email, and still gives the link to copy', async () => {
    const dana = await donor(ours, null);
    const sent = await staff(ours).sendLink({ personId: dana });
    expect(sent.emailed).toBe(false);
    expect(await mails(ours)).toEqual([]);
    expect(await opens(ours, dana, tokenOf(sent.url))).toBe(true);
  });

  it('stopping ends every link of that donor and no other', async () => {
    const [dana, wes] = [await donor(ours, null), await donor(ours, null)];
    const mint = async (personId: string) =>
      (await links.mint({ tenant_id: ours.tenantId, person_id: personId })).token;
    const [first, second, other] = [await mint(dana), await mint(dana), await mint(wes)];

    expect(await staff(ours).revokeLinks({ personId: dana })).toEqual({ revoked: 2 });
    expect([await opens(ours, dana, first), await opens(ours, dana, second)]).toEqual([false, false]);
    expect(await opens(ours, wes, other)).toBe(true);

    // Nothing is left to stop, so nothing is written in the donor's history either.
    expect(await staff(ours).revokeLinks({ personId: dana })).toEqual({ revoked: 0 });
    expect(await activity(ours)).toEqual(['Revoked the giving-portal links']);
  });

  it('reaches no donor of another workspace', async () => {
    const uma = await donor(theirs, 'uma@example.com');
    const { token } = await links.mint({ tenant_id: theirs.tenantId, person_id: uma });

    await expect(staff(ours).revokeLinks({ personId: uma })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(staff(ours).sendLink({ personId: uma })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(await opens(theirs, uma, token)).toBe(true);
    expect([...(await mails(ours)), ...(await mails(theirs)), ...(await activity(ours))]).toEqual([]);
  });

  // P2-2: the donor page shows giving in every campaign and lets its holder change a monthly gift.
  describe('a caller limited to one campaign', () => {
    let editorToken: string;
    let editorId: string;
    let otherCampaign: string;

    beforeEach(async () => {
      editorId = rand();
      otherCampaign = rand();
      editorToken = `donor-link-editor-${rand()}`;
      const by = { tenant_id: ours.tenantId, createdby_id: ours.userId, updatedby_id: ours.userId };
      await db
        .insertInto('campaigns')
        .values({ ...by, id: otherCampaign, admin_id: ours.userId, name: 'By-election', kind: 'election' })
        .execute();
      // No campaign assigned, so the Editor is limited to the office campaign.
      await db
        .insertInto('authusers')
        // 'user' is the stored name of the Editor role.
        .values({
          ...by,
          id: editorId,
          email: `ed-${editorId}@example.com`,
          password: 'x',
          role: 'user',
          verified: true,
        })
        .execute();
      await db
        .insertInto('sessions')
        .values({
          id: rand(),
          session_id: hashToken(editorToken),
          user_id: editorId,
          tenant_id: ours.tenantId,
          ip_address: '127.0.0.1',
          status: 'active',
          expires_at: new Date(Date.now() + 60 * 60 * 1000),
        })
        .execute();
    });
    afterEach(async () => {
      await db.deleteFrom('donation_receipts').where('tenant_id', '=', ours.tenantId).execute();
      await db.deleteFrom('donation_pledges').where('tenant_id', '=', ours.tenantId).execute();
      await db.deleteFrom('donations').where('tenant_id', '=', ours.tenantId).execute();
    });

    const editor = () =>
      DonorPortalRouter.createCaller({
        auth: { tenant_id: ours.tenantId, user_id: editorId, session_id: editorToken },
      } as never);
    const gift = (personId: string, campaignId: string) =>
      db
        .insertInto('donations')
        .values({ tenant_id: ours.tenantId, campaign_id: campaignId, person_id: personId, amount: 2500 })
        .execute();
    const liveLinks = async (personId: string): Promise<number> =>
      (await links.statusForPerson({ tenant_id: ours.tenantId, person_id: personId })).live_count;

    it('gets the link emailed to the donor, and is not given the link itself', async () => {
      const dana = await donor(ours, 'dana@example.com');
      await gift(dana, ours.campaignId);

      const sent = await editor().sendLink({ personId: dana });

      expect(sent).toMatchObject({ url: null, emailed: true });
      expect(await mails(ours)).toHaveLength(1);
      expect(await liveLinks(dana)).toBe(1);
    });

    it('is refused when the donor has a gift in another campaign, and no link is made', async () => {
      const dana = await donor(ours, 'dana@example.com');
      await gift(dana, otherCampaign);

      await expect(editor().sendLink({ personId: dana })).rejects.toMatchObject({ code: 'FORBIDDEN' });

      expect(await liveLinks(dana)).toBe(0);
      expect(await mails(ours)).toEqual([]);
      // The owner is not limited, and still gets the link to copy.
      expect((await staff(ours).sendLink({ personId: dana })).url).toContain('/g/');
    });

    it('is refused when the donor has a monthly gift in another campaign', async () => {
      const dana = await donor(ours, 'dana@example.com');
      await db
        .insertInto('donation_pledges')
        .values({
          tenant_id: ours.tenantId,
          campaign_id: otherCampaign,
          person_id: dana,
          monthly_amount: 1000,
          createdby_id: ours.userId,
          updatedby_id: ours.userId,
        })
        .execute();

      await expect(editor().sendLink({ personId: dana })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await liveLinks(dana)).toBe(0);
    });

    it('is refused when the donor has an issued receipt of another campaign', async () => {
      const dana = await donor(ours, 'dana@example.com');
      await db
        .insertInto('donation_receipts')
        .values({
          tenant_id: ours.tenantId,
          kind: 'acknowledgement',
          year: 2026,
          serial: 1,
          receipt_number: 'A-2026-0001',
          person_id: dana,
          campaign_id: otherCampaign,
          donor_name: 'Dana',
          amount_cents: 2500,
          eligible_cents: 2500,
          issuer_snapshot: JSON.stringify({}),
          createdby_id: ours.userId,
          updatedby_id: ours.userId,
        })
        .execute();

      await expect(editor().sendLink({ personId: dana })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await liveLinks(dana)).toBe(0);
    });

    it('is refused when the donor has no email address, because the link would reach nobody', async () => {
      const dana = await donor(ours, null);
      await expect(editor().sendLink({ personId: dana })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(await liveLinks(dana)).toBe(0);
    });
  });

  it('on the Free plan a link can no longer be sent, but can still be stopped', async () => {
    const dana = await donor(ours, 'dana@example.com');
    const { token } = await links.mint({ tenant_id: ours.tenantId, person_id: dana });
    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', ours.tenantId).execute();

    await expect(staff(ours).sendLink({ personId: dana })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await mails(ours)).toEqual([]);
    expect(await staff(ours).revokeLinks({ personId: dana })).toEqual({ revoked: 1 });
    expect(await opens(ours, dana, token)).toBe(false);
  });
});
