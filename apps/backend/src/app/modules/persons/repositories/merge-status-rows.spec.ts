import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { PersonsRepo } from './persons.repo';

/**
 * Merging two people who both hold a row for the same event, shift or automation must keep the row in
 * the stronger state, whichever of the two people it belonged to.
 */
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('mergePersons keeps the stronger of two rows for the same thing', () => {
  const repo = new PersonsRepo();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let audit: { createdby_id: string; updatedby_id: string };
  let target: string;
  let source: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();
    audit = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Merge Status Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `merge-status-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .execute();
    target = await addPerson('Target');
    source = await addPerson('Source');
  });

  afterEach(async () => {
    for (const table of [
      'events',
      'volunteer_events',
      'workflows',
      'background_jobs',
      'user_activity',
      'potential_duplicates',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function addPerson(name: string): Promise<string> {
    const row = await repo.add({
      row: {
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: name,
        last_name: 'Merge',
        ...audit,
      },
    } as any);
    return String(row.id);
  }

  async function addEvent(table: 'events' | 'volunteer_events'): Promise<string> {
    const id = rand();
    await db
      .insertInto(table)
      .values({
        id,
        tenant_id: tenantId,
        ...(table === 'events' ? { campaign_id: campaignId } : {}),
        name: 'Picnic',
        slug: `merge-${id}`,
        start_time: new Date('2026-03-01T10:00:00Z'),
        end_time: new Date('2026-03-01T12:00:00Z'),
        ...audit,
      })
      .execute();
    return id;
  }

  async function addRow(table: string, values: object): Promise<string> {
    const id = rand();
    await db
      .insertInto(table)
      .values({ id, tenant_id: tenantId, ...values })
      .execute();
    return id;
  }

  const merge = () => repo.mergePersons({ tenant_id: tenantId, target_id: target, source_id: source, user_id: userId });
  const rowsOf = (table: string): Promise<any[]> =>
    db.selectFrom(table).selectAll().where('tenant_id', '=', tenantId).orderBy('id').execute();

  // D2:12: a reset to Unknown has a time, and an older answer must not come back through a merge.
  describe('support level and voting status', () => {
    const EARLIER = new Date('2026-03-01T10:00:00Z');
    const LATER = new Date('2026-03-02T10:00:00Z');
    type Fact = readonly [value: string | null, at: Date | null];

    const addFact = (person: string, [value, at]: Fact) =>
      addRow('campaign_person_facts', {
        campaign_id: campaignId,
        person_id: person,
        support_level: value,
        support_source: 'manual',
        support_recorded_at: at,
        voting_status: value == null ? null : 'will_vote',
        voting_source: 'manual',
        voting_recorded_at: at,
        ...audit,
      });

    it.each<[string, Fact, Fact, Fact]>([
      ['an older answer does not replace a later Unknown', [null, LATER], ['strong', EARLIER], [null, LATER]],
      ['an answer given after the Unknown is taken over', [null, EARLIER], ['strong', LATER], ['strong', LATER]],
      ['an answer is taken over when nobody was asked', [null, null], ['strong', EARLIER], ['strong', EARLIER]],
      ['the time of a later Unknown is taken over', [null, null], [null, LATER], [null, LATER]],
      ['the later of two Unknowns counts', [null, LATER], [null, EARLIER], [null, LATER]],
      ['the kept person’s own answer stays', ['against', EARLIER], [null, LATER], ['against', EARLIER]],
    ])('%s', async (_name, targetFact, sourceFact, [value, at]) => {
      await addFact(target, targetFact);
      await addFact(source, sourceFact);
      await merge();
      expect(await rowsOf('campaign_person_facts')).toEqual([
        expect.objectContaining({
          person_id: target,
          support_level: value,
          support_recorded_at: at,
          voting_status: value == null ? null : 'will_vote',
          voting_recorded_at: at,
        }),
      ]);
    });
  });

  describe('event registrations', () => {
    it.each([
      ['cancelled', 'registered', 'registered'],
      ['registered', 'cancelled', 'registered'],
      ['no_show', 'registered', 'registered'],
      ['registered', 'attended', 'attended'],
      ['cancelled', 'attended', 'attended'],
      ['cancelled', 'cancelled', 'cancelled'],
    ])('kept person %s + removed person %s -> %s', async (targetStatus, sourceStatus, expected) => {
      const eventId = await addEvent('events');
      await addRow('event_registrations', { event_id: eventId, person_id: target, status: targetStatus, ...audit });
      await addRow('event_registrations', { event_id: eventId, person_id: source, status: sourceStatus, ...audit });
      await merge();
      const rows = await rowsOf('event_registrations');
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe(expected);
      expect(String(rows[0].person_id)).toBe(target);
    });

    it('keeps the check-in, ticket and both notes of an attended registration', async () => {
      const eventId = await addEvent('events');
      const ticketId = await addRow('event_ticket_types', { event_id: eventId, name: 'Member', ...audit });
      const checkedInAt = new Date('2026-03-01T10:05:00Z');
      await addRow('event_registrations', {
        event_id: eventId,
        person_id: target,
        status: 'registered',
        ticket_type_id: ticketId,
        notes: 'Vegetarian',
        ...audit,
      });
      const attendedId = await addRow('event_registrations', {
        event_id: eventId,
        person_id: source,
        status: 'attended',
        checked_in_at: checkedInAt,
        notes: 'Needs parking',
        ...audit,
      });
      await merge();
      const [row] = await rowsOf('event_registrations');
      expect(String(row.id)).toBe(attendedId);
      expect(row.status).toBe('attended');
      expect(new Date(row.checked_in_at)).toEqual(checkedInAt);
      expect(String(row.ticket_type_id)).toBe(ticketId);
      expect(row.notes).toBe('Needs parking\n\nVegetarian');
    });

    it('does not move a check-in from a cancelled registration onto a live one', async () => {
      const eventId = await addEvent('events');
      await addRow('event_registrations', { event_id: eventId, person_id: target, status: 'registered', ...audit });
      await addRow('event_registrations', {
        event_id: eventId,
        person_id: source,
        status: 'cancelled',
        checked_in_at: new Date('2026-03-01T10:05:00Z'),
        ...audit,
      });
      await merge();
      const [row] = await rowsOf('event_registrations');
      expect(row).toMatchObject({ status: 'registered', checked_in_at: null });
    });
  });

  describe('volunteer shifts', () => {
    it.each([
      ['cancelled', 'signed_up', 'signed_up'],
      ['signed_up', 'cancelled', 'signed_up'],
      ['no_show', 'signed_up', 'signed_up'],
      ['signed_up', 'attended', 'attended'],
    ])('kept person %s + removed person %s -> %s', async (targetStatus, sourceStatus, expected) => {
      const eventId = await addEvent('volunteer_events');
      await addRow('volunteer_shifts', { event_id: eventId, person_id: target, status: targetStatus, ...audit });
      await addRow('volunteer_shifts', { event_id: eventId, person_id: source, status: sourceStatus, ...audit });
      await merge();
      const rows = await rowsOf('volunteer_shifts');
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe(expected);
      expect(String(rows[0].person_id)).toBe(target);
    });

    it('keeps the larger number of hours and both notes', async () => {
      const eventId = await addEvent('volunteer_events');
      await addRow('volunteer_shifts', {
        event_id: eventId,
        person_id: target,
        status: 'attended',
        hours_worked: 2,
        notes: 'Same note',
        ...audit,
      });
      await addRow('volunteer_shifts', {
        event_id: eventId,
        person_id: source,
        status: 'attended',
        hours_worked: 3.5,
        notes: 'Same note ',
        ...audit,
      });
      await merge();
      const [row] = await rowsOf('volunteer_shifts');
      expect(Number(row.hours_worked)).toBe(3.5);
      expect(row.notes).toBe('Same note');
    });
  });

  describe('automation enrollments', () => {
    const enroll = (workflowId: string, personId: string, status: string, step: number) =>
      addRow('workflow_enrollments', {
        workflow_id: workflowId,
        person_id: personId,
        status,
        current_step_number: step,
        next_run_at: status === 'active' ? new Date() : null,
      });
    const addWorkflow = () =>
      addRow('workflows', { name: 'Welcome', trigger_type: 'contact_created', status: 'active', ...audit });

    it('keeps an active enrollment when the kept person only has a cancelled one', async () => {
      const workflowId = await addWorkflow();
      await enroll(workflowId, target, 'cancelled', 1);
      const activeId = await enroll(workflowId, source, 'active', 2);
      await merge();
      const active = (await rowsOf('workflow_enrollments')).filter((row) => row.status === 'active');
      expect(active.map((row) => String(row.id))).toEqual([activeId]);
      expect(String(active[0].person_id)).toBe(target);
    });

    it('keeps the one furthest along when both are active, and cancels the other', async () => {
      const workflowId = await addWorkflow();
      const behindId = await enroll(workflowId, target, 'active', 1);
      const aheadId = await enroll(workflowId, source, 'active', 3);
      await merge();
      const rows = await rowsOf('workflow_enrollments');
      const statusOf = (id: string) => rows.find((row) => String(row.id) === id)?.status;
      expect(statusOf(aheadId)).toBe('active');
      expect(statusOf(behindId)).toBe('cancelled');
      expect(rows.every((row) => String(row.person_id) === target)).toBe(true);
    });
  });
});
