import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isUrgentNotification, type IAuthKeyPayload, type JoinCodeRow } from '@common';

import { env } from '../../../env';
import { BadRequestError, ConflictError, NotFoundError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { runWithTenant } from '../../lib/tenant-context';
import { CompanionAccessController } from './controller';

/**
 * The limit on how many volunteers one join link accepts: it counts people who verified for the first
 * time through the link, an admin can raise it in steps of 100 up to 500, and the admins are told at
 * 80% and when it is full. Counters are set directly to just under a limit; the steps that cross it
 * are real requests.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const REFUSAL = 'That code is not accepting new volunteers. Ask your organizer for a new link.';
const FULL = 'This link is full. Ask your organizer for a new one.';
const NEARLY_FULL_TITLE = 'A volunteer link is nearly full';
const FULL_TITLE = 'A volunteer link is full';

interface Fixture {
  tenantId: string;
  adminId: string;
  ownerId: string;
  editorId: string;
  campaignId: string;
  turfId: string;
}

async function seedFixture(): Promise<Fixture> {
  const [tenantId, adminId, ownerId, editorId, campaignId, householdId, turfId] = Array.from({ length: 7 }, rand) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const by = { createdby_id: adminId, updatedby_id: adminId };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Link limit spec', subscription_plan: 'grassroots', campaign_addon_status: 'active' })
    .execute();
  for (const [id, role] of [
    [adminId, 'admin'],
    [ownerId, 'owner'],
    [editorId, 'user'],
  ]) {
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `ll-${id}@example.com`,
        password: 'x',
        first_name: 'Staff',
        last_name: String(role),
        role,
        verified: true,
        ...by,
      })
      .execute();
  }
  await db
    .insertInto('campaigns')
    .values({ id: campaignId, tenant_id: tenantId, admin_id: adminId, name: 'North', ...by })
    .execute();
  await db
    .insertInto('households')
    .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...by })
    .execute();
  await db.updateTable('tenants').set({ placeholder_household_id: householdId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('turfs')
    .values({ id: turfId, tenant_id: tenantId, campaign_id: campaignId, name: 'Maple', status: 'active', ...by })
    .execute();
  return { tenantId, adminId, ownerId, editorId, campaignId, turfId };
}

async function cleanFixture(f: Fixture): Promise<void> {
  const t = f.tenantId;
  await db.deleteFrom('rate_limits').where('key', 'like', `%${t}%`).execute();
  await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', t).execute();
  for (const table of [
    'background_jobs',
    'notifications',
    'companion_sessions',
    'companion_approval_tokens',
    'companion_organizer_tokens',
    'companion_volunteers',
    'campaign_join_codes',
    'user_activity',
    'profiles',
    'turf_assignments',
    'turfs',
    'persons',
    'households',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', t).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', t).execute();
}

describe('volunteer link limit', () => {
  const controller = new CompanionAccessController();
  let f: Fixture;
  let auth: IAuthKeyPayload;
  let enqueueMail: ReturnType<typeof vi.spyOn>;
  let ipCounter = 0;

  // The per-IP burst limit is a different guard; give every call its own address.
  const nextIp = (): string => {
    ipCounter += 1;
    return `192.0.2.${ipCounter}`;
  };
  const newEmail = (): string => `limit-${rand()}@example.com`;
  const create = (data: { turf_id?: string; label?: string } = {}): Promise<JoinCodeRow> =>
    controller.createJoinCode(auth, { campaign_id: f.campaignId, label: 'Saturday launch', ...data });
  const start = (code: string, email: string) => controller.joinStart({ code, first_name: 'Vol', email }, nextIp());
  const mails = (): { to: string; subject: string; text: string; html: unknown }[] =>
    enqueueMail.mock.calls.map((call: unknown[]) => call[0] as never);
  const codeSentTo = (email: string): string => {
    const text = mails()
      .filter((m) => m.to === email)
      .at(-1)?.text;
    return /\b(\d{6})\b/.exec(text ?? '')?.[1] ?? 'no code was sent';
  };
  const confirm = (claim: string, email: string) =>
    controller.verifyConfirm('join', claim, codeSentTo(email), 'vitest');
  const joinFully = async (code: string, email = newEmail()) => {
    const { claim } = await start(code, email);
    return confirm(claim, email);
  };
  const setLink = (id: string, values: Record<string, unknown>) =>
    db
      .updateTable('campaign_join_codes')
      .set(values)
      .where('tenant_id', '=', f.tenantId)
      .where('id', '=', id)
      .execute();
  const readLink = async (id: string): Promise<{ use_count: number; verified_count: number; max_uses: number }> =>
    db
      .selectFrom('campaign_join_codes')
      .select(['use_count', 'verified_count', 'max_uses'])
      .where('tenant_id', '=', f.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  const volunteerOf = (email: string) =>
    db
      .selectFrom('companion_volunteers')
      .innerJoin('persons', 'persons.id', 'companion_volunteers.person_id')
      .select(['companion_volunteers.id', 'companion_volunteers.status', 'companion_volunteers.verified_at'])
      .where('persons.tenant_id', '=', f.tenantId)
      .where('persons.email', '=', email)
      .executeTakeFirst();
  const bells = (title: string): Promise<{ user_id: string; type: string; message: string; link: string }[]> =>
    db
      .selectFrom('notifications')
      .select(['user_id', 'type', 'message', 'link'])
      .where('tenant_id', '=', f.tenantId)
      .where('title', '=', title)
      .execute();
  const peopleCount = async (): Promise<number> =>
    (await db.selectFrom('persons').select('id').where('tenant_id', '=', f.tenantId).execute()).length;

  beforeEach(async () => {
    f = await seedFixture();
    auth = { tenant_id: f.tenantId, user_id: f.adminId, name: 'Avery Admin', session_id: 'sess', role: 'admin' };
    enqueueMail = vi
      .spyOn(TransactionalEmailService.prototype, 'enqueueMail')
      .mockImplementation((): Promise<void> => Promise.resolve());
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanFixture(f);
  });

  describe('who is counted', () => {
    it('counts a person once, however many codes they ask for and phones they verify', async () => {
      const link = await create();
      expect(link).toMatchObject({ max_uses: 200, verified_count: 0, use_count: 0 });
      const email = newEmail();
      await start(link.code, email);
      await start(link.code, email);
      expect(await readLink(link.id)).toMatchObject({ use_count: 2, verified_count: 0 });

      await joinFully(link.code, email);
      expect(await readLink(link.id)).toMatchObject({ use_count: 3, verified_count: 1 });
      await joinFully(link.code, email);
      expect(await readLink(link.id)).toMatchObject({ use_count: 4, verified_count: 1 });
    });

    it('does not count someone on a second link when they already verified through the first', async () => {
      const [first, second] = [await create(), await create()];
      const email = newEmail();
      await joinFully(first.code, email);
      await joinFully(second.code, email);
      expect((await readLink(first.id)).verified_count).toBe(1);
      expect((await readLink(second.id)).verified_count).toBe(0);
    });

    it('counts one person when the same code is confirmed twice at once', async () => {
      const link = await create();
      const email = newEmail();
      const { claim } = await start(link.code, email);
      const results = await Promise.allSettled([confirm(claim, email), confirm(claim, email)]);
      expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
      expect((await readLink(link.id)).verified_count).toBe(1);
    });

    it('lists people waiting for approval, and not those who never verified', async () => {
      const link = await create();
      await start(link.code, newEmail());
      await joinFully(link.code);
      const [row] = await controller.getJoinCodes(auth, f.campaignId);
      expect(row).toMatchObject({ verified_count: 1, pending_count: 1, use_count: 2 });
    });
  });

  describe('a full link', () => {
    it('gives the last place to one of two people who confirm at once', async () => {
      const link = await create();
      await setLink(link.id, { verified_count: 199 });
      const people = [newEmail(), newEmail()];
      const claims: string[] = [];
      for (const email of people) claims.push((await start(link.code, email)).claim);

      const results = await Promise.allSettled(people.map((email, i) => confirm(String(claims[i]), email)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(refused?.reason).toBeInstanceOf(ConflictError);
      expect((await readLink(link.id)).verified_count).toBe(200);

      const verified = (await Promise.all(people.map(volunteerOf))).filter((v) => v?.verified_at);
      expect(verified).toHaveLength(1);
    });

    it('refuses a new person before anything is written or sent', async () => {
      const link = await create();
      await setLink(link.id, { verified_count: 200 });
      await expect(start(link.code, newEmail())).rejects.toThrow(REFUSAL);
      expect(await peopleCount()).toBe(0);
      expect(enqueueMail).not.toHaveBeenCalled();
      expect((await readLink(link.id)).use_count).toBe(0);
    });

    it('refuses a person already in the CRM who is not a verified volunteer, with the same answer', async () => {
      const [open, full] = [await create(), await create()];
      const email = newEmail();
      await start(open.code, email);
      await setLink(full.id, { verified_count: 200 });
      await expect(start(full.code, email)).rejects.toThrow(REFUSAL);
    });

    it('refuses the confirm when the link filled up after the code was sent, and lets them in once raised', async () => {
      const link = await create();
      const email = newEmail();
      const { claim } = await start(link.code, email);
      await setLink(link.id, { verified_count: 200 });

      const refused = await confirm(claim, email).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(ConflictError);
      expect((refused as Error).message).toBe(FULL);
      expect(await volunteerOf(email)).toMatchObject({ status: 'invited', verified_at: null });
      const sessions = await db
        .selectFrom('companion_sessions')
        .select('id')
        .where('tenant_id', '=', f.tenantId)
        .execute();
      expect(sessions).toHaveLength(0);

      await controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 200 });
      expect((await confirm(claim, email)).status).toBe('pending_approval');
      expect((await readLink(link.id)).verified_count).toBe(201);
    });

    it('still signs in a verified or approved volunteer on a new phone, without taking a place', async () => {
      const link = await create();
      const [waiting, approved] = [newEmail(), newEmail()];
      await joinFully(link.code, waiting);
      await joinFully(link.code, approved);
      await controller.approveVolunteer(auth, String((await volunteerOf(approved))?.id));
      await setLink(link.id, { verified_count: 200 });

      const access = await controller.getAccess('join', link.code, null);
      expect(access).toMatchObject({ state: 'need_identity', full: true });
      expect((await joinFully(link.code, waiting)).status).toBe('pending_approval');
      expect((await joinFully(link.code, approved)).status).toBe('ready');
      expect((await readLink(link.id)).verified_count).toBe(200);
    });

    it('does not let a revoked volunteer back in', async () => {
      const link = await create();
      const email = newEmail();
      await joinFully(link.code, email);
      await controller.revokeVolunteer(auth, String((await volunteerOf(email))?.id));
      await setLink(link.id, { verified_count: 200 });
      await expect(start(link.code, email)).rejects.toThrow(REFUSAL);
    });
  });

  describe('sign-up requests', () => {
    it('accepts three for each allowed volunteer, and more once the limit is raised', async () => {
      const link = await create();
      await setLink(link.id, { use_count: 599 });
      await start(link.code, newEmail());
      expect((await readLink(link.id)).use_count).toBe(600);

      await expect(start(link.code, newEmail())).rejects.toThrow(REFUSAL);
      expect((await controller.getAccess('join', link.code, null)).state).toBe('dead');
      expect(enqueueMail).toHaveBeenCalledTimes(1);

      await controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 200 });
      await start(link.code, newEmail());
      expect(await readLink(link.id)).toMatchObject({ use_count: 601, max_uses: 300 });
    });

    it('gives the last request to one of two people who ask at once', async () => {
      const link = await create();
      await setLink(link.id, { use_count: 599 });
      const results = await Promise.allSettled([start(link.code, newEmail()), start(link.code, newEmail())]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await readLink(link.id)).use_count).toBe(600);
      expect(await peopleCount()).toBe(1);
    });
  });

  describe('allowing 100 more', () => {
    it('raises the limit and records who did it', async () => {
      const link = await create();
      const raised = await controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 200 });
      expect(raised).toMatchObject({ id: link.id, code: link.code, max_uses: 300 });

      const log = await db
        .selectFrom('user_activity')
        .select(['user_id', 'metadata'])
        .where('tenant_id', '=', f.tenantId)
        .where('entity', '=', 'campaign_join_codes')
        .where('activity', '=', 'update')
        .execute();
      expect(log).toHaveLength(1);
      expect(String(log[0].user_id)).toBe(f.adminId);
      expect(log[0].metadata).toMatchObject({ action: 'join_code_limit_raised', previous_limit: 200, limit: 300 });
    });

    it('raises once for a double click and refuses the stale one', async () => {
      const link = await create();
      const click = () => controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 200 });
      const results = await Promise.allSettled([click(), click()]);
      const refused = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(refused?.reason).toBeInstanceOf(ConflictError);
      expect((refused?.reason as Error).message).toBe('Someone already changed this link. Its limit is now 300.');
      expect((await readLink(link.id)).max_uses).toBe(300);
    });

    it('stops at 500', async () => {
      const link = await create();
      await setLink(link.id, { max_uses: 450 });
      expect((await controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 450 })).max_uses).toBe(500);
      const refused = controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 500 });
      await expect(refused).rejects.toBeInstanceOf(BadRequestError);
      await expect(refused).rejects.toThrow('500 volunteers is the maximum for one link. Create another link.');
    });

    it('refuses a link that was turned off', async () => {
      const link = await create();
      await controller.revokeJoinCode(auth, link.id);
      await expect(controller.raiseJoinCodeLimit(auth, { id: link.id, current_limit: 200 })).rejects.toBeInstanceOf(
        BadRequestError,
      );
    });

    it('cannot reach a link in another workspace', async () => {
      const link = await create();
      const other = await seedFixture();
      try {
        const stranger = { ...auth, tenant_id: other.tenantId, user_id: other.adminId };
        await expect(
          controller.raiseJoinCodeLimit(stranger, { id: link.id, current_limit: 200 }),
        ).rejects.toBeInstanceOf(NotFoundError);
        expect((await readLink(link.id)).max_uses).toBe(200);
      } finally {
        await cleanFixture(other);
      }
    });

    it('cannot reach a link outside the campaign the caller is limited to', async () => {
      const link = await create();
      const input = { id: link.id, current_limit: 200 };
      const asPinned = (campaignId: string) =>
        runWithTenant(f.tenantId, () => controller.raiseJoinCodeLimit(auth, input), campaignId);
      await expect(asPinned(rand())).rejects.toBeInstanceOf(NotFoundError);
      expect((await readLink(link.id)).max_uses).toBe(200);
      expect((await asPinned(f.campaignId)).max_uses).toBe(300);
    });

    it('a replacement from Rotate code starts again at 200', async () => {
      const link = await create();
      await setLink(link.id, { max_uses: 500, verified_count: 500, use_count: 900 });
      const replacement = await controller.rotateJoinCode(auth, link.id);
      expect(replacement).toMatchObject({ label: 'Saturday launch', max_uses: 200, verified_count: 0, use_count: 0 });
    });
  });

  describe('telling the admins', () => {
    const linkMails = (title: string) => mails().filter((m) => m.subject === title);

    it('sends one message to each admin and owner at 80%, and one when the link is full', async () => {
      const link = await create({ label: '<b>Tent</b>' });
      await setLink(link.id, { verified_count: 158 });
      await joinFully(link.code);
      expect(await bells(NEARLY_FULL_TITLE)).toHaveLength(0);

      const atThreshold = newEmail();
      await joinFully(link.code, atThreshold); // the 160th
      await joinFully(link.code, atThreshold); // the same person again
      await joinFully(link.code); // the 161st
      const nearly = await bells(NEARLY_FULL_TITLE);
      expect(nearly.map((n) => String(n.user_id)).sort()).toEqual([f.adminId, f.ownerId].sort());
      expect(nearly[0]).toMatchObject({
        message:
          '160 of 200 volunteers have joined with the volunteer link "<b>Tent</b>" (North). It stops accepting new people at 200. You can allow 100 more on the same link.',
        link: `/volunteer-access?campaign=${f.campaignId}`,
      });
      expect(await bells(FULL_TITLE)).toHaveLength(0);

      await setLink(link.id, { verified_count: 199 });
      await joinFully(link.code);
      await expect(start(link.code, newEmail())).rejects.toThrow(REFUSAL);
      expect(await bells(NEARLY_FULL_TITLE)).toHaveLength(2);
      const full = await bells(FULL_TITLE);
      expect(full).toHaveLength(2);
      // Full is also shown as a toast; nearly full is not.
      expect(isUrgentNotification(full[0]?.type ?? '')).toBe(true);
      expect(isUrgentNotification(nearly[0]?.type ?? '')).toBe(false);
      expect(full[0]?.message).toBe(
        `The volunteer link "<b>Tent</b>" (North) is full: 200 of 200 volunteers have joined. New people can't join with it. You can allow 100 more on the same link.`,
      );

      for (const title of [NEARLY_FULL_TITLE, FULL_TITLE]) {
        const sent = linkMails(title);
        expect(sent.map((m) => m.to).sort()).toEqual(
          [`ll-${f.adminId}@example.com`, `ll-${f.ownerId}@example.com`].sort(),
        );
        const body = String(sent[0]?.html);
        expect(body).toContain('&lt;b&gt;Tent&lt;/b&gt;');
        expect(body).not.toContain('<b>');
        expect(body).toContain(`href="${env.appUrl}/volunteer-access?campaign=${f.campaignId}"`);
      }
    });

    it('sends both again for a raised limit, and at 500 says to create another link', async () => {
      const link = await create();
      await setLink(link.id, { max_uses: 500, verified_count: 399 });
      await joinFully(link.code);
      expect(await bells(NEARLY_FULL_TITLE)).toHaveLength(2);
      await setLink(link.id, { verified_count: 499 });
      await joinFully(link.code);
      expect((await bells(FULL_TITLE))[0]?.message).toContain(
        '500 is the maximum for one link. Create another link for more people.',
      );
    });

    it('links to the turf for a turf link', async () => {
      const link = await create({ turf_id: f.turfId });
      await setLink(link.id, { verified_count: 199 });
      await joinFully(link.code);
      expect((await bells(FULL_TITLE))[0]?.link).toBe(`/canvassing/${f.turfId}?join=1`);
    });

    it('sends nothing when the confirm is refused', async () => {
      const link = await create();
      const email = newEmail();
      const { claim } = await start(link.code, email);
      await setLink(link.id, { verified_count: 200 });
      await expect(confirm(claim, email)).rejects.toThrow(FULL);
      expect(await bells(FULL_TITLE)).toHaveLength(0);
      expect(linkMails(FULL_TITLE)).toHaveLength(0);
    });
  });

  it('shows on the organizer page that the link is full', async () => {
    await db
      .insertInto('profiles')
      .values({
        tenant_id: f.tenantId,
        auth_id: f.adminId,
        mobile: '(613) 555-0177',
        createdby_id: f.adminId,
        updatedby_id: f.adminId,
      })
      .execute();
    const link = await create();
    await controller.sendJoinCodeToPhone(auth, link.id);
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', f.tenantId).execute();
    const token = /\/o\/([A-Za-z0-9_-]+)/.exec(JSON.stringify(jobs))?.[1] ?? '';
    expect(await controller.getOrganizerPage(token)).toMatchObject({ state: 'live', full: false });
    await setLink(link.id, { verified_count: 200 });
    expect(await controller.getOrganizerPage(token)).toMatchObject({ state: 'live', full: true });
  });
});
