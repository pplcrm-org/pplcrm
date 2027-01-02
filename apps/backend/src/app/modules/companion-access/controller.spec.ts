import { hashToken } from '../../lib/token-hash';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';

import { env } from '../../../env';
import { ForbiddenError, TooManyRequestsError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { CanvassingController } from '../canvassing/controller';
import { generateTurfToken } from '../canvassing/repositories/turf-assignments.repo';
import { CompanionAccessController } from './controller';

type Db = typeof BaseRepository.dbInstance;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * First names a person might type on the QR join form, and what the `html` tagged template
 * (lib/html-escape) turns each into. The first two carry markup; the last two are ordinary names.
 * An apostrophe becomes `&#39;`, the HTML character reference for an apostrophe, so the name still
 * reads "O'Brien" when the email is displayed.
 *
 * Each has its own address so the join form's per-address limit never counts them together.
 */
const TYPED_NAMES = [
  { typed: '<img src=x onerror=alert(1)>', escaped: '&lt;img src=x onerror=alert(1)&gt;', ip: '198.51.100.1' },
  { typed: 'Ann & "Bob" <b>', escaped: 'Ann &amp; &quot;Bob&quot; &lt;b&gt;', ip: '198.51.100.2' },
  { typed: "O'Brien", escaped: 'O&#39;Brien', ip: '198.51.100.3' },
  { typed: 'Jean-Luc', escaped: 'Jean-Luc', ip: '198.51.100.4' },
] as const;

/** The opening tags in TYPED_NAMES. None of them may appear in an email's HTML. */
const TYPED_TAGS = ['<img', '<b>'] as const;

interface Seed {
  tenantId: string;
  adminId: string;
  organizerId: string;
  campaignId: string;
  turfId: string;
  personId: string;
  token: string;
}

/** Seed a tenant with an admin, an organizer, a person, and an assigned turf link. */
async function seed(db: Db, opts?: { email?: string | null; mobile?: string | null }): Promise<Seed> {
  const tenantId = rand();
  const adminId = rand();
  const organizerId = rand();
  const campaignId = rand();
  const turfId = rand();
  const personId = rand();
  const token = generateTurfToken();

  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Companion Test', subscription_plan: 'grassroots', campaign_addon_status: 'active' })
    .execute();
  for (const [id, role, first] of [
    [adminId, 'admin', 'Avery'],
    [organizerId, 'user', 'Sam'],
  ] as const) {
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `t-${id}@example.com`,
        password: 'x',
        first_name: first,
        last_name: 'Staff',
        role,
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
  }
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: adminId,
      name: 'C',
      createdby_id: adminId,
      updatedby_id: adminId,
    })
    .execute();
  const householdId = rand();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .execute();
  await db
    .insertInto('persons')
    .values({
      id: personId,
      tenant_id: tenantId,
      household_id: householdId,
      first_name: 'Jordan',
      last_name: 'Rivera',
      email: opts?.email === undefined ? 'jordan@example.com' : opts.email,
      mobile: opts?.mobile === undefined ? '(613) 555-0142' : opts.mobile,
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .execute();
  await db
    .insertInto('turfs')
    .values({
      id: turfId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: 'Maple Heights',
      status: 'active',
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .execute();
  await db
    .insertInto('turf_assignments')
    .values({
      tenant_id: tenantId,
      turf_id: turfId,
      // Tokens are stored hashed now (M5) — the raw value is only ever in the volunteer's link.
      token_hash: hashToken(token),
      status: 'active',
      volunteer_person_id: personId,
      createdby_id: organizerId,
      updatedby_id: organizerId,
    })
    .execute();

  return { tenantId, adminId, organizerId, campaignId, turfId, personId, token };
}

async function cleanup(db: Db, tenantId: string): Promise<void> {
  await db.deleteFrom('companion_sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_approval_tokens').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_organizer_tokens').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_segment_claims').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_join_codes').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('companion_volunteers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_assignments').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

/** Pull the 6-digit code back out of the enqueued outbox job. */
async function lastCodeFromOutbox(db: Db, tenantId: string): Promise<string> {
  const rows = await db
    .selectFrom('background_jobs')
    .select(['payload'])
    .where('tenant_id', '=', tenantId)
    .orderBy('id', 'desc')
    .execute();
  for (const row of rows) {
    const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    const haystack = `${payload?.text ?? ''} ${payload?.body ?? ''}`;
    const match = haystack.match(/\b(\d{6})\b/);
    if (match?.[1]) return match[1];
  }
  throw new Error('no verification code found in outbox');
}

async function outboxTypes(db: Db, tenantId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('background_jobs')
    .select(['payload'])
    .where('tenant_id', '=', tenantId)
    .orderBy('id', 'asc')
    .execute();
  return rows.map((r) => {
    const payload = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
    return String(payload?.type ?? '');
  });
}

describe('CompanionAccessController', () => {
  const controller = new CompanionAccessController();
  const db = BaseRepository.dbInstance;
  let s: Seed;
  let adminAuth: IAuthKeyPayload;

  beforeEach(async () => {
    s = await seed(db);
    adminAuth = { tenant_id: s.tenantId, user_id: s.adminId, name: 'Avery Staff', session_id: 'sess', role: 'admin' };
  });

  afterEach(async () => {
    // Durable rate-limit buckets are keyed by token / tenant id / admin user id, not by a
    // tenant_id column.
    await db.deleteFrom('rate_limits').where('key', 'like', `%${s.token}%`).execute();
    await db.deleteFrom('rate_limits').where('key', 'like', `%${s.tenantId}%`).execute();
    await db.deleteFrom('rate_limits').where('key', 'like', `companion-organizer-send:%${s.adminId}%`).execute();
    await cleanup(db, s.tenantId);
  });

  it('reports dead for an unknown token and unassigned when no volunteer is attached', async () => {
    expect((await controller.getAccess('turf', 'not-a-real-token', null)).state).toBe('dead');

    await db
      .updateTable('turf_assignments')
      .set({ volunteer_person_id: null })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    const access = await controller.getAccess('turf', s.token, null);
    expect(access.state).toBe('unassigned');
    expect(access.organizerName).toBe('Sam');
  });

  it('asks a fresh device to verify, exposing only masked contacts', async () => {
    const access = await controller.getAccess('turf', s.token, null);
    expect(access.state).toBe('need_verification');
    expect(access.volunteerName).toBe('Jordan');
    expect(access.contacts).toEqual([
      { channel: 'email', masked: 'j•••@example.com' },
      { channel: 'sms', masked: '(•••) •••-0142' },
    ]);
    // Payload minimization: never the raw email/phone anywhere in the response.
    const json = JSON.stringify(access);
    expect(json).not.toContain('jordan@example.com');
    expect(json).not.toContain('0142142');
  });

  it('runs the full journey: code → pending approval → admin approves → ready; new device for an approved volunteer is ready immediately', async () => {
    // Send an email code.
    const start = await controller.verifyStart('turf', s.token, 'email');
    expect(start.masked).toBe('j•••@example.com');
    const code = await lastCodeFromOutbox(db, s.tenantId);

    // Confirm it — session minted, but pending admin approval.
    const confirm = await controller.verifyConfirm('turf', s.token, code, 'vitest');
    expect(confirm.status).toBe('pending_approval');
    expect(confirm.sessionToken).toBeTruthy();

    // Admins were notified by email through the outbox.
    const types = await outboxTypes(db, s.tenantId);
    expect(types.filter((t) => t === 'send-transactional-email').length).toBeGreaterThanOrEqual(2); // code + admin notice

    // ...and by an in-app bell notification linking to the approval page.
    const bell = await db
      .selectFrom('notifications')
      .selectAll()
      .where('tenant_id', '=', s.tenantId)
      .where('user_id', '=', s.adminId)
      .execute();
    expect(bell).toHaveLength(1);
    expect(bell[0]?.title).toMatch(/waiting for approval/i);
    expect(bell[0]?.link).toBe('/volunteer-access');

    // The session exists but the guard blocks unapproved volunteers.
    const link = { tenant_id: s.tenantId, volunteer_person_id: s.personId };
    await expect(controller.requireSession(confirm.sessionToken, link)).rejects.toThrow(/approval/i);
    expect((await controller.getAccess('turf', s.token, confirm.sessionToken)).state).toBe('pending_approval');

    // Admin approves — same session becomes usable without a second code.
    const volunteers = await controller.getAllVolunteers(s.tenantId);
    expect(volunteers).toHaveLength(1);
    expect(volunteers[0]?.status).toBe('verified');
    await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));

    await expect(controller.requireSession(confirm.sessionToken, link)).resolves.toBeUndefined();
    expect((await controller.getAccess('turf', s.token, confirm.sessionToken)).state).toBe('ready');

    // A new device for the now-approved volunteer: one code, ready immediately.
    const start2 = await controller.verifyStart('turf', s.token, 'sms');
    expect(start2.masked).toBe('(•••) •••-0142');
    const smsCode = await lastCodeFromOutbox(db, s.tenantId);
    const confirm2 = await controller.verifyConfirm('turf', s.token, smsCode, 'vitest-2');
    expect(confirm2.status).toBe('ready');
    expect((await outboxTypes(db, s.tenantId)).includes('send-sms')).toBe(true);
  });

  it('locks a code after five wrong attempts and requires a resend', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    const wrong = code === '000000' ? '000001' : '000000';

    for (let i = 0; i < 5; i++) {
      await expect(controller.verifyConfirm('turf', s.token, wrong, null)).rejects.toThrow(/didn’t match/i);
    }
    // Sixth attempt — even the right code is dead now.
    await expect(controller.verifyConfirm('turf', s.token, code, null)).rejects.toThrow(/too many attempts/i);
    await expect(controller.verifyConfirm('turf', s.token, code, null)).rejects.toThrow(/request a new code/i);
  });

  // Q6: the count was read and then raised in two statements, so wrong codes sent at the same moment
  // were all compared before any of them was counted.
  it('counts wrong codes that arrive at the same moment, so no more than five are tried', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    const wrong = code === '000000' ? '000001' : '000000';
    const AT_ONCE = 12;

    const answers = await Promise.allSettled(
      Array.from({ length: AT_ONCE }, () => controller.verifyConfirm('turf', s.token, wrong, null)),
    );

    const reasons = answers.map((a) => (a.status === 'rejected' && a.reason instanceof Error ? a.reason.message : ''));
    expect(reasons.filter((r) => /didn’t match/.test(r))).toHaveLength(5);
    // The others are told to ask for a new code: the limit was reached, or the code was already cancelled.
    expect(reasons.filter((r) => /request a new code/i.test(r))).toHaveLength(AT_ONCE - 5);
    await expect(controller.verifyConfirm('turf', s.token, code, null)).rejects.toThrow(/request a new code/i);
    const sessions = await db
      .selectFrom('companion_sessions')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect(sessions).toEqual([]);
  });

  it('rate-limits code sends per token with a durable counter', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    await controller.verifyStart('turf', s.token, 'email');
    await controller.verifyStart('turf', s.token, 'email');
    await expect(controller.verifyStart('turf', s.token, 'email')).rejects.toThrow(/too many requests/i);

    // The counter must live in Postgres, not a per-process Map: each send costs a real
    // SMS/email, so the ceiling has to survive a deploy and be shared across replicas.
    const buckets = await db
      .selectFrom('rate_limits')
      .select(['count'])
      .where('key', '=', `companion-verify-start:${hashToken(s.token)}`)
      .execute();
    expect(buckets.length).toBeGreaterThan(0);
  });

  it('refuses to send verification codes while the organization is suspended', async () => {
    await db.updateTable('tenants').set({ suspended_at: new Date() }).where('id', '=', s.tenantId).execute();
    await expect(controller.verifyStart('turf', s.token, 'email')).rejects.toThrow(/temporarily unavailable/i);
    // No code email was queued to the outbox.
    expect((await outboxTypes(db, s.tenantId)).includes('send-transactional-email')).toBe(false);
  });

  it('still sends verification codes when sending is only tripwire-paused, not suspended', async () => {
    // A hard-bounce pause halts newsletters, but must NOT knock out field-ops verification codes —
    // only a full suspension (abuse review) gates the companion path.
    await db.updateTable('tenants').set({ sending_paused_at: new Date() }).where('id', '=', s.tenantId).execute();
    const start = await controller.verifyStart('turf', s.token, 'email');
    expect(start.masked).toBe('j•••@example.com');
    expect((await outboxTypes(db, s.tenantId)).includes('send-transactional-email')).toBe(true);
  });

  it('rejects a channel that is not on file', async () => {
    await db.updateTable('persons').set({ mobile: null }).where('tenant_id', '=', s.tenantId).execute();
    await expect(controller.verifyStart('turf', s.token, 'sms')).rejects.toThrow(/not on file/i);
    const access = await controller.getAccess('turf', s.token, null);
    expect(access.contacts).toEqual([{ channel: 'email', masked: 'j•••@example.com' }]);
  });

  it('revoking a volunteer kills every session and dead-ends the link', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('turf', s.token, code, null);
    const volunteers = await controller.getAllVolunteers(s.tenantId);
    const volunteerId = String(volunteers[0]?.id);
    await controller.approveVolunteer(adminAuth, volunteerId);

    const link = { tenant_id: s.tenantId, volunteer_person_id: s.personId };
    await expect(controller.requireSession(confirm.sessionToken, link)).resolves.toBeUndefined();

    await controller.revokeVolunteer(adminAuth, volunteerId);
    await expect(controller.requireSession(confirm.sessionToken, link)).rejects.toThrow();
    expect((await controller.getAccess('turf', s.token, confirm.sessionToken)).state).toBe('dead');
  });

  describe('the notice that a volunteer is waiting, once someone decides', () => {
    let secondAdminId: string;
    let volunteerId: string;

    /** Bell entries of this workspace, as "user id: title", in a stable order. */
    async function bellEntries(): Promise<string[]> {
      const rows = await db
        .selectFrom('notifications')
        .select(['user_id', 'title'])
        .where('tenant_id', '=', s.tenantId)
        .execute();
      return rows.map((row) => `${row.user_id}: ${row.title}`).sort();
    }

    const waitingFor = (...userIds: string[]): string[] =>
      userIds.map((id) => `${id}: Volunteer waiting for approval`).sort();

    beforeEach(async () => {
      secondAdminId = rand();
      await db
        .insertInto('authusers')
        .values({
          id: secondAdminId,
          tenant_id: s.tenantId,
          email: `t-${secondAdminId}@example.com`,
          password: 'x',
          first_name: 'Robin',
          last_name: 'Staff',
          role: 'owner',
          verified: true,
          createdby_id: secondAdminId,
          updatedby_id: secondAdminId,
        })
        .execute();
      await controller.verifyStart('turf', s.token, 'email');
      await controller.verifyConfirm('turf', s.token, await lastCodeFromOutbox(db, s.tenantId), null);
      volunteerId = String((await controller.getAllVolunteers(s.tenantId))[0]?.id);
      expect(await bellEntries()).toEqual(waitingFor(s.adminId, secondAdminId));
    });

    it('leaves the bell of every admin when one approves', async () => {
      await controller.approveVolunteer(adminAuth, volunteerId);
      expect(await bellEntries()).toEqual([]);
    });

    it('leaves the bell of every admin when one declines', async () => {
      await controller.revokeVolunteer(adminAuth, volunteerId);
      expect(await bellEntries()).toEqual([]);
    });

    it('leaves the bell when the person is deleted', async () => {
      await db.deleteFrom('persons').where('tenant_id', '=', s.tenantId).where('id', '=', s.personId).execute();
      expect(await bellEntries()).toEqual([]);
    });

    it('keeps the notice about another volunteer, and every other kind', async () => {
      const person = await db
        .insertInto('persons')
        .values((eb) => ({
          tenant_id: s.tenantId,
          household_id: eb
            .selectFrom('persons')
            .select('household_id')
            .where('tenant_id', '=', s.tenantId)
            .where('id', '=', s.personId),
          // The same first name, so the two notices read the same.
          first_name: 'Jordan',
          createdby_id: s.adminId,
          updatedby_id: s.adminId,
        }))
        .returning('id')
        .executeTakeFirstOrThrow();
      const other = await db
        .insertInto('companion_volunteers')
        .values({ tenant_id: s.tenantId, person_id: person.id, status: 'verified' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const entry = { tenant_id: s.tenantId, user_id: s.adminId, message: 'm', type: 'info', read: false };
      await db
        .insertInto('notifications')
        .values([
          { ...entry, title: 'Volunteer waiting for approval', companion_volunteer_id: other.id },
          { ...entry, title: 'Tasks Due' },
        ])
        .execute();

      await controller.approveVolunteer(adminAuth, volunteerId);
      expect(await bellEntries()).toEqual([`${s.adminId}: Tasks Due`, ...waitingFor(s.adminId)]);
    });
  });

  it('a volunteer removed while a code is on its way cannot use it, and gets no other', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    const [volunteer] = await controller.getAllVolunteers(s.tenantId);
    await controller.revokeVolunteer(adminAuth, String(volunteer?.id));

    await expect(controller.verifyConfirm('turf', s.token, code, null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const sent = (await outboxTypes(db, s.tenantId)).length;
    await expect(controller.verifyStart('turf', s.token, 'email')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await outboxTypes(db, s.tenantId)).toHaveLength(sent);
    const [after] = await controller.getAllVolunteers(s.tenantId);
    expect(after?.status).toBe('revoked');
  });

  it('ending a shift revokes that device session and only that one', async () => {
    const link = { tenant_id: s.tenantId, volunteer_person_id: s.personId };

    // Two devices for the same volunteer — the phone being handed back, and one they keep.
    await controller.verifyStart('turf', s.token, 'email');
    const phone = await controller.verifyConfirm('turf', s.token, await lastCodeFromOutbox(db, s.tenantId), null);
    await controller.verifyStart('turf', s.token, 'email');
    const tablet = await controller.verifyConfirm('turf', s.token, await lastCodeFromOutbox(db, s.tenantId), null);
    const volunteers = await controller.getAllVolunteers(s.tenantId);
    await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));
    await expect(controller.requireSession(phone.sessionToken, link)).resolves.toBeUndefined();

    await controller.endSession(phone.sessionToken);

    // The token is dead server-side, not merely deleted from one browser — otherwise it
    // stayed valid for its full 30 days and the next person to open the app was inside
    // the turf with no re-verification.
    await expect(controller.requireSession(phone.sessionToken, link)).rejects.toThrow(/verification/i);
    await expect(controller.resolveSession(phone.sessionToken)).rejects.toThrow(/verification/i);
    // Ending a shift on one device must not sign the volunteer out everywhere.
    await expect(controller.requireSession(tablet.sessionToken, link)).resolves.toBeUndefined();

    // Idempotent, and silent about tokens that were never real — this must not become a
    // way to test whether a session token is live.
    await expect(controller.endSession(phone.sessionToken)).resolves.toBeUndefined();
    await expect(controller.endSession('not-a-real-session')).resolves.toBeUndefined();
    await expect(controller.endSession(null)).resolves.toBeUndefined();
  });

  it.each([
    ['was ended', (token: string) => controller.endSession(token)],
    [
      'ran out',
      () =>
        db
          .updateTable('companion_sessions')
          .set({ expires_at: new Date(Date.now() - 1000) })
          .where('tenant_id', '=', s.tenantId)
          .execute(),
    ],
    [
      'belongs to another volunteer',
      async () => {
        const other = await seedOtherVolunteer();
        await db
          .updateTable('companion_sessions')
          .set({ volunteer_id: other })
          .where('tenant_id', '=', s.tenantId)
          .execute();
      },
    ],
  ])('asks for a new code on a device whose session %s', async (_what, end) => {
    await controller.verifyStart('turf', s.token, 'email');
    const device = await controller.verifyConfirm('turf', s.token, await lastCodeFromOutbox(db, s.tenantId), null);
    const [volunteer] = await controller.getAllVolunteers(s.tenantId);
    await controller.approveVolunteer(adminAuth, String(volunteer?.id));
    const link = { tenant_id: s.tenantId, volunteer_person_id: s.personId };
    await expect(controller.requireSession(device.sessionToken, link)).resolves.toBeUndefined();
    expect((await controller.getAccess('turf', s.token, device.sessionToken)).state).toBe('ready');

    await end(device.sessionToken);
    await expect(controller.requireSession(device.sessionToken, link)).rejects.toThrow(/verification/i);
    // "Ready" here would leave the volunteer on a page whose every request is refused.
    expect((await controller.getAccess('turf', s.token, device.sessionToken)).state).toBe('need_verification');
  });

  async function seedOtherVolunteer(): Promise<string> {
    const person = await db.selectFrom('persons').selectAll().where('id', '=', s.personId).executeTakeFirstOrThrow();
    const { household_id, campaign_id, createdby_id, updatedby_id } = person;
    const other = await db
      .insertInto('persons')
      .values({ tenant_id: s.tenantId, household_id, campaign_id, createdby_id, updatedby_id, first_name: 'Other' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: s.tenantId, person_id: other.id, status: 'approved' })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(volunteer.id);
  }

  it('rejects sessions across tenants and expired assignments', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('turf', s.token, code, null);

    // Wrong tenant/link pairing → unauthorized.
    await expect(
      controller.requireSession(confirm.sessionToken, { tenant_id: rand(), volunteer_person_id: s.personId }),
    ).rejects.toThrow(/verification/i);

    // Expired capability link → dead, regardless of session.
    await db
      .updateTable('turf_assignments')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect((await controller.getAccess('turf', s.token, confirm.sessionToken)).state).toBe('dead');
  });

  // ------------------------------------------------------------- QR join ---

  /** A live join code for the seeded tenant, optionally scoped to the seeded turf. */
  async function makeJoinCode(opts?: { turf_id?: string | null }): Promise<string> {
    const created = await controller.createJoinCode(adminAuth, {
      turf_id: opts?.turf_id ?? null,
      label: 'Saturday launch',
    });
    return created.code;
  }

  /** joinStart needs somewhere to put a person with no address. */
  async function givePlaceholderHousehold(): Promise<void> {
    const householdId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    await db
      .updateTable('tenants')
      .set({ placeholder_household_id: householdId })
      .where('id', '=', s.tenantId)
      .execute();
  }

  it('asks a scanned join code who is holding the phone', async () => {
    const code = await makeJoinCode({ turf_id: s.turfId });
    const access = await controller.getAccess('join', code, null);
    expect(access.state).toBe('need_identity');
    expect(access.organizerName).toBe('Avery');
    // Answers "what am I signing up for?" before anything is typed.
    expect(access.joiningLabel).toBe('Maple Heights');
  });

  it('creates a person for a stranger and matches one who already exists', async () => {
    await givePlaceholderHousehold();
    const code = await makeJoinCode();

    const stranger = await controller.joinStart(
      { code, first_name: 'Priya', last_name: 'Anand', email: 'priya@example.com' },
      '203.0.113.1',
    );
    expect(stranger.channel).toBe('email');
    expect(stranger.claim).toBeTruthy();
    const created = await db
      .selectFrom('persons')
      .select(['id', 'volunteer_status'])
      .where('tenant_id', '=', s.tenantId)
      .where('email', '=', 'priya@example.com')
      .executeTakeFirst();
    // Prospective, not active: scanning a poster is an intention, not a commitment.
    expect(created?.volunteer_status).toBe('prospective');

    // Someone already in the rolodex must not become a second copy of themselves.
    const before = await db
      .selectFrom('persons')
      .select((eb) => eb.fn.countAll<string>().as('c'))
      .where('tenant_id', '=', s.tenantId)
      .executeTakeFirst();
    await controller.joinStart({ code, first_name: 'Jordan', email: 'jordan@example.com' }, '203.0.113.2');
    const after = await db
      .selectFrom('persons')
      .select((eb) => eb.fn.countAll<string>().as('c'))
      .where('tenant_id', '=', s.tenantId)
      .executeTakeFirst();
    expect(Number(after?.c)).toBe(Number(before?.c));
  });

  /**
   * The person joining is anonymous and typed ONE contact. Sending the code to the other contact on
   * file told them the person exists, showed that contact masked, and texted somebody who had asked
   * for nothing.
   */
  describe('resending a code on the join path', () => {
    const failureOf = (p: Promise<unknown>): Promise<unknown> =>
      p.then(
        () => null,
        (e: unknown) => e,
      );

    /** Give the seeded person contacts of this test's own, so per-contact limits are not shared. */
    async function setContacts(contacts: { email: string; mobile: string }): Promise<void> {
      await db
        .updateTable('persons')
        .set(contacts)
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', s.personId)
        .execute();
    }
    const newMobile = (): string => `+1613${rand().slice(0, 7)}`;
    const newEmail = (): string => `resend-${rand()}@example.com`;

    it.each(['email', 'mobile'] as const)(
      'typed %s: refuses the other channel the same way for a person with both contacts and a stranger',
      async (typed) => {
        await givePlaceholderHousehold();
        const code = await makeJoinCode();
        const known = { email: newEmail(), mobile: newMobile() };
        await setContacts(known);
        const stranger = { email: newEmail(), mobile: newMobile() };
        const otherChannel = typed === 'email' ? 'sms' : 'email';

        const refusals: unknown[] = [];
        for (const contacts of [known, stranger]) {
          const started = await controller.joinStart(
            { code, first_name: 'Jordan', [typed]: contacts[typed] },
            `192.0.2.${rand()}`,
          );
          const sentBefore = (await outboxTypes(db, s.tenantId)).length;
          refusals.push(await failureOf(controller.verifyStart('join', started.claim, otherChannel)));
          expect((await outboxTypes(db, s.tenantId)).length).toBe(sentBefore);
          // Refusing costs the joiner nothing: the first code still works.
          const confirm = await controller.verifyConfirm(
            'join',
            started.claim,
            await lastCodeFromOutbox(db, s.tenantId),
            null,
          );
          expect(confirm.status).toBe('pending_approval');
        }
        for (const refusal of refusals) expect(refusal).toBeInstanceOf(ForbiddenError);
        const [forKnown, forStranger] = refusals.map((r) => (r instanceof Error ? r.message : ''));
        expect(forKnown).toBe(forStranger);
      },
    );

    it('resends to the typed contact, and never shows how the CRM spells it', async () => {
      const code = await makeJoinCode();
      const typed = newEmail();
      await setContacts({ email: typed.toUpperCase(), mobile: newMobile() });
      const started = await controller.joinStart({ code, first_name: 'Jordan', email: typed }, `192.0.2.${rand()}`);

      for (let i = 0; i < 2; i++) {
        expect(await controller.verifyStart('join', started.claim, 'email')).toEqual({ masked: started.masked });
      }
      expect(await outboxTypes(db, s.tenantId)).toEqual(Array(3).fill('send-transactional-email'));
      const confirm = await controller.verifyConfirm(
        'join',
        started.claim,
        await lastCodeFromOutbox(db, s.tenantId),
        null,
      );
      expect(confirm.status).toBe('pending_approval');
    });

    it('resends a text however the CRM spells the number', async () => {
      const code = await makeJoinCode();
      const local = `613${rand().slice(0, 7)}`;
      await setContacts({ email: newEmail(), mobile: local });
      const started = await controller.joinStart({ code, first_name: 'Jordan', mobile: local }, `192.0.2.${rand()}`);
      expect(await controller.verifyStart('join', started.claim, 'sms')).toEqual({ masked: started.masked });
    });

    it('refuses when the contact on file is no longer the one that was typed', async () => {
      const code = await makeJoinCode();
      const typed = newEmail();
      await setContacts({ email: typed, mobile: newMobile() });
      const started = await controller.joinStart({ code, first_name: 'Jordan', email: typed }, `192.0.2.${rand()}`);
      await setContacts({ email: newEmail(), mobile: newMobile() });

      expect(await failureOf(controller.verifyStart('join', started.claim, 'email'))).toBeInstanceOf(ForbiddenError);
      expect(await outboxTypes(db, s.tenantId)).toHaveLength(1);
    });

    it('leaves staff-sent links able to use every contact on file', async () => {
      await setContacts({ email: newEmail(), mobile: newMobile() });
      await controller.verifyStart('turf', s.token, 'email');
      await controller.verifyStart('turf', s.token, 'sms');
      expect(await outboxTypes(db, s.tenantId)).toEqual(['send-transactional-email', 'send-sms']);
    });
  });

  it('lets thirty people on one address join within the window, and refuses the next (PUB-8)', async () => {
    await givePlaceholderHousehold();
    const code = await makeJoinCode();
    const sharedAddress = `198.51.100.${rand()}`;
    const join = () =>
      controller.joinStart({ code, first_name: 'Vol', email: `wifi-${rand()}@example.com` }, sharedAddress);
    for (let i = 0; i < 30; i++) await join();
    await expect(join()).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('answers every unusable code with the same refusal', async () => {
    await givePlaceholderHousehold();
    const messages: string[] = [];

    const collect = async (code: string): Promise<void> => {
      await expect(
        controller
          .joinStart({ code, first_name: 'Test', email: `t-${rand()}@example.com` }, `203.0.113.${rand().slice(0, 2)}`)
          .catch((err: unknown) => {
            messages.push(err instanceof Error ? err.message : String(err));
            throw err;
          }),
      ).rejects.toThrow();
    };

    await collect('NOTACODE');
    const revoked = await controller.createJoinCode(adminAuth, {});
    await controller.revokeJoinCode(adminAuth, revoked.id);
    await collect(revoked.code);
    const full = await makeJoinCode();
    await db
      .updateTable('campaign_join_codes')
      .set({ verified_count: 200 })
      .where('tenant_id', '=', s.tenantId)
      .where('code', '=', full)
      .execute();
    await collect(full);
    const outOfRequests = await makeJoinCode();
    await db
      .updateTable('campaign_join_codes')
      .set({ use_count: 600 })
      .where('tenant_id', '=', s.tenantId)
      .where('code', '=', outOfRequests)
      .execute();
    await collect(outOfRequests);
    expect(messages).toHaveLength(4);

    // One message for four very different causes — otherwise this is an oracle.
    expect(new Set(messages).size).toBe(1);
  });

  it.each([
    ['turned off', (id: string) => controller.updateJoinCode(adminAuth, id, { status: 'revoked' })],
    ['replaced', (id: string) => controller.rotateJoinCode(adminAuth, id)],
  ])('nobody can join with a code that was %s', async (_what, retire) => {
    await givePlaceholderHousehold();
    const join = (code: string) =>
      controller.joinStart({ code, first_name: 'Test', email: `t-${rand()}@example.com` }, `2001:db8::${rand()}`);
    const created = await controller.createJoinCode(adminAuth, {});
    expect(await join(created.code)).toMatchObject({ claim: expect.any(String) });

    const now = await retire(created.id);
    await expect(join(created.code)).rejects.toThrow();
    // A replacement works; a code that is off has none.
    if (now.code !== created.code) expect(await join(now.code)).toMatchObject({ claim: expect.any(String) });
    else expect(now.status).toBe('revoked');
  });

  it.each([
    [
      'a volunteer who was removed',
      async () => {
        const [volunteer] = await controller.getAllVolunteers(s.tenantId);
        await controller.revokeVolunteer(adminAuth, String(volunteer?.id));
      },
    ],
    [
      'anybody while the organization is suspended',
      () => db.updateTable('tenants').set({ suspended_at: new Date() }).where('id', '=', s.tenantId).execute(),
    ],
  ])('a join code does not admit %s, and sends them nothing', async (_what, stop) => {
    await givePlaceholderHousehold();
    const code = await makeJoinCode();
    const join = () =>
      controller.joinStart({ code, first_name: 'Test', email: 'returning@example.com' }, `2001:db8::${rand()}`);
    await join();
    const sent = (await outboxTypes(db, s.tenantId)).length;

    await stop();
    await expect(join()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await outboxTypes(db, s.tenantId)).toHaveLength(sent);
  });

  /**
   * PUB-3 (REVIEW10.md): the first name typed on the QR join form, by a person with no account,
   * was placed exactly as typed into the HTML of the "waiting for approval" email that every
   * admin and owner receives. The form accepts any 100 characters, so a stranger could put a link
   * or an image of their choosing into an email that pplCRM signs.
   *
   * The HTML body now escapes the name. The subject and the text body are plain text and keep it
   * as typed.
   */
  describe.each(TYPED_NAMES)('when a QR joiner types the first name $typed', ({ typed, escaped, ip }) => {
    it('escapes it in the HTML of the email to the admin, and nowhere else', async () => {
      await givePlaceholderHousehold();
      const code = await makeJoinCode();
      const started = await controller.joinStart(
        { code, first_name: typed, email: `joiner-${rand()}@example.com` },
        ip,
      );
      const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
      await controller.verifyConfirm('join', started.claim, verifyCode, null);

      const rows = await db
        .selectFrom('background_jobs')
        .select(['payload'])
        .where('tenant_id', '=', s.tenantId)
        .orderBy('id', 'asc')
        .execute();
      const toAdmin = rows
        .map((row) => (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload))
        .filter((p) => p?.type === 'send-transactional-email' && p?.to === `t-${s.adminId}@example.com`);
      expect(toAdmin).toHaveLength(1);
      const mail = {
        subject: String(toAdmin[0].subject),
        text: String(toAdmin[0].text),
        html: String(toAdmin[0].html),
      };

      const sentence = 'opened their volunteer link and confirmed their contact details.';
      const approveUrl = `${env.appUrl}/volunteer-access`;
      expect(mail.html).toContain(`>${escaped} ${sentence}`);
      expect(mail.html).toContain(`href="${approveUrl}"`);
      for (const tag of TYPED_TAGS) expect(mail.html).not.toContain(tag);

      expect(mail.text).toContain(`${typed} ${sentence}`);
      expect(mail.text).toContain(approveUrl);
      expect(mail.subject).toBe(`${typed} is waiting for your approval`);
    });
  });

  it.each(['+44 7700 900123', '876 555 0142'])(
    'sends no text to %s, which is not in Canada or the US',
    async (mobile) => {
      const code = await makeJoinCode({ turf_id: s.turfId });
      await expect(controller.joinStart({ code, first_name: 'Priya', mobile }, '203.0.113.21')).rejects.toThrow(
        'a mobile number in Canada or the US',
      );
    },
  );

  it('verifies a QR joiner through the claim and places them on the turf once approved', async () => {
    await givePlaceholderHousehold();
    const code = await makeJoinCode({ turf_id: s.turfId });
    const started = await controller.joinStart({ code, first_name: 'Priya', mobile: '(613) 555-0199' }, '203.0.113.20');

    const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('join', started.claim, verifyCode, null);
    expect(confirm.status).toBe('pending_approval');

    // The claim is one-shot: a screenshotted QR cannot be replayed into a second signup.
    await expect(controller.verifyConfirm('join', started.claim, verifyCode, null)).rejects.toThrow();

    const volunteer = await db
      .selectFrom('companion_volunteers')
      .select(['id', 'person_id'])
      .where('tenant_id', '=', s.tenantId)
      .where('status', '=', 'verified')
      .executeTakeFirstOrThrow();

    // No assignment before approval — a stranger holds nothing until someone says so.
    const beforeApproval = await db
      .selectFrom('turf_assignments')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('volunteer_person_id', '=', String(volunteer.person_id))
      .execute();
    expect(beforeApproval).toHaveLength(0);

    await controller.approveVolunteer(adminAuth, String(volunteer.id));
    const afterApproval = await db
      .selectFrom('turf_assignments')
      .select('turf_id')
      .where('tenant_id', '=', s.tenantId)
      .where('volunteer_person_id', '=', String(volunteer.person_id))
      .where('status', '=', 'active')
      .execute();
    expect(afterApproval.map((r) => String(r.turf_id))).toEqual([s.turfId]);

    // And the session alone now opens the app, with no link in hand.
    expect((await controller.getAccess('session', null, confirm.sessionToken)).state).toBe('ready');
  });

  it('places an already-approved volunteer on a turf-scoped join code when they open it, idempotently', async () => {
    // A second turf the volunteer is NOT on — the join link's promise is this one.
    const turf2 = rand();
    await db
      .insertInto('turfs')
      .values({
        id: turf2,
        tenant_id: s.tenantId,
        campaign_id: s.campaignId,
        name: 'Birch Flats',
        status: 'active',
        createdby_id: s.organizerId,
        updatedby_id: s.organizerId,
      })
      .execute();
    const code = await makeJoinCode({ turf_id: turf2 });

    // Approve the seeded volunteer the normal way, so the device session is real.
    await controller.verifyStart('turf', s.token, 'email');
    const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('turf', s.token, verifyCode, null);
    const volunteers = await controller.getAllVolunteers(s.tenantId);
    await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));

    // Opening the link places them — approval already happened and never fires again.
    const attach = await controller.attachJoinCode(code, confirm.sessionToken);
    expect(attach.turf_id).toBe(turf2);
    const placed = await db
      .selectFrom('turf_assignments')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('turf_id', '=', turf2)
      .where('volunteer_person_id', '=', s.personId)
      .where('status', '=', 'active')
      .execute();
    expect(placed).toHaveLength(1);

    // A second open (re-scan, reload) is a no-op, not a second assignment.
    const again = await controller.attachJoinCode(code, confirm.sessionToken);
    expect(again.turf_id).toBe(turf2);
    const stillOne = await db
      .selectFrom('turf_assignments')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .where('turf_id', '=', turf2)
      .where('volunteer_person_id', '=', s.personId)
      .where('status', '=', 'active')
      .execute();
    expect(stillOne).toHaveLength(1);
  });

  // field-7: a scan used to report success and leave the expired assignment in place.
  it('gives a volunteer whose assignment expired a new one when they open the turf’s join code', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('turf', s.token, verifyCode, null);
    const volunteers = await controller.getAllVolunteers(s.tenantId);
    await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));
    const active = () =>
      db
        .selectFrom('turf_assignments')
        .select(['id', 'expires_at'])
        .where('tenant_id', '=', s.tenantId)
        .where('turf_id', '=', s.turfId)
        .where('volunteer_person_id', '=', s.personId)
        .where('status', '=', 'active')
        .execute();
    await db
      .updateTable('turf_assignments')
      .set({ expires_at: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    const [old] = await active();

    const code = await makeJoinCode({ turf_id: s.turfId });
    expect((await controller.attachJoinCode(code, confirm.sessionToken)).turf_id).toBe(s.turfId);

    const now = await active();
    expect(now).toHaveLength(1);
    expect(now[0]?.id).not.toBe(old?.id);
    expect(new Date(now[0]?.expires_at ?? 0).getTime()).toBeGreaterThan(Date.now());
  });

  // field2-3: a turf filled by its QR code used to stay a draft, which reads as "Needs canvassers".
  describe('the status of a turf filled by its join code', () => {
    const setStatus = (status: 'draft' | 'retired') =>
      db.updateTable('turfs').set({ status }).where('tenant_id', '=', s.tenantId).where('id', '=', s.turfId).execute();
    const storedStatus = async () => {
      const row = await db
        .selectFrom('turfs')
        .select('status')
        .where('tenant_id', '=', s.tenantId)
        .where('id', '=', s.turfId)
        .executeTakeFirstOrThrow();
      return row.status;
    };
    const shownStatus = async () =>
      (await new CanvassingController().getTurfs(adminAuth)).find((t) => t.id === s.turfId)?.status;

    /** Verify the seeded volunteer through their own link and approve them. */
    async function approvedSession(): Promise<string> {
      await controller.verifyStart('turf', s.token, 'email');
      const code = await lastCodeFromOutbox(db, s.tenantId);
      const confirm = await controller.verifyConfirm('turf', s.token, code, null);
      const volunteers = await controller.getAllVolunteers(s.tenantId);
      await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));
      return confirm.sessionToken;
    }

    const removeAssignments = () => db.deleteFrom('turf_assignments').where('tenant_id', '=', s.tenantId).execute();

    it('becomes active when a volunteer who scanned the code is approved', async () => {
      await removeAssignments();
      await setStatus('draft');
      await givePlaceholderHousehold();
      const code = await makeJoinCode({ turf_id: s.turfId });
      const started = await controller.joinStart(
        { code, first_name: 'Priya', email: `priya-${rand()}@example.com` },
        '203.0.113.21',
      );
      await controller.verifyConfirm('join', started.claim, await lastCodeFromOutbox(db, s.tenantId), null);
      expect(await storedStatus()).toBe('draft');

      const volunteers = await controller.getAllVolunteers(s.tenantId);
      await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));

      expect(await storedStatus()).toBe('active');
      expect(await shownStatus()).toBe('assigned');
    });

    it('becomes active when an approved volunteer opens the code, and is corrected if they were already on it', async () => {
      const session = await approvedSession();
      const code = await makeJoinCode({ turf_id: s.turfId });

      await removeAssignments();
      await setStatus('draft');
      expect((await controller.attachJoinCode(code, session)).turf_id).toBe(s.turfId);
      expect(await storedStatus()).toBe('active');
      expect(await shownStatus()).toBe('assigned');

      // Already placed, but the turf was left a draft: the next scan repairs it.
      await setStatus('draft');
      expect((await controller.attachJoinCode(code, session)).turf_id).toBe(s.turfId);
      expect(await storedStatus()).toBe('active');
    });

    it('leaves a retired turf retired', async () => {
      const session = await approvedSession();
      const code = await makeJoinCode({ turf_id: s.turfId });
      await setStatus('retired');
      expect((await controller.attachJoinCode(code, session)).turf_id).toBeNull();
      expect(await storedStatus()).toBe('retired');
    });
  });

  // Operator decision, 2026-12-22: no turf by join code once the campaign is over.
  it('places nobody from a join code after the campaign’s last day', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('turf', s.token, verifyCode, null);
    const volunteers = await controller.getAllVolunteers(s.tenantId);
    await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));
    const code = await makeJoinCode({ turf_id: s.turfId });
    await db
      .updateTable('campaigns')
      .set({ enddate: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    const working = () =>
      db
        .selectFrom('turf_assignments')
        .select('id')
        .where('tenant_id', '=', s.tenantId)
        .where('volunteer_person_id', '=', s.personId)
        .where('status', '=', 'active')
        .where('expires_at', '>', new Date())
        .execute();

    // A link the organizer made that still works goes on working.
    await db
      .updateTable('turf_assignments')
      .set({ expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect((await controller.attachJoinCode(code, confirm.sessionToken)).turf_id).toBe(s.turfId);

    await db
      .updateTable('turf_assignments')
      .set({ expires_at: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect((await controller.attachJoinCode(code, confirm.sessionToken)).turf_id).toBeNull();
    expect(await working()).toEqual([]);
  });

  it('refuses join-code attach without an approved session, and answers an unscoped code with no turf', async () => {
    const scoped = await makeJoinCode({ turf_id: s.turfId });

    // No session at all → the gate must re-verify.
    await expect(controller.attachJoinCode(scoped, null)).rejects.toThrow(/verify/i);

    // Verified but not yet approved → still waiting.
    await controller.verifyStart('turf', s.token, 'email');
    const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
    const confirm = await controller.verifyConfirm('turf', s.token, verifyCode, null);
    await expect(controller.attachJoinCode(scoped, confirm.sessionToken)).rejects.toThrow(/approv/i);

    const volunteers = await controller.getAllVolunteers(s.tenantId);
    await controller.approveVolunteer(adminAuth, String(volunteers[0]?.id));

    // An unscoped code names no turf: the app falls back to the picker.
    const unscoped = await makeJoinCode();
    expect((await controller.attachJoinCode(unscoped, confirm.sessionToken)).turf_id).toBeNull();

    // A revoked code answers with the uniform refusal, session or not.
    const revoked = await controller.createJoinCode(adminAuth, {});
    await controller.revokeJoinCode(adminAuth, revoked.id);
    await expect(controller.attachJoinCode(revoked.code, confirm.sessionToken)).rejects.toThrow();
  });

  // -------------------------------------------------------- approve by text --

  /**
   * Make the seeded turf link look like an admin invited it, and opt that admin into the
   * approval SMS. The inviter must be an admin for any of this to fire — a staff member
   * who cannot approve is not sent a link to approve with.
   */
  async function optInviterIntoSms(): Promise<void> {
    await db
      .updateTable('turf_assignments')
      .set({ createdby_id: s.adminId })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    await db
      .insertInto('profiles')
      .values({
        tenant_id: s.tenantId,
        auth_id: s.adminId,
        mobile: '(613) 555-0177',
        preferences: JSON.stringify({ notifications: { companion_approval_sms: true } }),
        createdby_id: s.adminId,
        updatedby_id: s.adminId,
      })
      .execute();
  }

  /** Verify the seeded volunteer and pull the raw approval token out of the SMS body. */
  async function approvalTokenFromSms(): Promise<string> {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    await controller.verifyConfirm('turf', s.token, code, null);

    const rows = await db
      .selectFrom('background_jobs')
      .select(['payload'])
      .where('tenant_id', '=', s.tenantId)
      .orderBy('id', 'desc')
      .execute();
    for (const row of rows) {
      const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
      const match = String(payload?.body ?? '').match(/\/a\/([A-Za-z0-9_-]+)/);
      if (match?.[1]) return match[1];
    }
    throw new Error('no approval link found in the outbox');
  }

  it('mints one approval token per admin', async () => {
    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    await controller.verifyConfirm('turf', s.token, code, null);
    const minted = await db
      .selectFrom('companion_approval_tokens')
      .select(['admin_user_id'])
      .where('tenant_id', '=', s.tenantId)
      .execute();
    // One per admin/owner — per-admin is what makes `approved_by` honest.
    expect(minted.map((r) => String(r.admin_user_id))).toEqual([s.adminId]);
  });

  it('texts an inviter who has never touched the preference', async () => {
    // The preference defaults ON: an unapproved volunteer is stuck until someone lets them in,
    // so silence is the worse failure. A profile with no stored preferences must still text.
    await db
      .updateTable('turf_assignments')
      .set({ createdby_id: s.adminId })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    await db
      .insertInto('profiles')
      .values({
        tenant_id: s.tenantId,
        auth_id: s.adminId,
        mobile: '(613) 555-0177',
        createdby_id: s.adminId,
        updatedby_id: s.adminId,
      })
      .execute();

    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    await controller.verifyConfirm('turf', s.token, code, null);

    expect((await outboxTypes(db, s.tenantId)).filter((t) => t === 'send-sms')).toHaveLength(1);
  });

  it('does not text an inviter who turned the preference off', async () => {
    await db
      .updateTable('turf_assignments')
      .set({ createdby_id: s.adminId })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    await db
      .insertInto('profiles')
      .values({
        tenant_id: s.tenantId,
        auth_id: s.adminId,
        mobile: '(613) 555-0177',
        preferences: JSON.stringify({ notifications: { companion_approval_sms: false } }),
        createdby_id: s.adminId,
        updatedby_id: s.adminId,
      })
      .execute();

    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    await controller.verifyConfirm('turf', s.token, code, null);

    // An explicit opt-out is honoured even though a mobile is on file.
    expect((await outboxTypes(db, s.tenantId)).filter((t) => t === 'send-sms')).toHaveLength(0);
  });

  it('does not text an inviter with no mobile on file', async () => {
    await db
      .updateTable('turf_assignments')
      .set({ createdby_id: s.adminId })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    await db
      .insertInto('profiles')
      .values({
        tenant_id: s.tenantId,
        auth_id: s.adminId,
        createdby_id: s.adminId,
        updatedby_id: s.adminId,
      })
      .execute();

    await controller.verifyStart('turf', s.token, 'email');
    const code = await lastCodeFromOutbox(db, s.tenantId);
    await controller.verifyConfirm('turf', s.token, code, null);

    expect((await outboxTypes(db, s.tenantId)).filter((t) => t === 'send-sms')).toHaveLength(0);
  });

  it('texts the opted-in inviter a link that approves, and reports back to a second tap', async () => {
    await optInviterIntoSms();
    const token = await approvalTokenFromSms();

    const pending = await controller.getApprovalRequest(token);
    expect(pending.state).toBe('pending');
    expect(pending.volunteerName).toBe('Jordan');
    // Enough to recognize someone, never enough to harvest.
    expect(pending.volunteerContact).toBe('j•••@example.com');

    const decided = await controller.actOnApprovalRequest(token, 'approve');
    expect(decided.state).toBe('decided');
    expect(decided.decision).toBe('approved');
    expect(decided.decidedByName).toBe('Avery Staff');

    // A second tap reports what happened; it never re-decides.
    const again = await controller.actOnApprovalRequest(token, 'decline');
    expect(again.decision).toBe('approved');
  });

  it('declines a volunteer from the texted link', async () => {
    await optInviterIntoSms();
    const token = await approvalTokenFromSms();
    expect(await controller.actOnApprovalRequest(token, 'decline')).toMatchObject({
      state: 'decided',
      decision: 'revoked',
    });
    expect((await controller.getAllVolunteers(s.tenantId)).map((volunteer) => volunteer.status)).toEqual(['revoked']);
  });

  it('refuses an expired approval link', async () => {
    await optInviterIntoSms();
    const token = await approvalTokenFromSms();
    await db
      .updateTable('companion_approval_tokens')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect((await controller.getApprovalRequest(token)).state).toBe('dead');
  });

  // ------------------------------------------------- organizer mobile page --

  /** Give the admin a mobile, then text themselves a code's organizer link. */
  async function organizerLinkFor(joinCodeId: string): Promise<string> {
    await db
      .insertInto('profiles')
      .values({
        tenant_id: s.tenantId,
        auth_id: s.adminId,
        mobile: '(613) 555-0177',
        createdby_id: s.adminId,
        updatedby_id: s.adminId,
      })
      .execute();
    const sent = await controller.sendJoinCodeToPhone(adminAuth, joinCodeId);
    expect(sent.status).toBe('sent');

    const rows = await db
      .selectFrom('background_jobs')
      .select(['payload'])
      .where('tenant_id', '=', s.tenantId)
      .orderBy('id', 'desc')
      .execute();
    for (const row of rows) {
      const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
      const match = String(payload?.body ?? '').match(/\/o\/([A-Za-z0-9_-]+)/);
      if (match?.[1]) return match[1];
    }
    throw new Error('no organizer link found in the outbox');
  }

  /** Scan a code as a stranger and verify, leaving them waiting for approval. */
  async function scanAndVerify(code: string, email: string): Promise<void> {
    const started = await controller.joinStart({ code, first_name: 'Priya', email }, `203.0.113.${rand().slice(0, 2)}`);
    const verifyCode = await lastCodeFromOutbox(db, s.tenantId);
    await controller.verifyConfirm('join', started.claim, verifyCode, null);
  }

  describe('when the workspace has used its text messages', () => {
    const useLimit = (sms_monthly_limit: number): Promise<unknown> =>
      db.updateTable('tenants').set({ sms_monthly_limit }).where('id', '=', s.tenantId).execute();
    const people = () =>
      db.selectFrom('persons').select(['id', 'email', 'mobile']).where('tenant_id', '=', s.tenantId).execute();
    const refusal = (action: Promise<unknown>): Promise<unknown> =>
      action.then(
        () => null,
        (err: unknown) => err,
      );
    const assign = (volunteer_person_id: string) =>
      new CanvassingController().assignTurf(adminAuth, { turf_id: s.turfId, team_id: null, volunteer_person_id });

    it('someone at a join link is told to use email, is not signed up by the refused try, and can join by email', async () => {
      const { code } = await controller.createJoinCode(adminAuth, {});
      const join = (contact: { mobile?: string; email?: string }) =>
        controller.joinStart({ code, first_name: 'Priya', ...contact }, `203.0.113.${rand().slice(0, 2)}`);
      const phone = (): string => `+1613555${rand().slice(0, 4)}`;
      const household = await db
        .selectFrom('households')
        .select('id')
        .where('tenant_id', '=', s.tenantId)
        .executeTakeFirst();
      await db
        .updateTable('tenants')
        .set({ placeholder_household_id: household?.id })
        .where('id', '=', s.tenantId)
        .execute();
      await useLimit(1);
      expect(await join({ mobile: phone() })).toMatchObject({ channel: 'sms' });
      const before = await people();

      const err = await refusal(join({ mobile: phone() }));

      expect(err).toBeInstanceOf(TooManyRequestsError);
      expect(String(err)).toContain('Enter your email address instead');
      expect(await people()).toEqual(before);
      expect(await outboxTypes(db, s.tenantId)).toEqual(['send-sms']);
      expect(await join({ email: `priya-${rand()}@example.com` })).toMatchObject({ channel: 'email' });
    });

    it('a resend at a join link says to use email and does not say who has one', async () => {
      const { code } = await controller.createJoinCode(adminAuth, {});
      const { claim } = await controller.joinStart(
        { code, first_name: 'Jordan', mobile: '(613) 555-0142' },
        `203.0.113.${rand().slice(0, 2)}`,
      );
      await useLimit(1);
      expect(String(await refusal(controller.verifyStart('join', claim, 'sms')))).toContain(
        'Use your email address instead.',
      );
    });

    it('a personal link says to get the code by email, and the code that was sent before still works', async () => {
      await controller.verifyStart('turf', s.token, 'sms');
      const code = await lastCodeFromOutbox(db, s.tenantId);
      await useLimit(1);

      const err = await refusal(controller.verifyStart('turf', s.token, 'sms'));

      expect(err).toBeInstanceOf(TooManyRequestsError);
      expect(String(err)).toContain('Get the code by email instead.');
      expect(await outboxTypes(db, s.tenantId)).toEqual(['send-sms']);
      expect(await controller.verifyConfirm('turf', s.token, code, null)).toMatchObject({ status: 'pending_approval' });
      expect(await controller.verifyStart('turf', s.token, 'email')).toEqual({ masked: 'j•••@example.com' });
    });

    it('a personal link of someone without an email says to ask the organizer', async () => {
      await db.updateTable('persons').set({ email: null }).where('id', '=', s.personId).execute();
      await useLimit(0);
      expect(String(await refusal(controller.verifyStart('turf', s.token, 'sms')))).toContain('Ask your organizer');
    });

    it('assigning a turf still works: the link goes by email, and the answer says that no text goes', async () => {
      await useLimit(1);
      expect((await assign(s.personId)).sent).toEqual({ email: true, sms: true, sms_limit_reached: false });
      const { token, sent } = await assign(s.personId);

      expect(sent).toEqual({ email: true, sms: false, sms_limit_reached: true });
      expect((await controller.getAccess('turf', token, null)).state).toBe('need_verification');
      expect((await outboxTypes(db, s.tenantId)).sort()).toEqual([
        'send-sms',
        'send-transactional-email',
        'send-transactional-email',
      ]);
    });

    it('someone with only a mobile number is assigned and the answer says that nothing goes', async () => {
      await db.updateTable('persons').set({ email: null }).where('id', '=', s.personId).execute();
      await useLimit(0);
      expect((await assign(s.personId)).sent).toEqual({ email: false, sms: false, sms_limit_reached: true });
      // No number at all is not a matter of the limit.
      await db.updateTable('persons').set({ mobile: null }).where('id', '=', s.personId).execute();
      expect((await assign(s.personId)).sent).toEqual({ email: false, sms: false, sms_limit_reached: false });
    });

    it('a volunteer who waits for approval is still announced by email and in the bell', async () => {
      await optInviterIntoSms();
      await useLimit(0);
      await controller.verifyStart('turf', s.token, 'email');
      await controller.verifyConfirm('turf', s.token, await lastCodeFromOutbox(db, s.tenantId), null);

      expect(await outboxTypes(db, s.tenantId)).toEqual(['send-transactional-email', 'send-transactional-email']);
      const bell = await db.selectFrom('notifications').select('id').where('tenant_id', '=', s.tenantId).execute();
      expect(bell).toHaveLength(1);
    });

    it('"Send to my phone" says that no text goes and makes no link', async () => {
      await optInviterIntoSms();
      const { id } = await controller.createJoinCode(adminAuth, {});
      await useLimit(0);
      expect(String(await refusal(controller.sendJoinCodeToPhone(adminAuth, id)))).toContain(
        'reached its limit for text messages this month',
      );
      const links = await db
        .selectFrom('companion_organizer_tokens')
        .select('id')
        .where('tenant_id', '=', s.tenantId)
        .execute();
      expect(links).toEqual([]);
    });
  });

  describe('when the workspace is in an unpaid demo, which sends nothing', () => {
    const startDemo = (subscription_plan: string): Promise<unknown> =>
      db
        .updateTable('tenants')
        .set({ demo_mode_at: new Date(), subscription_plan })
        .where('id', '=', s.tenantId)
        .execute();
    const join = (code: string, contact: { mobile?: string; email?: string }) =>
      controller.joinStart({ code, first_name: 'Priya', ...contact }, `203.0.113.${rand().slice(0, 2)}`);

    const sessionHours = async (): Promise<number> => {
      const row = await db
        .selectFrom('companion_sessions')
        .select('expires_at')
        .where('tenant_id', '=', s.tenantId)
        .executeTakeFirstOrThrow();
      return Math.round((new Date(String(row.expires_at)).getTime() - Date.now()) / 3_600_000);
    };

    it.each([{ mobile: '(613) 555-0142' }, { email: 'priya-demo@example.com' }])(
      'someone at a join link signs up with %o and the demo code, and no code is sent',
      async (contact) => {
        await givePlaceholderHousehold();
        const code = await makeJoinCode();
        await startDemo('free');
        expect(await controller.getAccess('join', code, null)).toMatchObject({ demo_code: '123456' });

        const started = await join(code, contact);
        expect(started.demo_code).toBe('123456');
        expect(await controller.verifyStart('join', started.claim, started.channel)).toMatchObject({
          demo_code: '123456',
        });
        expect(await outboxTypes(db, s.tenantId)).toEqual([]);

        await expect(controller.verifyConfirm('join', started.claim, '654321', null)).rejects.toThrow('didn’t match');
        // An admin still decides.
        expect(await controller.verifyConfirm('join', started.claim, '123456', null)).toMatchObject({
          status: 'pending_approval',
        });
        expect(await sessionHours()).toBe(24);
      },
    );

    it.each(['email', 'sms'] as const)('a personal link takes the demo code for %s and sends none', async (channel) => {
      await startDemo('free');
      expect(await controller.getAccess('turf', s.token, null)).toMatchObject({ demo_code: '123456' });
      expect(await controller.verifyStart('turf', s.token, channel)).toMatchObject({ demo_code: '123456' });
      expect(await outboxTypes(db, s.tenantId)).toEqual([]);
      expect(await controller.verifyConfirm('turf', s.token, '123456', null)).toMatchObject({
        status: 'pending_approval',
      });
    });

    it('"Send to my phone" says why no text goes, and makes no link', async () => {
      await optInviterIntoSms();
      const { id } = await controller.createJoinCode(adminAuth, {});
      await startDemo('free');

      await expect(controller.sendJoinCodeToPhone(adminAuth, id)).rejects.toThrow('Your workspace is in demo mode');

      const links = await db
        .selectFrom('companion_organizer_tokens')
        .select('id')
        .where('tenant_id', '=', s.tenantId)
        .execute();
      expect(links).toEqual([]);
      expect(await outboxTypes(db, s.tenantId)).toEqual([]);
    });

    it.each([
      { workspace: 'a paid workspace that still has its demo data', demo: true },
      { workspace: 'a paid workspace without demo data', demo: false },
    ])('$workspace sends a real code and refuses the demo code', async ({ demo }) => {
      await db
        .updateTable('tenants')
        .set({ demo_mode_at: demo ? new Date() : null, subscription_plan: 'movement', campaign_addon_status: 'active' })
        .where('id', '=', s.tenantId)
        .execute();
      expect((await controller.getAccess('turf', s.token, null)).demo_code).toBeUndefined();
      expect((await controller.verifyStart('turf', s.token, 'sms')).demo_code).toBeUndefined();
      expect(await outboxTypes(db, s.tenantId)).toEqual(['send-sms']);

      const sent = await lastCodeFromOutbox(db, s.tenantId);
      // One real code in a million is 123456.
      if (sent !== '123456') {
        await expect(controller.verifyConfirm('turf', s.token, '123456', null)).rejects.toThrow('didn’t match');
      }
      await controller.verifyConfirm('turf', s.token, sent, null);
      expect(await sessionHours()).toBe(30 * 24);
    });
  });

  it('guides rather than errors when the admin has no mobile on file', async () => {
    const created = await controller.createJoinCode(adminAuth, {});
    // Nothing was minted and nothing was sent — the caller narrates "add a number".
    expect(await controller.sendJoinCodeToPhone(adminAuth, created.id)).toEqual({ status: 'no_mobile' });
    expect((await outboxTypes(db, s.tenantId)).filter((t) => t === 'send-sms')).toHaveLength(0);
  });

  it('shows the QR and the people who scanned it, and approves them inline', async () => {
    await givePlaceholderHousehold();
    const created = await controller.createJoinCode(adminAuth, { turf_id: s.turfId });
    const token = await organizerLinkFor(created.id);

    const empty = await controller.getOrganizerPage(token);
    expect(empty.state).toBe('live');
    expect(empty.code).toBe(created.code);
    expect(empty.joiningLabel).toBe('Maple Heights');
    // The matrix is what the page draws — never a server-rendered image.
    expect(empty.matrix?.length).toBeGreaterThan(0);
    expect(empty.pending).toEqual([]);

    await scanAndVerify(created.code, 'priya@example.com');
    const waiting = await controller.getOrganizerPage(token);
    expect(waiting.pending?.map((p) => p.name)).toEqual(['Priya']);
    expect(waiting.pending?.[0]?.contact).toBe('p•••@example.com');

    const after = await controller.decideOnOrganizerPage(token, {
      volunteer_id: String(waiting.pending?.[0]?.volunteer_id),
      decision: 'approve',
    });
    expect(after.pending).toEqual([]);
    expect(after.approvedCount).toBe(1);
  });

  it('records the admin who minted the link as the approver', async () => {
    await givePlaceholderHousehold();
    const created = await controller.createJoinCode(adminAuth, {});
    const token = await organizerLinkFor(created.id);
    await scanAndVerify(created.code, 'priya@example.com');

    const waiting = await controller.getOrganizerPage(token);
    await controller.decideOnOrganizerPage(token, {
      volunteer_id: String(waiting.pending?.[0]?.volunteer_id),
      decision: 'approve',
    });

    // The whole reason the token names an admin: `approved_by` has to be a real person.
    const row = await db
      .selectFrom('companion_volunteers')
      .select(['approved_by'])
      .where('tenant_id', '=', s.tenantId)
      .where('id', '=', String(waiting.pending?.[0]?.volunteer_id))
      .executeTakeFirst();
    expect(String(row?.approved_by)).toBe(s.adminId);
  });

  it('cannot reach a volunteer who joined through a different code', async () => {
    await givePlaceholderHousehold();
    const mine = await controller.createJoinCode(adminAuth, {});
    const other = await controller.createJoinCode(adminAuth, {});
    const token = await organizerLinkFor(mine.id);

    await scanAndVerify(other.code, 'elsewhere@example.com');
    // Visible to nobody on this page, and refused even with the id in hand — the token's
    // reach is exactly the poster it was minted for.
    expect((await controller.getOrganizerPage(token)).pending).toEqual([]);
    const stranger = await db
      .selectFrom('companion_volunteers')
      .select(['id'])
      .where('tenant_id', '=', s.tenantId)
      .where('status', '=', 'verified')
      .executeTakeFirst();
    await expect(
      controller.decideOnOrganizerPage(token, { volunteer_id: String(stranger?.id), decision: 'approve' }),
    ).rejects.toThrow(/not on this list/i);
  });

  it('dies with the poster it was printed alongside', async () => {
    const created = await controller.createJoinCode(adminAuth, {});
    const token = await organizerLinkFor(created.id);
    expect((await controller.getOrganizerPage(token)).state).toBe('live');

    await controller.rotateJoinCode(adminAuth, created.id);

    // A live phone link against a dead poster would keep approving people into a code
    // nobody can scan any more.
    expect((await controller.getOrganizerPage(token)).state).toBe('dead');
    const revoked = await db
      .selectFrom('companion_organizer_tokens')
      .select(['revoked_at'])
      .where('tenant_id', '=', s.tenantId)
      .executeTakeFirst();
    expect(revoked?.revoked_at).not.toBeNull();
  });

  it('refuses an expired organizer link', async () => {
    const created = await controller.createJoinCode(adminAuth, {});
    const token = await organizerLinkFor(created.id);
    await db
      .updateTable('companion_organizer_tokens')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect((await controller.getOrganizerPage(token)).state).toBe('dead');
  });

  // field2-8: both links used to keep working for an account that had lost the right to approve.
  describe.each([
    { change: 'deactivated', set: { deactivated_at: new Date() } },
    { change: 'deleted', set: { deleted_at: new Date() } },
    { change: 'made a regular user', set: { role: 'user' } },
  ])('once the admin is $change', ({ set }) => {
    const loseAccess = () =>
      db.updateTable('authusers').set(set).where('tenant_id', '=', s.tenantId).where('id', '=', s.adminId).execute();
    const volunteerStatuses = async () => (await controller.getAllVolunteers(s.tenantId)).map((v) => v.status);

    it('their approval link is dead and approves nobody', async () => {
      await optInviterIntoSms();
      const token = await approvalTokenFromSms();
      expect((await controller.getApprovalRequest(token)).state).toBe('pending');

      await loseAccess();

      expect(await controller.getApprovalRequest(token)).toEqual({ state: 'dead' });
      expect(await controller.actOnApprovalRequest(token, 'approve')).toEqual({ state: 'dead' });
      expect(await volunteerStatuses()).toEqual(['verified']);
    });

    it('their organizer page is dead and approves nobody', async () => {
      await givePlaceholderHousehold();
      const created = await controller.createJoinCode(adminAuth, {});
      const token = await organizerLinkFor(created.id);
      // Its own address: the limit on codes per contact is counted across tests.
      await scanAndVerify(created.code, `priya-${rand()}@example.com`);
      const volunteer_id = String((await controller.getOrganizerPage(token)).pending?.[0]?.volunteer_id);

      await loseAccess();

      expect(await controller.getOrganizerPage(token)).toEqual({ state: 'dead' });
      expect(await controller.decideOnOrganizerPage(token, { volunteer_id, decision: 'approve' })).toEqual({
        state: 'dead',
      });
      expect(await volunteerStatuses()).toEqual(['verified']);
    });
  });
});
