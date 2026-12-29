import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FORM_SUBMISSION_MAX_VALUE_LENGTH,
  STALL_ENTRIES_MAX_PER_BATCH,
  STALL_ENTRIES_PER_DEVICE_PER_HOUR,
  STALL_GRACE_DAYS,
  StallUploadObj,
  type StallEntryType,
} from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { FORM_THANK_YOU_EMAILS_PER_DAY } from '../../lib/public-submission';
import { hashToken } from '../../lib/token-hash';
import { CompanionAccessController } from '../companion-access/controller';
import { WebFormsController } from '../web-forms/controller';
import stallPublicRoute from './routes/stall-public.route';
import {
  addForm,
  field,
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import { createStallController } from '../stall.wiring';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const PAST_GRACE_MS = (STALL_GRACE_DAYS + 1) * DAY_MS;

/** A timestamp column as the driver returns it. `String(date)` would drop the milliseconds. */
const time = (value: unknown): number => (value instanceof Date ? value : new Date(String(value))).getTime();
const iso = (value: unknown): string => new Date(time(value)).toISOString();

/**
 * Sign-up sheet mode from the server's side: a volunteer's tablet uploads entries that members of the
 * public typed, possibly hours earlier and possibly more than once.
 */
describe('sign-up sheet (stall) entries', () => {
  let w: FormWorkspace;
  let formId: string;
  let code: string;
  let linkId: string;
  let session: string;
  let volunteerPersonId: string;
  const controller = createStallController();
  const auth = () => ({
    tenant_id: w.tenantId,
    user_id: w.userId,
    session_id: 'spec',
    name: 'Sam Staff',
    role: 'owner',
  });

  let entryNumber = 0;
  const entry = (answers: Record<string, string>, submittedAt = new Date()): StallEntryType => {
    entryNumber += 1;
    return { op_id: `stall-op-${w.tenantId}-${entryNumber}`, submitted_at: submittedAt.toISOString(), answers };
  };
  const upload = (entries: StallEntryType[], waiting = 0, token: string | null = session) =>
    controller.upload(code, token, { waiting, entries });
  const rows = (table: string): Promise<Record<string, unknown>[]> =>
    db.selectFrom(table).selectAll().where('tenant_id', '=', w.tenantId).execute();
  const statuses = (result: { acks: { status: string }[] }) => result.acks.map((ack) => ack.status);

  /** An approved volunteer with one verified device, as the gate leaves them. Returns the session token. */
  async function addVolunteerDevice(status = 'approved'): Promise<{ token: string; personId: string }> {
    const personId = randomId();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: w.tenantId,
        campaign_id: w.officeId,
        household_id: w.placeholderId,
        first_name: 'Vera',
        last_name: 'Volunteer',
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: w.tenantId, person_id: personId, status, createdby_id: w.userId, updatedby_id: w.userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const token = `stall-session-${randomId()}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: String(volunteer.id),
        token_hash: hashToken(token),
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
    return { token, personId };
  }

  beforeEach(async () => {
    w = await seedFormWorkspace();
    formId = await addForm(w, 'market', {
      name: 'Market sign-up',
      fields: [field('email'), field('full_name', { required: true }), field('mobile')],
    });
    const link = await controller.create(auth(), { form_id: formId, label: 'Saturday market' });
    code = link.code;
    linkId = link.id;
    ({ token: session, personId: volunteerPersonId } = await addVolunteerDevice());
  });

  afterEach(async () => {
    for (const table of [
      'stall_review_entries',
      'stall_devices',
      'form_submissions',
      'stall_links',
      'companion_ops',
      'notifications',
      'companion_sessions',
      'companion_volunteers',
      'companion_organizer_tokens',
      'campaign_join_codes',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeFormWorkspace(w);
  });

  it('turns an uploaded entry into the same records as a web submission, marked as a stall entry', async () => {
    const list = await db
      .insertInto('lists')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.officeId,
        name: 'Market',
        object: 'people',
        is_dynamic: false,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('map_web_forms_lists')
      .values({
        tenant_id: w.tenantId,
        web_form_id: formId,
        list_id: String(list.id),
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();

    const result = await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })]);

    expect(statuses(result)).toEqual(['accepted']);
    expect(result.link).toBe('open');
    const people = (await rows('persons')).filter((p) => p['email'] === 'dana@example.com');
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ first_name: 'Dana', last_name: 'Field' });
    expect(await rows('map_lists_persons')).toHaveLength(1);
    const [submission] = await rows('form_submissions');
    expect(submission).toMatchObject({
      source: 'stall',
      stall_link_id: linkId,
      volunteer_person_id: volunteerPersonId,
      person_id: String(people[0]?.['id']),
    });
    expect(submission?.['companion_session_id']).not.toBeNull();
  });

  it('thanks the person but sends staff no alert for each entry', async () => {
    await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })]);

    const jobs = (await rows('background_jobs'))
      .map((job) => (typeof job['payload'] === 'string' ? JSON.parse(job['payload']) : job['payload']))
      .filter((payload: { type?: string }) => payload.type === 'send-webform-notifications');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ thankSubmitter: true, alertStaff: false, email: 'dana@example.com' });
  });

  it('records the time the person submitted on the tablet as the consent time, not the time of the upload', async () => {
    const onTablet = new Date(Date.now() - 5 * HOUR_MS);

    await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' }, onTablet)]);

    const [subscription] = await rows('campaign_subscriptions');
    expect(subscription).toMatchObject({ status: 'subscribed', consent_source: 'form' });
    expect(iso(subscription?.['consent_at'])).toBe(onTablet.toISOString());
    const [submission] = await rows('form_submissions');
    expect(iso(submission?.['submitted_at'])).toBe(onTablet.toISOString());
    expect(time(submission?.['created_at'])).toBeGreaterThan(onTablet.getTime() + HOUR_MS);
  });

  it('does not believe a tablet whose clock is in the future', async () => {
    const before = Date.now();

    await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' }, new Date(before + 3 * DAY_MS))]);

    const [submission] = await rows('form_submissions');
    const stored = time(submission?.['submitted_at']);
    expect(stored).toBeGreaterThanOrEqual(before - 1000);
    expect(stored).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('writes nothing for an entry that is uploaded a second time', async () => {
    const same = entry({ email: 'dana@example.com', full_name: 'Dana Field' });

    expect(statuses(await upload([same]))).toEqual(['accepted']);
    expect(statuses(await upload([same]))).toEqual(['duplicate']);
    expect(statuses(await upload([same, same]))).toEqual(['duplicate', 'duplicate']);

    expect(await rows('form_submissions')).toHaveLength(1);
    expect((await rows('persons')).filter((p) => p['email'] === 'dana@example.com')).toHaveLength(1);
    const notifications = (await rows('background_jobs')).filter((job) =>
      JSON.stringify(job['payload']).includes('send-webform-notifications'),
    );
    expect(notifications).toHaveLength(1);
  });

  it('keeps two different entries of the same person as two responses of one person', async () => {
    const result = await upload([
      entry({ email: 'dana@example.com', full_name: 'Dana Field' }),
      entry({ email: 'dana@example.com', full_name: 'Dana Field', mobile: '555 0100' }),
    ]);

    expect(statuses(result)).toEqual(['accepted', 'accepted']);
    expect(await rows('form_submissions')).toHaveLength(2);
    expect((await rows('persons')).filter((p) => p['email'] === 'dana@example.com')).toHaveLength(1);
  });

  describe('an entry the form refuses', () => {
    it('is held for staff with the reason, and the rest of the batch is saved', async () => {
      const result = await upload([
        entry({ email: 'not-an-email', full_name: 'Bad Address' }),
        entry({ email: 'dana@example.com', full_name: 'Dana Field' }),
        entry({ email: 'noname@example.com' }),
      ]);

      expect(statuses(result)).toEqual(['review', 'accepted', 'review']);
      expect(await rows('form_submissions')).toHaveLength(1);
      const waiting = await controller.reviewList(auth(), formId);
      expect(waiting.map((row) => [row.answers['email'], row.reason_code, row.reason])).toEqual([
        ['not-an-email', 'rejected', 'Enter a valid email address.'],
        ['noname@example.com', 'rejected', 'full_name is required.'],
      ]);
      expect(waiting[0]).toMatchObject({ link_label: 'Saturday market', volunteer_name: 'Vera Volunteer' });
      expect((await controller.list(auth(), formId))[0]?.pending_review).toBe(2);
    });

    it('is not stored twice when the tablet uploads it again', async () => {
      const bad = entry({ email: 'not-an-email', full_name: 'Bad Address' });

      expect(statuses(await upload([bad]))).toEqual(['review']);
      expect(statuses(await upload([bad]))).toEqual(['duplicate']);

      expect(await controller.reviewList(auth(), formId)).toHaveLength(1);
    });

    it('becomes a response with the tablet time once staff correct and accept it', async () => {
      const onTablet = new Date(Date.now() - 2 * HOUR_MS);
      await upload([entry({ email: 'dana@example', full_name: 'Dana Field' }, onTablet)]);
      const [held] = await controller.reviewList(auth(), formId);
      if (!held) throw new Error('Fixture: the entry was not held');

      await controller.acceptReview(auth(), { id: held.id, answers: { ...held.answers, email: 'dana@example.com' } });

      expect(await controller.reviewList(auth(), formId)).toHaveLength(0);
      const [submission] = await rows('form_submissions');
      expect(submission).toMatchObject({
        source: 'stall',
        stall_link_id: linkId,
        volunteer_person_id: volunteerPersonId,
      });
      expect(iso(submission?.['submitted_at'])).toBe(onTablet.toISOString());
      const [subscription] = await rows('campaign_subscriptions');
      expect(iso(subscription?.['consent_at'])).toBe(onTablet.toISOString());
      await expect(
        controller.acceptReview(auth(), { id: held.id, answers: { ...held.answers, email: 'dana@example.com' } }),
      ).rejects.toThrow(/already accepted or discarded/);
      expect(await rows('form_submissions')).toHaveLength(1);
    });

    it('stays in the list when staff accept it with answers the form still refuses', async () => {
      await upload([entry({ email: 'not-an-email', full_name: 'Bad Address' })]);
      const [held] = await controller.reviewList(auth(), formId);
      if (!held) throw new Error('Fixture: the entry was not held');

      await expect(controller.acceptReview(auth(), { id: held.id, answers: held.answers })).rejects.toThrow(
        /valid email address/,
      );

      expect(await controller.reviewList(auth(), formId)).toHaveLength(1);
      expect(await rows('form_submissions')).toHaveLength(0);
    });

    it('loses its answers when staff discard it, and a late upload of it is ignored', async () => {
      const bad = entry({ email: 'not-an-email', full_name: 'Bad Address' });
      await upload([bad]);
      const [held] = await controller.reviewList(auth(), formId);
      if (!held) throw new Error('Fixture: the entry was not held');

      await controller.discardReview(auth(), held.id);

      expect(await controller.reviewList(auth(), formId)).toHaveLength(0);
      const [stored] = await rows('stall_review_entries');
      expect(stored).toMatchObject({ status: 'discarded', answers: {} });
      expect(statuses(await upload([bad]))).toEqual(['duplicate']);
      expect(await rows('form_submissions')).toHaveLength(0);
    });
  });

  describe('an entry the server cannot read', () => {
    const TOO_LONG = 'x'.repeat(FORM_SUBMISSION_MAX_VALUE_LENGTH + 1);

    it('is refused by its id with the reason, and the other entries of the request are saved', async () => {
      const tooLong = entry({ email: 'long@example.com', full_name: TOO_LONG });
      const noTime = { ...entry({ email: 'notime@example.com', full_name: 'No Time' }), submitted_at: 'yesterday' };
      const good = entry({ email: 'dana@example.com', full_name: 'Dana Field' });

      const result = await upload([tooLong, noTime, good]);

      expect(result.acks).toEqual([
        { op_id: tooLong.op_id, status: 'refused', reason: expect.stringMatching(/longer than a form accepts/) },
        { op_id: noTime.op_id, status: 'refused', reason: expect.stringMatching(/no valid time/) },
        { op_id: good.op_id, status: 'accepted' },
      ]);
      expect((await rows('form_submissions')).map((row) => row['source'])).toEqual(['stall']);
      expect(await rows('stall_review_entries')).toHaveLength(0);
      // Nothing was written for the refused entries, so the tablet may offer them again.
      expect(await rows('companion_ops')).toHaveLength(1);
    });

    it('does not make the endpoint refuse the request it arrives in', async () => {
      const app = Fastify();
      await app.register(stallPublicRoute, { prefix: '/api/stall', controller });
      try {
        const tooLong = entry({ email: 'long@example.com', full_name: TOO_LONG });
        const good = entry({ email: 'dana@example.com', full_name: 'Dana Field' });

        const reply = await app.inject({
          method: 'POST',
          url: `/api/stall/${code}/entries`,
          headers: { 'x-companion-session': session },
          payload: { waiting: 0, entries: [tooLong, good] },
        });

        expect(reply.statusCode).toBe(200);
        expect(statuses(reply.json())).toEqual(['refused', 'accepted']);
        expect(await rows('form_submissions')).toHaveLength(1);

        // A request that is not a list of entries with ids is still refused as a whole.
        const malformed = await app.inject({
          method: 'POST',
          url: `/api/stall/${code}/entries`,
          headers: { 'x-companion-session': session },
          payload: { waiting: 0, entries: [{ answers: { email: 'noid@example.com' } }] },
        });
        expect(malformed.statusCode).toBe(400);
      } finally {
        await app.close();
      }
    });
  });

  describe('emails to one address', () => {
    const thankYous = async (email: string): Promise<number> =>
      (await rows('background_jobs'))
        .map((job) => (typeof job['payload'] === 'string' ? JSON.parse(job['payload']) : job['payload']))
        .filter(
          (payload: { type?: string; thankSubmitter?: boolean; email?: string }) =>
            payload.type === 'send-webform-notifications' && payload.email === email && payload.thankSubmitter === true,
        ).length;

    it('sends no more thank-you emails in a day than a web form does, however often the address is typed', async () => {
      const typed = FORM_THANK_YOU_EMAILS_PER_DAY + 3;
      const result = await upload(
        Array.from({ length: typed }, () => entry({ email: 'dana@example.com', full_name: 'Dana Field' })),
      );

      // Every entry is still a response; only the emails stop.
      expect(statuses(result)).toEqual(Array.from({ length: typed }, () => 'accepted'));
      expect(await rows('form_submissions')).toHaveLength(typed);
      expect(await thankYous('dana@example.com')).toBe(FORM_THANK_YOU_EMAILS_PER_DAY);
      // Another person at the same stall is thanked as usual.
      await upload([entry({ email: 'eli@example.com', full_name: 'Eli Gray' })]);
      expect(await thankYous('eli@example.com')).toBe(1);
    });

    it('counts an entry that staff accept against the same limit', async () => {
      await upload(
        Array.from({ length: FORM_THANK_YOU_EMAILS_PER_DAY }, () =>
          entry({ email: 'dana@example.com', full_name: 'Dana Field' }),
        ),
      );
      await upload([entry({ email: 'dana@example', full_name: 'Dana Field' })]);
      const [held] = await controller.reviewList(auth(), formId);
      if (!held) throw new Error('Fixture: the entry was not held');

      await controller.acceptReview(auth(), { id: held.id, answers: { ...held.answers, email: 'dana@example.com' } });

      expect(await rows('form_submissions')).toHaveLength(FORM_THANK_YOU_EMAILS_PER_DAY + 1);
      expect(await thankYous('dana@example.com')).toBe(FORM_THANK_YOU_EMAILS_PER_DAY);
    });
  });

  describe('a link that staff turned off while a tablet still held entries', () => {
    it('shows staff how many entries the tablets last reported before it is turned off', async () => {
      await upload([], 3);
      const second = await addVolunteerDevice();
      await upload([], 4, second.token);

      const [link] = await controller.list(auth(), formId);

      expect(link?.waiting).toBe(7);
      expect(link?.last_reported_at).not.toBeNull();
      expect(
        await controller.waitingForVolunteer(auth(), String((await rows('companion_volunteers'))[0]?.['id'])),
      ).toBe(3);
    });

    it('still saves entries made before that moment, and holds entries made after it', async () => {
      const madeBefore = entry({ email: 'before@example.com', full_name: 'Bea Fore' }, new Date(Date.now() - HOUR_MS));
      await controller.revoke(auth(), linkId);
      const madeAfter = entry({ email: 'after@example.com', full_name: 'Al After' }, new Date(Date.now() + 1000));

      const result = await upload([madeBefore, madeAfter]);

      expect(statuses(result)).toEqual(['accepted', 'review']);
      expect(result.link).toBe('closed');
      expect((await rows('form_submissions')).map((row) => row['source'])).toEqual(['stall']);
      const waiting = await controller.reviewList(auth(), formId);
      expect(waiting.map((row) => [row.answers['email'], row.reason_code])).toEqual([
        ['after@example.com', 'link_revoked'],
      ]);
    });

    it('stops showing the form on the tablet and lets nobody new through its gate', async () => {
      await controller.revoke(auth(), linkId);

      expect(await controller.getConfig(code, session)).toMatchObject({ link: 'closed', form: null });
      expect(await new CompanionAccessController().getAccess('join', code, null)).toMatchObject({ state: 'dead' });
      expect((await controller.list(auth(), formId))[0]?.revoked_at).not.toBeNull();
    });

    it('refuses an entry by name after the days of grace, so the tablet keeps it', async () => {
      await controller.revoke(auth(), linkId);
      await db
        .updateTable('stall_links')
        .set({ revoked_at: new Date(Date.now() - PAST_GRACE_MS) })
        .where('tenant_id', '=', w.tenantId)
        .execute();

      const result = await upload([
        entry({ email: 'late@example.com', full_name: 'Lee Late' }, new Date(Date.now() - 30 * DAY_MS)),
      ]);

      expect(statuses(result)).toEqual(['refused']);
      expect(await rows('form_submissions')).toHaveLength(0);
      expect(await rows('stall_review_entries')).toHaveLength(0);
    });
  });

  describe('a volunteer whose access ended while the tablet still held entries', () => {
    const endAccess = (at = new Date()) =>
      db
        .updateTable('companion_sessions')
        .set({ revoked_at: at })
        .where('token_hash', '=', hashToken(session))
        .execute();

    it('has the entries held for staff instead of saved, and tells the admins once', async () => {
      await endAccess();

      const first = await upload([
        entry({ email: 'dana@example.com', full_name: 'Dana Field' }),
        entry({ email: 'eli@example.com', full_name: 'Eli Gray' }),
      ]);
      const second = await upload([entry({ email: 'flo@example.com', full_name: 'Flo Hill' })]);

      expect(statuses(first)).toEqual(['review', 'review']);
      expect(statuses(second)).toEqual(['review']);
      expect(first.link).toBe('closed');
      expect(await rows('form_submissions')).toHaveLength(0);
      expect((await rows('persons')).filter((p) => p['email'] === 'dana@example.com')).toHaveLength(0);
      const waiting = await controller.reviewList(auth(), formId);
      expect(waiting.map((row) => row.reason_code)).toEqual(['access_ended', 'access_ended', 'access_ended']);
      const notices = await rows('notifications');
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ user_id: w.userId, type: 'stall_entries_held', link: `/forms/${formId}` });
      expect(String(notices[0]?.['message'])).toContain('2 entries');
    });

    it('lets staff accept such an entry into the form', async () => {
      await endAccess();
      await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })]);
      const [held] = await controller.reviewList(auth(), formId);
      if (!held) throw new Error('Fixture: the entry was not held');

      await controller.acceptReview(auth(), { id: held.id, answers: held.answers });

      expect((await rows('form_submissions')).map((row) => row['source'])).toEqual(['stall']);
    });

    it('refuses the whole upload after the days of grace, so the tablet keeps everything', async () => {
      await endAccess(new Date(Date.now() - PAST_GRACE_MS));

      await expect(upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })])).rejects.toMatchObject({
        status: 401,
      });

      expect(await rows('stall_review_entries')).toHaveLength(0);
      expect(await rows('companion_ops')).toHaveLength(0);
    });

    it('no longer shows the form on that tablet', async () => {
      await endAccess();

      await expect(controller.getConfig(code, session)).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('who may upload', () => {
    it('refuses a tablet without a device session, or with one of another workspace', async () => {
      const other = await seedFormWorkspace();
      try {
        await expect(upload([entry({ email: 'dana@example.com' })], 0, null)).rejects.toMatchObject({ status: 401 });
        await expect(upload([entry({ email: 'dana@example.com' })], 0, 'no-such-session')).rejects.toMatchObject({
          status: 401,
        });
        const theirs = w;
        w = other;
        const foreign = await addVolunteerDevice();
        w = theirs;
        await expect(upload([entry({ email: 'dana@example.com' })], 0, foreign.token)).rejects.toMatchObject({
          status: 401,
        });
      } finally {
        for (const table of ['companion_sessions', 'companion_volunteers']) {
          await db.deleteFrom(table).where('tenant_id', '=', other.tenantId).execute();
        }
        await removeFormWorkspace(other);
      }
      expect(await rows('form_submissions')).toHaveLength(0);
    });

    it('refuses a volunteer an admin has not approved yet', async () => {
      const waiting = await addVolunteerDevice('verified');

      await expect(upload([entry({ email: 'dana@example.com' })], 0, waiting.token)).rejects.toMatchObject({
        status: 403,
      });
      await expect(controller.getConfig(code, waiting.token)).rejects.toMatchObject({ status: 403 });
    });

    it('answers an unknown code, and the code of an ordinary join link, as not found', async () => {
      const joinLink = await new CompanionAccessController().createJoinCode(auth(), { campaign_id: w.officeId });

      await expect(controller.upload('NOSUCHCD', session, { waiting: 0, entries: [] })).rejects.toMatchObject({
        status: 404,
      });
      await expect(controller.upload(joinLink.code, session, { waiting: 0, entries: [] })).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe('upload limits', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_unused, index) =>
        entry({ email: `person${entryNumber}-${index}@example.com`, full_name: `Person ${index}` }),
      );

    it('takes a hundred waiting entries in four requests', async () => {
      const results = [];
      for (let batch = 0; batch < 4; batch++) results.push(await upload(many(STALL_ENTRIES_MAX_PER_BATCH)));

      expect(results.flatMap(statuses).filter((status) => status === 'accepted')).toHaveLength(100);
      expect(await rows('form_submissions')).toHaveLength(100);
    }, 120_000);

    it('does not accept more entries in one request than the batch size', () => {
      const tooMany = { waiting: 0, entries: many(STALL_ENTRIES_MAX_PER_BATCH + 1) };

      expect(StallUploadObj.safeParse(tooMany).success).toBe(false);
      expect(StallUploadObj.safeParse({ waiting: 0, entries: many(STALL_ENTRIES_MAX_PER_BATCH) }).success).toBe(true);
    });

    it('counts entries and not requests, so a tablet with a connection can send each entry by itself', async () => {
      // More requests than the old limit of 40 requests an hour.
      const requests = 45;
      const results = [];
      for (let request = 0; request < requests; request++) results.push(await upload(many(1)));

      expect(results.flatMap(statuses)).toEqual(Array.from({ length: requests }, () => 'accepted'));
      expect(await rows('form_submissions')).toHaveLength(requests);
    }, 120_000);

    it('asks a tablet that uploads too many entries in an hour to wait, and keeps nothing of that request', async () => {
      const device = await db
        .selectFrom('companion_sessions')
        .select('id')
        .where('token_hash', '=', hashToken(session))
        .executeTakeFirstOrThrow();
      const left = 10;
      // The count as it stands after the tablet uploaded all but ten of its entries for this hour.
      await db
        .insertInto('rate_limits')
        .values({
          key: `stall-entries:device:${w.tenantId}:${String(device.id)}`,
          window_start: new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS),
          count: STALL_ENTRIES_PER_DEVICE_PER_HOUR - left,
        })
        .execute();

      await expect(upload(many(left + 1))).rejects.toMatchObject({ status: 429 });
      expect(await rows('form_submissions')).toHaveLength(0);
      expect(await rows('companion_ops')).toHaveLength(0);

      // The refused request used up nothing: the ten entries that are left still pass, and then no more.
      expect(statuses(await upload(many(left)))).toEqual(Array.from({ length: left }, () => 'accepted'));
      await expect(upload(many(1))).rejects.toMatchObject({ status: 429 });
      // A request without entries only reports what the tablet holds, and is not counted.
      expect((await upload([], 4)).acks).toEqual([]);

      // Another tablet of the same link is not held back by this one.
      const second = await addVolunteerDevice();
      expect(
        statuses(await upload([entry({ email: 'eli@example.com', full_name: 'Eli Gray' })], 0, second.token)),
      ).toEqual(['accepted']);
    });
  });

  describe('deleting the form of a link', () => {
    const forms = new WebFormsController();
    const makeDraft = () =>
      db.updateTable('web_forms').set({ status: 'draft' }).where('tenant_id', '=', w.tenantId).execute();
    const joinCode = () =>
      db
        .selectFrom('campaign_join_codes')
        .select(['id', 'status'])
        .where('tenant_id', '=', w.tenantId)
        .where('code', '=', code)
        .executeTakeFirstOrThrow();

    it('is refused while an entry of its sign-up sheet waits for a staff decision', async () => {
      await makeDraft();
      await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })]);
      expect(await controller.reviewList(auth(), formId)).toHaveLength(1);

      await expect(forms.deleteForm(formId, auth())).rejects.toThrow(/1 sign-up sheet entry that waits for review/);

      expect(await controller.reviewList(auth(), formId)).toHaveLength(1);
      expect((await joinCode()).status).toBe('active');
    });

    it('ends the volunteer gate and the organizer links of its sign-up sheet links', async () => {
      await makeDraft();
      await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })]);
      const [held] = await controller.reviewList(auth(), formId);
      if (!held) throw new Error('Fixture: the entry was not held');
      await controller.discardReview(auth(), held.id);
      await db
        .insertInto('companion_organizer_tokens')
        .values({
          tenant_id: w.tenantId,
          join_code_id: String((await joinCode()).id),
          admin_user_id: w.userId,
          token_hash: hashToken(`organizer-${randomId()}`),
          expires_at: new Date(Date.now() + DAY_MS),
        })
        .execute();

      await expect(forms.deleteForm(formId, auth())).resolves.toBe(true);

      expect(await rows('web_forms')).toHaveLength(0);
      // Deleted, not only turned off: a row that stayed would show in the list of join links.
      expect(await rows('campaign_join_codes')).toHaveLength(0);
      expect(await new CompanionAccessController().getAccess('join', code, null)).toMatchObject({ state: 'dead' });
      expect(await rows('companion_organizer_tokens')).toHaveLength(0);
    });
  });

  describe('links', () => {
    it('are made only for a published form that is not a donation page', async () => {
      const draft = await addForm(w, 'draft', { status: 'draft' });
      const donation = await addForm(w, 'give', { form_type: 'donation' });

      await expect(controller.create(auth(), { form_id: draft })).rejects.toThrow(/Publish this form first/);
      await expect(controller.create(auth(), { form_id: donation })).rejects.toThrow(/donation page/);
    });

    it('keep their volunteer gate out of the list of join links', async () => {
      const access = new CompanionAccessController();

      expect(await access.getJoinCodes(auth(), w.officeId)).toHaveLength(0);
      expect(await access.getAccess('join', code, null)).toMatchObject({ state: 'need_identity' });
    });

    it('give the tablet the form as its public page shows it', async () => {
      const config = await controller.getConfig(code, session);

      expect(config.link).toBe('open');
      expect(config.form?.name).toBe('Market sign-up');
      expect(config.form?.fields.map((f) => f.key)).toEqual(expect.arrayContaining(['email', 'full_name', 'mobile']));
    });

    it('hold an entry for staff when the form was unpublished before the tablet uploaded it', async () => {
      await db.updateTable('web_forms').set({ status: 'draft' }).where('tenant_id', '=', w.tenantId).execute();

      const result = await upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })]);

      expect(statuses(result)).toEqual(['review']);
      expect(result.link).toBe('closed');
      expect((await controller.reviewList(auth(), formId))[0]?.reason).toMatch(/not published/);
    });
  });
});
