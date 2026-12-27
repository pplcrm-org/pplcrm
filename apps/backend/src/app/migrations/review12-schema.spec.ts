import { Kysely, PostgresDialect, sql } from 'kysely';
import type { ControlledTransaction } from 'kysely';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { allowAllTenants } from '../lib/all-tenants-connection';
import { env } from '../../env';
import { fillFromHistory } from '../_migrations/2026-12-23-r12-a-newsletter-recipients';
import * as oneStep from '../_migrations/2026-12-23-r12-b-one-step-per-number';
import * as recordedAt from '../_migrations/2026-12-23-r12-e-donation-recorded-at';
import * as doNotContact from '../_migrations/2026-12-23-r12-f-household-do-not-contact';
import * as oneShift from '../_migrations/2026-12-23-r12-g-one-open-shift';
import * as deliveredBy from '../_migrations/2026-12-23-r12-j-delivery-delivered-by';
import * as lastNames from '../_migrations/2026-12-23-r12-k-invited-user-last-names';

/**
 * The migrations 2026-12-23-r12-*: undo one, add rows as the old code stored them, run it again. All
 * in one transaction that is rolled back, on a connection of the role that owns the tables. A
 * migration that only adds something is not undone; its rules are checked on the migrated database.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** How long to wait for one table, and how often to try. See `begin`. */
const LOCK_WAIT_MS = 150;
const LOCK_ATTEMPTS = 100;

/** `text` of a value Postgres returns as a Date, and null for nothing. */
const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

describe('migrations 2026-12-23-r12', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the old shape has no model
  let db: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the old shape has no model
  let trx: ControlledTransaction<any>;
  let tenant_id: string;
  let user: string;
  let campaign_id: string;
  let household_id: string;
  let by: { createdby_id: string; updatedby_id: string };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of any table
  const add = async (table: string, values: Record<string, any>): Promise<string> => {
    const row = await trx
      .insertInto(table)
      .values({ tenant_id, ...values })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of any table
  const rowsOf = (table: string, orderBy = 'id'): Promise<any[]> =>
    trx.selectFrom(table).selectAll().where('tenant_id', '=', tenant_id).orderBy(orderBy).execute();
  const addPerson = (values: Record<string, unknown> = {}): Promise<string> =>
    add('persons', { household_id, first_name: 'P', ...by, ...values });
  const addTurf = (): Promise<string> => add('turfs', { campaign_id, name: 'T', status: 'active', ...by });

  /** Runs in a savepoint, so a refused statement does not end the test's transaction. */
  const refused = async (statement: () => Promise<unknown>, reason: string): Promise<void> => {
    await sql`SAVEPOINT refused`.execute(trx);
    await expect(statement()).rejects.toThrow(reason);
    await sql`ROLLBACK TO SAVEPOINT refused`.execute(trx);
  };

  /**
   * Starts the test's transaction, with the tables the migration changes already locked. Other specs
   * use the same database at the same moment, and a lock taken after the first insert can deadlock with
   * them. So the locks come first, and a table that stays busy ends the attempt. The wait is shorter
   * than Postgres' deadlock check (one second), so no other spec is ever the one to fail.
   */
  const begin = async (...changedTables: string[]): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      trx = await db.startTransaction().execute();
      if (changedTables.length === 0) break;
      try {
        await sql`SET LOCAL lock_timeout = ${sql.lit(LOCK_WAIT_MS)}`.execute(trx);
        await sql`LOCK TABLE ${sql.join(changedTables.map((t) => sql.table(t)))} IN ACCESS EXCLUSIVE MODE`.execute(trx);
        break;
      } catch (err) {
        await trx.rollback().execute();
        if (attempt === LOCK_ATTEMPTS) throw err;
      }
    }

    await trx.insertInto('tenants').values({ id: tenant_id, name: 'Review 12' }).execute();
    await add('authusers', {
      id: user,
      email: `r12-${user}@example.com`,
      password: 'x',
      role: 'admin',
      first_name: 'A',
      last_name: 'B',
      verified: true,
      ...by,
    });
    await add('campaigns', { id: campaign_id, admin_id: user, name: 'C', ...by });
    await add('households', { id: household_id, campaign_id, ...by });
  };

  beforeEach(() => {
    db = new Kysely({
      dialect: new PostgresDialect({
        pool: new Pool({ ...env.migrationDb, max: 1 }),
        onReserveConnection: allowAllTenants,
      }),
    });
    [tenant_id, user, campaign_id, household_id] = [rand(), rand(), rand(), rand()];
    by = { createdby_id: user, updatedby_id: user };
  });

  afterEach(async () => {
    await trx.rollback().execute();
    await db.destroy();
  });

  it('e: an old gift was recorded on its received date, and a new one gets the time of the insert', async () => {
    await begin('donations');
    await recordedAt.down(trx);
    const gift = { campaign_id, amount: 500, currency: 'CAD' };
    const edited = '2026-03-01T00:00:00.000Z';
    await add('donations', { ...gift, created_at: '2026-02-01T00:00:00.000Z', updated_at: edited });
    await add('donations', { ...gift, created_at: '2999-01-01T00:00:00.000Z', updated_at: edited });
    // 2026-12-19-d leaves its check NOT VALID when old gifts break it; an UPDATE of such a gift fails.
    await sql`ALTER TABLE donations DROP CONSTRAINT chk_donations_status`.execute(trx);
    const old = { ...gift, status: 'paid', created_at: '2025-01-01T00:00:00.000Z', updated_at: edited };
    await add('donations', old);
    await sql`
      ALTER TABLE donations ADD CONSTRAINT chk_donations_status CHECK (status <> 'paid') NOT VALID
    `.execute(trx);

    await recordedAt.up(trx);
    await add('donations', { ...gift, created_at: '2026-02-02T00:00:00.000Z' });

    const { rows: now } = await sql<{ now: Date }>`SELECT now()`.execute(trx);
    const gifts = await rowsOf('donations');
    expect(gifts.map((g) => iso(g.recorded_at))).toEqual([
      '2026-02-01T00:00:00.000Z',
      iso(now[0]?.now ?? null),
      '2025-01-01T00:00:00.000Z',
      iso(now[0]?.now ?? null),
    ]);
    expect(gifts.slice(0, 3).map((g) => iso(g.updated_at))).toEqual([edited, edited, edited]);
  });

  describe('b: one step per number', () => {
    const [monday, tuesday] = ['2026-05-04T10:00:00.000Z', '2026-05-05T10:00:00.000Z'];
    let workflow_id: string;

    const addStep = (step_number: number, subject: string, created_at: string): Promise<string> =>
      add('workflow_steps', { workflow_id, step_number, delay_days: 0, kind: 'send_email', subject, created_at });
    const enrol = async (current_step_number: number, status = 'active'): Promise<string> =>
      add('workflow_enrollments', { workflow_id, person_id: await addPerson(), status, current_step_number });
    const steps = async (): Promise<string[]> =>
      (await rowsOf('workflow_steps', 'step_number'))
        .filter((s) => String(s.workflow_id) === workflow_id)
        .map((s) => `${s.step_number} ${s.subject}`);
    const stepOf = async (enrolment: string): Promise<number> =>
      (await rowsOf('workflow_enrollments')).find((e) => String(e.id) === enrolment)?.current_step_number;

    beforeEach(async () => {
      await begin('workflow_steps');
      workflow_id = await add('workflows', { name: 'W', trigger_type: 'manual', ...by });
      await oneStep.down(trx);
    });

    it('keeps the last save, moves people to the step with the same content, and logs what it removes', async () => {
      const one = await addStep(1, 'Welcome', monday);
      const two = await addStep(2, 'Donate', monday);
      const three = await addStep(3, 'Volunteer', monday);
      const four = await addStep(4, 'Old goodbye', monday);
      await addStep(1, 'Welcome', tuesday);
      await addStep(2, 'Volunteer', tuesday);
      const [atTwo, atThree, atFour, finished] = [
        await enrol(2),
        await enrol(3),
        await enrol(4),
        await enrol(3, 'completed'),
      ];

      await oneStep.up(trx);

      expect(await steps()).toEqual(['1 Welcome', '2 Volunteer']);
      expect(await stepOf(atTwo)).toBe(2);
      expect(await stepOf(atThree)).toBe(2);
      // No step has this content any more. The worker ends the run of a person whose step is gone.
      expect(await stepOf(atFour)).toBe(4);
      expect(await stepOf(finished)).toBe(3);
      const logged = await trx
        .selectFrom('user_activity')
        .select(['entity_id', 'metadata'])
        .where('tenant_id', '=', tenant_id)
        .where('entity', '=', 'workflow_steps')
        .orderBy(sql`entity_id::bigint`)
        .execute();
      expect(logged.map((l) => [l.entity_id, l.metadata.subject])).toEqual([
        [one, 'Welcome'],
        [two, 'Donate'],
        [three, 'Volunteer'],
        [four, 'Old goodbye'],
      ]);
      await refused(() => addStep(2, 'Again', tuesday), 'uq_workflow_steps_number');
    });

    it('keeps the newest step of each number when the last save is not a complete list', async () => {
      await addStep(1, 'Welcome', monday);
      await addStep(2, 'Donate', monday);
      await addStep(2, 'Donate today', tuesday);

      await oneStep.up(trx);

      expect(await steps()).toEqual(['1 Welcome', '2 Donate today']);
    });

    it('leaves an automation without duplicates alone, also one with a gap in its numbers', async () => {
      await addStep(1, 'Welcome', monday);
      await addStep(3, 'Donate', tuesday);
      const waiting = await enrol(3);

      await oneStep.up(trx);

      expect(await steps()).toEqual(['1 Welcome', '3 Donate']);
      expect(await stepOf(waiting)).toBe(3);
    });
  });

  it('c: one event enrols a person once, also after a merge; other events and rows without one are free', async () => {
    await begin();
    const workflow_id = await add('workflows', { name: 'W', trigger_type: 'manual', ...by });
    const [person_id, other] = [await addPerson(), await addPerson()];
    const enrol = (person: string, trigger_key: string | null): Promise<string> =>
      add('workflow_enrollments', { workflow_id, person_id: person, status: 'completed', trigger_key });

    await enrol(person_id, `job:1:${person_id}`);
    await enrol(person_id, `job:2:${person_id}`);
    await enrol(person_id, null);
    await enrol(person_id, null);
    await enrol(other, `job:1:${other}`);
    await refused(() => enrol(person_id, `job:1:${person_id}`), 'uq_workflow_enrollments_trigger_key');

    await trx.updateTable('workflow_enrollments').set({ person_id }).where('person_id', '=', other).execute();
    expect(await rowsOf('workflow_enrollments')).toHaveLength(5);
  });

  it('d: a deleted message is remembered per campaign, and only with the id of a known provider', async () => {
    await begin();
    const remember = (provider_message_id: string): Promise<unknown> =>
      trx
        .insertInto('deleted_provider_messages')
        .values({
          tenant_id,
          campaign_id,
          provider_message_id,
          internet_message_id: `<${'x'.repeat(5000)}@example.com>`,
        })
        .execute();

    await remember('google:18c');
    await remember('ms:18c');
    await refused(() => remember('google:18c'), 'deleted_provider_messages_pkey');
    await refused(() => remember('18c'), 'chk_deleted_provider_messages_provider');
  });

  it('a: old newsletters keep the addresses that are still known to have been sent to', async () => {
    await begin();
    const newsletter = await add('newsletters', { campaign_id, name: 'N', ...by });
    const again = await add('newsletters', { campaign_id, name: 'N', resend_of_id: newsletter, ...by });
    const event = (newsletter_id: string, email: string, event_type: string): Promise<string> =>
      add('newsletter_events', { newsletter_id, email, event_type, sg_event_id: rand(), timestamp: new Date() });
    await event(newsletter, 'delivered@example.com', 'delivered');
    await event(newsletter, 'delivered@example.com', 'open');
    await event(newsletter, 'bounced@example.com', 'bounce');
    await event(newsletter, 'never-sent@example.com', 'dropped');
    await event(again, 'delivered@example.com', 'delivered');
    await trx
      .insertInto('person_newsletter_engagements')
      .values({ tenant_id, newsletter_id: newsletter, email: 'opened-long-ago@example.com', open_count: 1 })
      .execute();

    // The migration fills a table that it has just created. Here other spec files have stored rows in
    // it, which the filling would meet as duplicates, so this transaction starts from the empty table.
    await sql`DELETE FROM public.newsletter_recipients`.execute(trx);
    await fillFromHistory(trx);

    const sentTo = async (): Promise<string[][]> =>
      (await rowsOf('newsletter_recipients', 'email')).map((r) => [String(r.newsletter_id), r.email]);
    expect(await sentTo()).toEqual([
      [newsletter, 'bounced@example.com'],
      [newsletter, 'delivered@example.com'],
      [newsletter, 'opened-long-ago@example.com'],
    ]);

    await trx
      .insertInto('newsletter_recipients')
      .values({ tenant_id, newsletter_id: newsletter, email: 'Zoe@Example.com' })
      .execute();
    expect((await sentTo()).at(-1)).toEqual([newsletter, 'zoe@example.com']);

    await trx.deleteFrom('newsletters').where('tenant_id', '=', tenant_id).execute();
    expect(await sentTo()).toEqual([]);
  });

  it('f: applies the household answers that still stand, to the household and who lived there', async () => {
    await begin('households');
    await doNotContact.down(trx);
    const turf_id = await addTurf();
    const [before, visit, after] = ['2026-05-01T00:00:00Z', '2026-06-01T10:00:00.000Z', '2026-06-01T11:00:00.000Z'];
    const knock = (door: string, values: Record<string, unknown>): Promise<string> =>
      add('turf_knocks', {
        turf_id,
        household_id: door,
        outcome: 'conversation',
        set_dnc: true,
        canvasser_name: 'Val Unteer',
        knocked_at: visit,
        ...by,
        ...values,
      });
    const door = (values: Record<string, unknown> = {}): Promise<string> =>
      add('households', { campaign_id, ...by, ...values });

    const refusedDoor = await door();
    const resident = await addPerson({ household_id: refusedDoor, created_at: before });
    const partly = await addPerson({
      household_id: refusedDoor,
      created_at: before,
      do_not_contact: true,
      do_not_contact_channels: ['sms'],
    });
    const addedLater = await addPerson({ household_id: refusedDoor, created_at: after });
    await knock(refusedDoor, {});
    // One resident's own survey later on does not change what the household answered.
    await knock(refusedDoor, { person_id: resident, set_dnc: false, knocked_at: after });

    const takenBack = await door();
    await addPerson({ household_id: takenBack, created_at: before });
    await knock(takenBack, {});
    await knock(takenBack, { outcome: 'cleared', set_dnc: false, knocked_at: after });

    // An undo on another turf, or a later survey there without the tick, takes nothing back.
    const elsewhere = await addTurf();
    const twoTurfs = await door();
    await knock(twoTurfs, {});
    await knock(twoTurfs, { turf_id: elsewhere, outcome: 'cleared', set_dnc: false, knocked_at: after });
    await knock(twoTurfs, { turf_id: elsewhere, set_dnc: false, knocked_at: after });

    // The resident who asked was deleted, which empties person_id. The others there asked for nothing.
    const deletedAsked = await door();
    const asked = await addPerson({ household_id: deletedAsked, created_at: before });
    await addPerson({ household_id: deletedAsked, created_at: before });
    const saved = '2026-06-01T10:00:05.000Z';
    await knock(deletedAsked, { person_id: asked, created_at: saved });
    await add('user_activity', {
      user_id: user,
      activity: 'update',
      entity: 'person',
      entity_id: asked,
      metadata: JSON.stringify({ source: 'companion', turf_id }),
      created_at: saved,
      ...by,
    });
    await trx.deleteFrom('persons').where('id', '=', asked).execute();

    const placeholder = await door();
    await trx
      .updateTable('tenants')
      .set({ placeholder_household_id: placeholder })
      .where('id', '=', tenant_id)
      .execute();
    await addPerson({ household_id: placeholder, created_at: before });
    await knock(placeholder, {});

    await doNotContact.up(trx);

    const marked = (await rowsOf('households')).filter((h) => h.do_not_contact);
    expect(marked.map((h) => [String(h.id), iso(h.do_not_contact_at), h.do_not_contact_by])).toEqual([
      [refusedDoor, visit, 'Val Unteer'],
      [twoTurfs, visit, 'Val Unteer'],
    ]);
    const people = (await rowsOf('persons')).filter((p) => p.do_not_contact);
    expect(people.map((p) => [String(p.id), p.do_not_contact_channels])).toEqual([
      [resident, null],
      [partly, null],
    ]);
    expect(people.map((p) => String(p.id))).not.toContain(addedLater);

    const set = (id: string, values: Record<string, unknown>): Promise<unknown> =>
      trx.updateTable('households').set(values).where('id', '=', id).execute();
    await refused(() => set(refusedDoor, { do_not_contact: false }), 'chk_households_do_not_contact_details');
    await set(refusedDoor, { do_not_contact: false, do_not_contact_at: null, do_not_contact_by: null });
  });

  it('g: the shift with the latest activity stays open, the others end at their own last activity', async () => {
    await begin('canvass_shifts');
    await oneShift.down(trx);
    const [turf_id, twice, once] = [await addTurf(), await addPerson(), await addPerson()];
    const shift = (volunteer_person_id: string, started_at: string, last_activity_at: string): Promise<string> =>
      add('canvass_shifts', { turf_id, volunteer_person_id, canvasser_name: 'V', started_at, last_activity_at });
    const busy = await shift(twice, '2026-06-01T10:00:00.000Z', '2026-06-01T12:00:00.000Z');
    const idle = await shift(twice, '2026-06-01T10:00:01.000Z', '2026-06-01T10:05:00.000Z');
    const alone = await shift(once, '2026-06-01T10:00:00.000Z', '2026-06-01T10:00:00.000Z');

    await oneShift.up(trx);

    expect((await rowsOf('canvass_shifts')).map((s) => [String(s.id), iso(s.ended_at), s.end_reason])).toEqual([
      [busy, null, null],
      [idle, '2026-06-01T10:05:00.000Z', 'timeout'],
      [alone, null, null],
    ]);
    const again = (): Promise<string> => shift(once, '2026-06-01T11:00:00.000Z', '2026-06-01T11:00:00.000Z');
    await refused(again, 'uq_canvass_shifts_open_volunteer');
    await trx.updateTable('canvass_shifts').set({ ended_at: new Date() }).where('id', '=', alone).execute();
    await again();
  });

  it('h and i: the paid quantity needs its end date, and nothing is known at first', async () => {
    await begin();
    const tenant = trx.selectFrom('tenants').selectAll().where('id', '=', tenant_id);
    expect(await tenant.executeTakeFirstOrThrow()).toMatchObject({
      subscription_paid_quantity: null,
      subscription_paid_until: null,
      duplicates_checked_at: null,
    });

    const set = (values: Record<string, unknown>): Promise<unknown> =>
      trx.updateTable('tenants').set(values).where('id', '=', tenant_id).execute();
    await refused(() => set({ subscription_paid_quantity: 3 }), 'chk_tenants_subscription_paid');
    await refused(
      () => set({ subscription_paid_quantity: 0, subscription_paid_until: new Date() }),
      'chk_tenants_subscription_paid',
    );
    await set({ subscription_paid_quantity: 3, subscription_paid_until: new Date() });
  });

  it('j: a delivered request takes its last change as the time, and keeps it when the volunteer is deleted', async () => {
    // The migration adds a key to persons.
    await begin('delivery_requests', 'persons');
    await deliveredBy.down(trx);
    const changed = '2026-06-03T00:00:00.000Z';
    const request = { campaign_id, household_id, updated_at: changed, createdby_id: user };
    const delivered = await add('delivery_requests', { ...request, status: 'delivered' });
    await add('delivery_requests', { ...request, status: 'declined' });

    await deliveredBy.up(trx);

    const read = async (): Promise<unknown[][]> =>
      (await rowsOf('delivery_requests')).map((r) => [
        iso(r.delivered_at),
        iso(r.updated_at),
        r.delivered_by_person_id,
      ]);
    expect(await read()).toEqual([
      [changed, changed, null],
      [null, changed, null],
    ]);

    const volunteer = await addPerson();
    await trx
      .updateTable('delivery_requests')
      .set({ delivered_by_person_id: volunteer })
      .where('id', '=', delivered)
      .execute();
    await trx.deleteFrom('persons').where('id', '=', volunteer).execute();
    expect((await read())[0]?.[0]).toBe(changed);
    expect((await read())[0]?.[2]).toBeNull();
  });

  it('k: an invited user gets the last name of the profile, and an existing last name stays', async () => {
    await begin('authusers');
    const invite = async (last_name: string | null, profileName: string | null): Promise<string> => {
      const id = rand();
      await add('authusers', {
        id,
        email: `r12-${id}@example.com`,
        password: 'x',
        role: 'user',
        first_name: 'I',
        last_name,
        verified: true,
        updated_at: '2026-06-03T00:00:00.000Z',
        ...by,
      });
      await add('profiles', { auth_id: id, last_name: profileName });
      return id;
    };
    const [missing, blank, own, none] = [
      await invite(null, ' Reyes '),
      await invite('', 'Cho'),
      await invite('Own', 'Other'),
      await invite(null, null),
    ];

    await lastNames.up(trx);

    const users = new Map((await rowsOf('authusers')).map((u) => [String(u.id), u]));
    expect([missing, blank, own, none].map((id) => users.get(id)?.last_name)).toEqual(['Reyes', 'Cho', 'Own', null]);
    expect(iso(users.get(missing)?.updated_at)).toBe('2026-06-03T00:00:00.000Z');
  });
});
