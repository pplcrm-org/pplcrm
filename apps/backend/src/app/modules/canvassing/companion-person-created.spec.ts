import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The automation job queues its own next run; that is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import type { CompanionOpType, IAuthKeyPayload } from '@common';

import { handleProcessDripWorkflows } from '../../jobs/handlers/workflows.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { onDomainEvent } from '../../lib/domain-events';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  enrolledIn,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { connectionsWaitingFor } from '../../lib/test-utils/merge-workspace';
import { hashToken } from '../../lib/token-hash';
import { CanvassingController } from './controller';

useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);

/**
 * E1:EV-04a. A person a volunteer added at the door started no "Person created" automation and was not
 * sent to Zapier. Owner decision 2026-12-23: both happen, once for each new person.
 */
describe('a person added at the door', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const canvassing = new CanvassingController();
  let w: AutomationWorkspace;
  let turfId: string;
  let session: string;
  let residentId: string;
  let onCreated: string;
  let subscriberFails = false;
  let opCount = 0;

  // One more subscriber, whose database error would make the open transaction unusable.
  onDomainEvent('person.created', async (_event, trx) => {
    if (subscriberFails && trx) await sql`SELECT 1 / 0`.execute(trx);
  });

  beforeEach(async () => {
    subscriberFails = false;
    w = await seedAutomationWorkspace();
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    const [volunteerId] = (await addPeople(w, 'Vera')) as [string];
    [residentId] = (await addPeople(w, 'Rosa')) as [string];
    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: w.tenantId, person_id: volunteerId, status: 'approved', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `session-${randomId()}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: volunteer.id,
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
      .execute();
    turfId = randomId();
    await db
      .insertInto('turfs')
      .values({ id: turfId, tenant_id: w.tenantId, campaign_id: w.campaignId, name: 'Maple', status: 'active', ...by })
      .execute();
    await db
      .insertInto('turf_households')
      .values({ tenant_id: w.tenantId, turf_id: turfId, household_id: w.householdId, ...by })
      .execute();
    const auth: IAuthKeyPayload = {
      tenant_id: w.tenantId,
      user_id: w.userId,
      name: 'Sam Staff',
      session_id: 'sess',
      role: 'owner',
    };
    await canvassing.assignTurf(auth, { turf_id: turfId, team_id: null, volunteer_person_id: volunteerId });
    await db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: w.tenantId, event_type: 'person_created', webhook_url: 'https://hooks.example.com/p' })
      .execute();
    onCreated = await addAutomation(w, { trigger_type: 'contact_created' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'companion_ops',
      'companion_sessions',
      'companion_volunteers',
      'turf_knocks',
      'canvass_shifts',
      'turf_assignments',
      'turf_households',
      'turfs',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeWorkspace(w);
  });

  const addDora = (household_id = w.householdId): CompanionOpType => ({
    op_id: `door-person-${w.tenantId}-${++opCount}`,
    type: 'person_create',
    payload: { household_id, name: 'Dora Door' },
  });
  const post = async (op: CompanionOpType) =>
    (await canvassing.postCompanionResultsBySession(session, turfId, [op])).acks[0];

  async function toZapier(event_type = 'person_created'): Promise<Record<string, unknown>[]> {
    const rows: { payload: any }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    return rows.filter((r) => r.payload.event_type === event_type).map((r) => r.payload.data);
  }

  it('starts the "Person created" automations and is sent to Zapier', async () => {
    const ack = await post(addDora());
    expect(ack?.status).toBe('applied');
    expect(await enrolledIn(w, onCreated)).toEqual([ack?.person_id]);
    expect(await toZapier()).toEqual([
      expect.objectContaining({ id: ack?.person_id, first_name: 'Dora', last_name: 'Door' }),
    ]);
  });

  // The tag "Added at door" was given without an announcement, the fault of S3:MAIL-4 in another place.
  it('starts the "Tag added" automations with the door tag, once, and sends the tag to Zapier', async () => {
    await db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: w.tenantId, event_type: 'person_tag_added', webhook_url: 'https://hooks.example.com/t' })
      .execute();
    const onAnyTag = await addAutomation(w, { trigger_type: 'tag_added', trigger_event_id: null });
    const op = addDora();
    const ack = await post(op);
    await post(op);
    expect(await enrolledIn(w, onAnyTag)).toEqual([ack?.person_id]);
    expect(await toZapier('person_tag_added')).toEqual([
      { person_id: ack?.person_id, tag_name: 'added at door', tag_type: 'tag' },
    ]);
  });

  it('has "added at the door" in their history', async () => {
    const ack = await post(addDora());
    const history = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', w.tenantId)
      .where('entity', '=', 'person')
      .where('entity_id', '=', ack?.person_id)
      .execute();
    expect(history.map((row: { metadata: unknown }) => row.metadata)).toEqual([
      expect.objectContaining({ created_at_door: true }),
    ]);
  });

  it('is announced once when the phone sends the same result again', async () => {
    const op = addDora();
    const first = await post(op);
    const again = await post(op);
    expect([again?.status, again?.person_id]).toEqual(['duplicate', first?.person_id]);
    expect(await enrolledIn(w, onCreated)).toEqual([first?.person_id]);
    expect(await toZapier()).toHaveLength(1);
  });

  it('is announced once when the phone sends the same result twice at the same moment', async () => {
    const op = addDora();
    const acks = await Promise.all([post(op), post(op)]);
    expect(acks.map((a) => a?.status).sort()).toEqual(['applied', 'duplicate']);
    expect(await enrolledIn(w, onCreated)).toEqual([acks[0]?.person_id]);
    expect(await toZapier()).toHaveLength(1);
  });

  it('a result about somebody already on file, and a refused result, announce nobody', async () => {
    const about = await post({
      op_id: `door-person-${w.tenantId}-${++opCount}`,
      type: 'person_result',
      payload: { household_id: w.householdId, person_id: residentId, result: 'moved' },
    });
    expect(about?.status).toBe('applied');
    expect((await post(addDora('1')))?.status).toBe('rejected');
    expect(await enrolledIn(w, onCreated)).toEqual([]);
    expect(await toZapier()).toEqual([]);
  });

  it('is kept when an automation cannot be started', async () => {
    subscriberFails = true;
    const ack = await post(addDora());
    expect(ack?.status).toBe('applied');
    const saved = await db
      .selectFrom('persons')
      .select('first_name')
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', ack?.person_id)
      .executeTakeFirst();
    expect(saved).toEqual({ first_name: 'Dora' });
  });

  it('gets no email from the automation, having no address', async () => {
    const welcome = await addAutomation(w, { trigger_type: 'contact_created', steps: [{ kind: 'send_email' }] });
    await post(addDora());
    await handleProcessDripWorkflows(db);
    const runs = await db
      .selectFrom('workflow_runs')
      .select(['status', 'error'])
      .where('tenant_id', '=', w.tenantId)
      .where('workflow_id', '=', welcome)
      .execute();
    expect(runs).toEqual([{ status: 'failed', error: 'This person has no email address, so nothing was sent.' }]);
  });

  // Owner decision 2026-12-23: a person added at a household marked do not contact gets the mark too,
  // because letters, emails and calls are decided by person.
  describe('of a household marked do not contact', () => {
    const markHousehold = (executor: any) =>
      executor
        .updateTable('households')
        .set({ do_not_contact: true, do_not_contact_at: new Date(), do_not_contact_by: 'Vera' })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', w.householdId)
        .execute();
    const marksOf = (personId: string | undefined) =>
      db
        .selectFrom('persons')
        .select(['do_not_contact', 'do_not_contact_channels'])
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', personId)
        .executeTakeFirst();

    it('is marked do not contact on every channel', async () => {
      await markHousehold(db);
      const ack = await post(addDora());
      expect(await marksOf(ack?.person_id)).toEqual({ do_not_contact: true, do_not_contact_channels: null });
    });

    it('is marked when the household is being marked at the same moment', async () => {
      let adding: ReturnType<typeof post> | undefined;
      await db.transaction().execute(async (trx: any) => {
        const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
        await markHousehold(trx);
        adding = post(addDora());
        await vi.waitFor(async () => expect(await connectionsWaitingFor(rows[0]?.pid ?? 0)).toBeGreaterThan(0), 5000);
      });
      expect(await marksOf((await adding)?.person_id)).toEqual({ do_not_contact: true, do_not_contact_channels: null });
    });

    it('is not marked at a household without the mark', async () => {
      const ack = await post(addDora());
      expect(await marksOf(ack?.person_id)).toEqual({ do_not_contact: false, do_not_contact_channels: null });
    });
  });
});
