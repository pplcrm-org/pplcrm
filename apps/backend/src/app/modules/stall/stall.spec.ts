import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  STALL_ENTRIES_MAX_PER_BATCH,
  STALL_GRACE_DAYS,
  STALL_UPLOADS_PER_DEVICE_PER_HOUR,
  StallUploadObj,
  type StallEntryType,
} from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { CompanionAccessController } from '../companion-access/controller';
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

    it('asks a tablet that uploads too often in an hour to wait, and keeps nothing of that request', async () => {
      for (let request = 0; request < STALL_UPLOADS_PER_DEVICE_PER_HOUR; request++) await upload([]);

      await expect(upload([entry({ email: 'dana@example.com', full_name: 'Dana Field' })])).rejects.toMatchObject({
        status: 429,
      });

      expect(await rows('form_submissions')).toHaveLength(0);
      // Another tablet of the same link is not held back by this one.
      const second = await addVolunteerDevice();
      expect(
        statuses(await upload([entry({ email: 'eli@example.com', full_name: 'Eli Gray' })], 0, second.token)),
      ).toEqual(['accepted']);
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
