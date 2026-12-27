import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { PersonsRepo } from './persons.repo';

/**
 * Merging two people deletes the source row. Anything still pointing at it either gets
 * nulled by the database (the `ON DELETE SET NULL` foreign keys), gets deleted with it
 * (`ON DELETE CASCADE`), or — for the columns that name a person but carry no foreign
 * key at all — silently keeps an id that no longer exists. `mergePersons` has to move
 * every one of those to the surviving person, and the last test in this file is the
 * tripwire that notices when a new column shows up and nobody did.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Seed {
  tenantId: string;
  userId: string;
  campaignId: string;
  householdId: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function createSeed(db: any): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();

  await db.insertInto('tenants').values({ id: tenantId, name: 'Merge Refs Tenant' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `merge-refs-${userId}@example.com`,
      password: 'password',
      first_name: 'Merge',
      last_name: 'Refs',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Merge Refs Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  return { tenantId, userId, campaignId, householdId };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function cleanTenant(db: any, tenantId: string): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  for (const table of [
    'companion_approval_tokens',
    'stall_review_entries',
    'stall_links',
    'web_forms',
    'campaign_join_codes',
    'companion_sessions',
    'companion_volunteers',
    'canvass_location_pings',
    'canvass_shifts',
    'turf_segment_claims',
    'turf_assignments',
    'turfs',
    'workflow_runs',
    'workflows',
    'tasks',
    'donation_receipt_items',
    'donation_receipts',
    'donor_portal_links',
    'donations',
    'map_teams_persons',
    'teams',
    'potential_duplicates',
    'persons',
    'households',
    'campaigns',
    'sessions',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('mergePersons re-points everything that names the source person', () => {
  const repo = new PersonsRepo();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = (BaseRepository as any)._db;
  let seed: Seed;

  const addPerson = async (firstName: string): Promise<{ id: string }> =>
    repo.add({
      row: {
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: seed.householdId,
        first_name: firstName,
        last_name: 'Duplicate',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      },
    });

  // companion_volunteers, companion_sessions, workflow_runs and turf_segment_claims all
  // declare `id` as GENERATED ALWAYS AS IDENTITY, so the database has to hand out the id.
  const addVolunteer = async (personId: string, status: string): Promise<string> => {
    const row = await db
      .insertInto('companion_volunteers')
      .values({
        tenant_id: seed.tenantId,
        person_id: personId,
        status,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const addSession = async (volunteerId: string): Promise<string> => {
    const row = await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: seed.tenantId,
        volunteer_id: volunteerId,
        token_hash: `session-${volunteerId}-${rand()}`,
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const addTurf = async (): Promise<string> => {
    const id = rand();
    await db
      .insertInto('turfs')
      .values({
        id,
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        name: `Turf ${id}`,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
    return id;
  };

  const addAssignment = async (turfId: string, personId: string, status: string): Promise<string> => {
    const id = rand();
    await db
      .insertInto('turf_assignments')
      .values({
        id,
        tenant_id: seed.tenantId,
        turf_id: turfId,
        volunteer_person_id: personId,
        token_hash: `hash-${id}`,
        status,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
    return id;
  };

  beforeEach(async () => {
    seed = await createSeed(db);
  });

  afterEach(async () => {
    await cleanTenant(db, seed.tenantId);
  });

  const connect = (from: string, to: string, relation_type: string, is_mutual: boolean): Promise<unknown> =>
    db
      .insertInto('person_connections')
      .values({
        tenant_id: seed.tenantId,
        from_person_id: from,
        to_person_id: to,
        relation_type,
        is_mutual,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
  /** Every connection of the workspace, as "from relation to". */
  const connections = async (): Promise<string[]> => {
    const rows: { from_person_id: string; to_person_id: string; relation_type: string }[] = await db
      .selectFrom('person_connections')
      .select(['from_person_id', 'to_person_id', 'relation_type'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    return rows.map((c) => `${c.from_person_id} ${c.relation_type} ${c.to_person_id}`).sort();
  };

  // A connection may not join a person to themselves and may exist once only, so without these deletes the
  // database refuses the merge.
  it.each(['from the kept person', 'from the removed person'])(
    'drops the connection between the two merged people, entered %s, and keeps their others',
    async (direction) => {
      const target = await addPerson('Kept');
      const source = await addPerson('Merged');
      const friend = await addPerson('Friend');
      const [from, to] = direction === 'from the kept person' ? [target, source] : [source, target];
      await connect(from.id, to.id, 'family_member', false);
      await connect(source.id, friend.id, 'colleague', false);

      await repo.mergePersons({
        tenant_id: seed.tenantId,
        target_id: target.id,
        source_id: source.id,
        user_id: seed.userId,
      });

      expect(await connections()).toEqual([`${target.id} colleague ${friend.id}`]);
    },
  );

  it('keeps one copy of a connection that both people have to the same third person, in each direction', async () => {
    const target = await addPerson('Kept');
    const source = await addPerson('Merged');
    const friend = await addPerson('Friend');
    for (const person of [target, source]) {
      await connect(person.id, friend.id, 'referred_to', false);
      await connect(friend.id, person.id, 'colleague', false);
    }
    // The same two people, another relation: not a repeat, so it moves.
    await connect(source.id, friend.id, 'close_friend', false);

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    expect(await connections()).toEqual(
      [
        `${target.id} referred_to ${friend.id}`,
        `${target.id} close_friend ${friend.id}`,
        `${friend.id} colleague ${target.id}`,
      ].sort(),
    );
  });

  it('puts the kept person on every team of the removed person, once each', async () => {
    const target = await addPerson('Kept');
    const source = await addPerson('Merged');
    const teammate = await addPerson('Teammate');
    const audit = { tenant_id: seed.tenantId, createdby_id: seed.userId, updatedby_id: seed.userId };
    const [shared, onlySource] = [rand(), rand()];
    for (const id of [shared, onlySource]) {
      await db
        .insertInto('teams')
        .values({ ...audit, id, name: `Team ${id}` })
        .execute();
    }
    const members: [string, string][] = [
      [shared, target.id],
      [shared, source.id],
      [onlySource, source.id],
      [onlySource, teammate.id],
    ];
    for (const [team_id, person_id] of members) {
      await db
        .insertInto('map_teams_persons')
        .values({ ...audit, team_id, person_id })
        .execute();
    }

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const rows: { team_id: string; person_id: string }[] = await db
      .selectFrom('map_teams_persons')
      .select(['team_id', 'person_id'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    expect(rows.map((row) => `${row.team_id} ${row.person_id}`).sort()).toEqual(
      [`${shared} ${target.id}`, `${onlySource} ${target.id}`, `${onlySource} ${teammate.id}`].sort(),
    );
  });

  // Each duplicate can have the same spouse, entered once from the duplicate and once from the spouse.
  it('keeps one mutual connection when both people had it, entered from opposite sides', async () => {
    const target = await addPerson('Kept');
    const source = await addPerson('Merged');
    const spouse = await addPerson('Spouse');
    await connect(target.id, spouse.id, 'spouse', true);
    await connect(spouse.id, source.id, 'spouse', true);
    await connect(target.id, spouse.id, 'referred_to', false);
    await connect(spouse.id, source.id, 'referred_to', false);

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const left: { from_person_id: string; relation_type: string }[] = await db
      .selectFrom('person_connections')
      .select(['from_person_id', 'relation_type'])
      .where('tenant_id', '=', seed.tenantId)
      .orderBy('id')
      .execute();
    expect(left.map((c) => [String(c.from_person_id), c.relation_type])).toEqual([
      [String(target.id), 'spouse'],
      [String(target.id), 'referred_to'],
      [String(spouse.id), 'referred_to'],
    ]);
  });

  it('moves the source person tasks to the target instead of leaving them with no person', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');

    const taskId = rand();
    await db
      .insertInto('tasks')
      .values({
        id: taskId,
        tenant_id: seed.tenantId,
        name: 'Call about the yard sign',
        person_id: source.id,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const task = await db
      .selectFrom('tasks')
      .select(['person_id'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', taskId)
      .executeTakeFirst();

    expect(task).toBeDefined();
    expect(task.person_id).not.toBeNull();
    expect(String(task.person_id)).toBe(String(target.id));
  });

  // D1:F10
  it('keeps the name of the volunteer who handed a sign over', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const request = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        household_id: seed.householdId,
        source: 'canvass',
        status: 'delivered',
        delivered_at: new Date(),
        delivered_by_person_id: source.id,
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const { delivered_by_person_id } = await db
      .selectFrom('delivery_requests')
      .select('delivered_by_person_id')
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', request.id)
      .executeTakeFirstOrThrow();
    expect(String(delivered_by_person_id)).toBe(String(target.id));
    await db.deleteFrom('delivery_requests').where('tenant_id', '=', seed.tenantId).execute();
  });

  it('re-points official receipts and cancels the source’s live statement (unique per donor-year)', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const year = new Date().getFullYear();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const addReceipt = async (personId: string, kind: string, serial: number | null): Promise<string> => {
      const row = await db
        .insertInto('donation_receipts')
        .values({
          tenant_id: seed.tenantId,
          kind,
          regime: 'cra_charity',
          year,
          serial,
          receipt_number: serial == null ? null : `M-${year}-${String(serial).padStart(5, '0')}`,
          status: 'issued',
          person_id: personId,
          donor_name: 'Merge Donor',
          amount_cents: 1000,
          advantage_cents: 0,
          eligible_cents: 1000,
          issuer_snapshot: JSON.stringify({}),
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };

    const officialId = await addReceipt(source.id, 'per_gift', 1);
    const sourceStatementId = await addReceipt(source.id, 'statement', null);
    const targetStatementId = await addReceipt(target.id, 'statement', null); // would collide on a plain re-point

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const rows = await db
      .selectFrom('donation_receipts')
      .select(['id', 'person_id', 'status', 'cancelled_reason'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const byId = new Map(rows.map((r: any) => [String(r.id), r]));

    // The official receipt follows the surviving donor; its printed snapshot is untouched.
    expect(String((byId.get(officialId) as any).person_id)).toBe(String(target.id));
    expect((byId.get(officialId) as any).status).toBe('issued');
    // The source's statement is cancelled (a merged donor's statement is wrong anyway) and
    // re-pointed without tripping the one-live-statement-per-donor-year index.
    expect((byId.get(sourceStatementId) as any).status).toBe('cancelled');
    expect((byId.get(sourceStatementId) as any).cancelled_reason).toContain('merged');
    expect(String((byId.get(sourceStatementId) as any).person_id)).toBe(String(target.id));
    // The target's own statement lists only the target's gifts, and the year-end run skips a donor who
    // still has one, so it is cancelled too (D3:money-2). merged-donor-summary.spec.ts covers the years.
    expect((byId.get(targetStatementId) as any).status).toBe('cancelled');
  });

  it('re-points giving-portal links so a merged donor’s emailed links keep working', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');

    // Two live links (several coexist on purpose — one per emailed document). The composite
    // person FK is ON DELETE CASCADE, so an unhandled merge would silently kill them both.
    for (let i = 0; i < 2; i++) {
      await db
        .insertInto('donor_portal_links')
        .values({
          tenant_id: seed.tenantId,
          person_id: source.id,
          token_hash: `merge-link-${rand()}`,
          expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        })
        .execute();
    }

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const links = await db
      .selectFrom('donor_portal_links')
      .select(['person_id'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(String(link.person_id)).toBe(String(target.id));
    }
  });

  it('keeps which volunteer’s tablet sent a sign-up sheet entry, on the response and on an entry waiting for staff', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const signer = await addPerson('Signer');
    const audit = { createdby_id: seed.userId, updatedby_id: seed.userId };

    const form = await db
      .insertInto('web_forms')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        name: 'Market sign-up',
        status: 'published',
        form_type: 'standard',
        slug: `market-${rand()}`,
        send_confirmation: false,
        send_alert: false,
        ...audit,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const code = await db
      .insertInto('campaign_join_codes')
      .values({
        tenant_id: seed.tenantId,
        campaign_id: seed.campaignId,
        code: rand().slice(0, 8).toUpperCase(),
        status: 'active',
        max_uses: 25,
        ...audit,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const link = await db
      .insertInto('stall_links')
      .values({ tenant_id: seed.tenantId, form_id: form.id, join_code_id: code.id, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    const submittedAt = new Date('2026-06-06T10:00:00Z');
    await db
      .insertInto('form_submissions')
      .values({
        tenant_id: seed.tenantId,
        form_id: form.id,
        person_id: signer.id,
        answers: JSON.stringify({ email: 'signer@example.com' }),
        source: 'stall',
        submitted_at: submittedAt,
        stall_link_id: link.id,
        volunteer_person_id: source.id,
      })
      .execute();
    await db
      .insertInto('stall_review_entries')
      .values({
        tenant_id: seed.tenantId,
        stall_link_id: link.id,
        form_id: form.id,
        op_id: `op-${rand()}`,
        answers: JSON.stringify({ email: 'other@example' }),
        submitted_at: submittedAt,
        reason_code: 'rejected',
        reason: 'Enter a complete email address.',
        volunteer_person_id: source.id,
      })
      .execute();

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    for (const table of ['form_submissions', 'stall_review_entries']) {
      const row = await db
        .selectFrom(table)
        .select(['volunteer_person_id'])
        .where('tenant_id', '=', seed.tenantId)
        .where('form_id', '=', form.id)
        .executeTakeFirstOrThrow();
      expect(String(row.volunteer_person_id)).toBe(String(target.id));
    }
  });

  it('moves workflow run history and street claims, which no foreign key would have protected', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');

    const workflowId = rand();
    await db
      .insertInto('workflows')
      .values({
        id: workflowId,
        tenant_id: seed.tenantId,
        name: 'Welcome sequence',
        trigger_type: 'manual',
        createdby_id: seed.userId,
        updatedby_id: seed.userId,
      })
      .execute();
    const run = await db
      .insertInto('workflow_runs')
      .values({
        tenant_id: seed.tenantId,
        workflow_id: workflowId,
        person_id: source.id,
        status: 'success',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const runId = String(run.id);

    const turfId = await addTurf();
    const assignmentId = await addAssignment(turfId, source.id, 'active');
    const claim = await db
      .insertInto('turf_segment_claims')
      .values({
        tenant_id: seed.tenantId,
        turf_id: turfId,
        assignment_id: assignmentId,
        volunteer_person_id: source.id,
        street_key: 'scott blvd',
        street_label: 'Scott Blvd',
        canvasser_name: 'Source Duplicate',
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const claimId = String(claim.id);

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const mergedRun = await db
      .selectFrom('workflow_runs')
      .select(['person_id'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', runId)
      .executeTakeFirst();
    expect(String(mergedRun.person_id)).toBe(String(target.id));

    const mergedClaim = await db
      .selectFrom('turf_segment_claims')
      .select(['volunteer_person_id'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', claimId)
      .executeTakeFirst();
    expect(String(mergedClaim.volunteer_person_id)).toBe(String(target.id));

    const assignment = await db
      .selectFrom('turf_assignments')
      .select(['volunteer_person_id', 'status'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', assignmentId)
      .executeTakeFirst();
    expect(String(assignment.volunteer_person_id)).toBe(String(target.id));
    expect(assignment.status).toBe('active');
  });

  it('keeps walked-shift history (and today’s pings) when the walker is merged away', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const turfId = await addTurf();

    // Both CASCADE-delete with the person, so an unhandled merge would silently erase the
    // shift record the field report and the Live tab read.
    const shift = await db
      .insertInto('canvass_shifts')
      .values({
        tenant_id: seed.tenantId,
        turf_id: turfId,
        volunteer_person_id: source.id,
        canvasser_name: 'Source Duplicate',
        ended_at: new Date(),
        end_reason: 'finished',
        distance_walked_m: 1200,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const shiftId = String(shift.id);
    await db
      .insertInto('canvass_location_pings')
      .values({
        tenant_id: seed.tenantId,
        shift_id: shiftId,
        turf_id: turfId,
        volunteer_person_id: source.id,
        lat: 45.42,
        lng: -75.69,
      })
      .execute();

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const mergedShift = await db
      .selectFrom('canvass_shifts')
      .select(['volunteer_person_id', 'distance_walked_m'])
      .where('tenant_id', '=', seed.tenantId)
      .where('id', '=', shiftId)
      .executeTakeFirst();
    expect(String(mergedShift.volunteer_person_id)).toBe(String(target.id));
    expect(Number(mergedShift.distance_walked_m)).toBe(1200);

    const mergedPing = await db
      .selectFrom('canvass_location_pings')
      .select(['volunteer_person_id'])
      .where('tenant_id', '=', seed.tenantId)
      .where('shift_id', '=', shiftId)
      .executeTakeFirst();
    expect(String(mergedPing.volunteer_person_id)).toBe(String(target.id));
  });

  // D1: uq_canvass_shifts_open_volunteer allows one open shift per person.
  it.each([
    ['the removed person', true],
    ['the kept person', false],
  ])('closes the older of two open shifts when %s canvassed last', async (_name, sourceIsNewer) => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const turfId = await addTurf();
    const EARLIER = new Date('2026-05-01T17:00:00Z');
    const LATER = new Date('2026-05-01T18:00:00Z');
    const openShift = async (volunteer_person_id: string, last_activity_at: Date): Promise<string> => {
      const row = await db
        .insertInto('canvass_shifts')
        .values({
          tenant_id: seed.tenantId,
          turf_id: turfId,
          volunteer_person_id,
          canvasser_name: 'Canvasser',
          started_at: new Date('2026-05-01T16:00:00Z'),
          last_activity_at,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const newer = await openShift(sourceIsNewer ? source.id : target.id, LATER);
    const older = await openShift(sourceIsNewer ? target.id : source.id, EARLIER);

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const shifts = await db
      .selectFrom('canvass_shifts')
      .select(['id', 'volunteer_person_id', 'ended_at', 'end_reason'])
      .where('tenant_id', '=', seed.tenantId)
      .orderBy('last_activity_at')
      .execute();
    expect(shifts).toEqual([
      { id: older, volunteer_person_id: String(target.id), ended_at: EARLIER, end_reason: 'timeout' },
      { id: newer, volunteer_person_id: String(target.id), ended_at: null, end_reason: null },
    ]);
  });

  it('moves the companion volunteer row when only the source person is a volunteer', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const volunteerId = await addVolunteer(source.id, 'approved');
    await addSession(volunteerId);

    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const rows = await db
      .selectFrom('companion_volunteers')
      .select(['id', 'person_id', 'status'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();

    expect(rows).toHaveLength(1);
    expect(String(rows[0].id)).toBe(String(volunteerId));
    expect(String(rows[0].person_id)).toBe(String(target.id));
    expect(rows[0].status).toBe('approved');

    // The row moved rather than being recreated, so the volunteer's verified device
    // still resolves and they are not asked for a code again.
    const sessions = await db
      .selectFrom('companion_sessions')
      .select(['volunteer_id'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    expect(sessions).toHaveLength(1);
    expect(String(sessions[0].volunteer_id)).toBe(String(volunteerId));
  });

  // What the merge confirmation dialog asks before it opens, so it can warn about losing
  // companion access only on the merges where that actually happens.
  describe('getCompanionVolunteerStatuses', () => {
    it('reports the status of each person who holds a volunteer row', async () => {
      const target = await addPerson('Target');
      const source = await addPerson('Source');
      await addVolunteer(target.id, 'invited');
      await addVolunteer(source.id, 'approved');

      const statuses = await repo.getCompanionVolunteerStatuses(seed.tenantId, [target.id, source.id]);

      expect(statuses.get(target.id)).toBe('invited');
      expect(statuses.get(source.id)).toBe('approved');
    });

    it('omits a person who has no volunteer row, so the dialog stays quiet', async () => {
      const target = await addPerson('Target');
      const source = await addPerson('Source');
      await addVolunteer(source.id, 'approved');

      const statuses = await repo.getCompanionVolunteerStatuses(seed.tenantId, [target.id, source.id]);

      expect(statuses.has(target.id)).toBe(false);
      expect(statuses.get(source.id)).toBe('approved');
    });

    it('does not read another tenant’s volunteer rows', async () => {
      const source = await addPerson('Source');
      await addVolunteer(source.id, 'approved');

      const statuses = await repo.getCompanionVolunteerStatuses(rand(), [source.id]);

      expect(statuses.size).toBe(0);
    });
  });

  it('keeps exactly one companion volunteer row, the target one, when both people are volunteers', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    // The target is the more restrictive of the two: a merge must not turn an invitation
    // that was never approved into approved companion access.
    const targetVolunteerId = await addVolunteer(target.id, 'invited');
    const sourceVolunteerId = await addVolunteer(source.id, 'approved');
    await addSession(sourceVolunteerId);

    // Without the collision handling this throws on uq_companion_volunteers_person.
    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const rows = await db
      .selectFrom('companion_volunteers')
      .select(['id', 'person_id', 'status'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();

    expect(rows).toHaveLength(1);
    expect(String(rows[0].id)).toBe(String(targetVolunteerId));
    expect(String(rows[0].person_id)).toBe(String(target.id));
    expect(rows[0].status).toBe('invited');

    // Nothing is left naming the volunteer row that was dropped.
    const sessions = await db
      .selectFrom('companion_sessions')
      .select(['id'])
      .where('tenant_id', '=', seed.tenantId)
      .execute();
    expect(sessions).toHaveLength(0);
  });

  it('revokes rather than duplicates the source turf assignment when both walk the same turf', async () => {
    const target = await addPerson('Target');
    const source = await addPerson('Source');
    const sharedTurf = await addTurf();
    const otherTurf = await addTurf();

    const targetAssignment = await addAssignment(sharedTurf, target.id, 'active');
    const sourceCollidingAssignment = await addAssignment(sharedTurf, source.id, 'active');
    const sourceOtherAssignment = await addAssignment(otherTurf, source.id, 'active');

    // Without the collision handling this throws on uq_turf_assignments_active_volunteer.
    await repo.mergePersons({
      tenant_id: seed.tenantId,
      target_id: target.id,
      source_id: source.id,
      user_id: seed.userId,
    });

    const byId = new Map<string, { volunteer_person_id: string; status: string }>(
      (
        await db
          .selectFrom('turf_assignments')
          .select(['id', 'volunteer_person_id', 'status'])
          .where('tenant_id', '=', seed.tenantId)
          .execute()
      ).map((r: { id: string; volunteer_person_id: string; status: string }) => [String(r.id), r]),
    );

    expect(byId.get(String(targetAssignment))?.status).toBe('active');
    // The duplicate is kept as history, not deleted, and is no longer active.
    expect(byId.get(String(sourceCollidingAssignment))?.status).toBe('revoked');
    expect(String(byId.get(String(sourceCollidingAssignment))?.volunteer_person_id)).toBe(String(target.id));
    // The non-colliding one stays live under the surviving person.
    expect(byId.get(String(sourceOtherAssignment))?.status).toBe('active');
    expect(String(byId.get(String(sourceOtherAssignment))?.volunteer_person_id)).toBe(String(target.id));
  });

  /**
   * Columns deliberately left alone by the merge. Each needs a reason, because the
   * default answer for a column that names a person is "re-point it".
   */
  const NOT_RE_POINTED: Record<string, string> = {
    'email_opt_outs.person_id':
      'The merge writes the opt-out for the kept person instead (EmailOptOutsRepo.combine), under every ' +
      'address the two had. The rows of the merged-away person keep the address and lose the person ' +
      '(ON DELETE SET NULL).',
    'potential_duplicates.person_id':
      'Duplicate-detection scratch data, ON DELETE CASCADE on purpose. The groups are ' +
      'recomputed by DuplicateMaintenanceService after the merge, so carrying stale rows ' +
      'across would be worse than losing them.',
    'receipt_statement_runs.cursor_person_id':
      'A keyset resume position for the year-end statement batch, not a reference to a ' +
      'person’s data. Ids are monotonic, so `person_id > cursor` still resumes correctly ' +
      'when the cursor id was merged away — the missing id simply never matches.',
  };

  describe('the household the merged-away person leaves empty', () => {
    /** Merges a person living alone in a new household; returns that household's id. */
    async function mergeAwayFromOwnHousehold(prepare?: (householdId: string) => Promise<void>): Promise<string> {
      const householdId = rand();
      await db
        .insertInto('households')
        .values({
          id: householdId,
          tenant_id: seed.tenantId,
          campaign_id: seed.campaignId,
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();
      const target = await addPerson('Target');
      const source = await addPerson('Source');
      await db
        .updateTable('persons')
        .set({ household_id: householdId })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', source.id)
        .execute();
      await prepare?.(householdId);
      await repo.mergePersons({
        tenant_id: seed.tenantId,
        target_id: target.id,
        source_id: source.id,
        user_id: seed.userId,
      });
      return householdId;
    }

    async function householdExists(id: string): Promise<boolean> {
      const row = await db
        .selectFrom('households')
        .select('id')
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', id)
        .executeTakeFirst();
      return row != null;
    }

    it('is deleted when nothing else refers to it', async () => {
      expect(await householdExists(await mergeAwayFromOwnHousehold())).toBe(false);
    });

    it('is kept when it is the workspace placeholder, which stays linked to the workspace', async () => {
      const id = await mergeAwayFromOwnHousehold(async (householdId) => {
        await db
          .updateTable('tenants')
          .set({ placeholder_household_id: householdId })
          .where('id', '=', seed.tenantId)
          .execute();
      });
      expect(await householdExists(id)).toBe(true);
      const tenant = await db
        .selectFrom('tenants')
        .select('placeholder_household_id')
        .where('id', '=', seed.tenantId)
        .executeTakeFirstOrThrow();
      expect(String(tenant.placeholder_household_id)).toBe(id);
    });

    it('is kept, with its delivery request, when the address is owed a yard sign', async () => {
      const id = await mergeAwayFromOwnHousehold(async (householdId) => {
        await db
          .insertInto('delivery_requests')
          .values({
            tenant_id: seed.tenantId,
            campaign_id: seed.campaignId,
            household_id: householdId,
            source: 'manual',
            status: 'approved',
            createdby_id: seed.userId,
            updatedby_id: seed.userId,
          })
          .execute();
      });
      expect(await householdExists(id)).toBe(true);
      const requests = await db
        .selectFrom('delivery_requests')
        .select('household_id')
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(requests.map((r: { household_id: unknown }) => String(r.household_id))).toEqual([id]);
      await db.deleteFrom('delivery_requests').where('tenant_id', '=', seed.tenantId).execute();
    });

    it('is kept when the address is do-not-contact', async () => {
      const id = await mergeAwayFromOwnHousehold(async (householdId) => {
        await db
          .updateTable('households')
          .set({ do_not_contact: true, do_not_contact_by: 'Sam' })
          .where('tenant_id', '=', seed.tenantId)
          .where('id', '=', householdId)
          .execute();
      });
      expect(await householdExists(id)).toBe(true);
    });

    it('is kept, in its turf, when it is a door in one', async () => {
      const turfId = await addTurf();
      const id = await mergeAwayFromOwnHousehold(async (householdId) => {
        await db
          .insertInto('turf_households')
          .values({
            tenant_id: seed.tenantId,
            turf_id: turfId,
            household_id: householdId,
            createdby_id: seed.userId,
            updatedby_id: seed.userId,
          })
          .execute();
      });
      expect(await householdExists(id)).toBe(true);
      const doors = await db
        .selectFrom('turf_households')
        .select('household_id')
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(doors.map((d: { household_id: unknown }) => String(d.household_id))).toEqual([id]);
    });
  });

  describe('the address of the merged person', () => {
    async function addHousehold(address: Record<string, string> = {}): Promise<string> {
      const id = rand();
      await db
        .insertInto('households')
        .values({
          id,
          tenant_id: seed.tenantId,
          campaign_id: seed.campaignId,
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
          ...address,
        })
        .execute();
      return id;
    }

    async function addPersonAt(firstName: string, householdId: string): Promise<string> {
      const person = await addPerson(firstName);
      await db
        .updateTable('persons')
        .set({ household_id: householdId })
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', person.id)
        .execute();
      return String(person.id);
    }

    async function householdOf(personId: string): Promise<string> {
      const row = await db
        .selectFrom('persons')
        .select('household_id')
        .where('tenant_id', '=', seed.tenantId)
        .where('id', '=', personId)
        .executeTakeFirstOrThrow();
      return String(row.household_id);
    }

    async function existingHouseholds(): Promise<string[]> {
      const rows = await db.selectFrom('households').select('id').where('tenant_id', '=', seed.tenantId).execute();
      return rows.map((row: { id: unknown }) => String(row.id));
    }

    /** Merges a person living at `sourceAt` into one living at `targetAt`; returns the kept id. */
    async function merge(targetAt: string, sourceAt: string): Promise<string> {
      const target = await addPersonAt('Target', targetAt);
      const source = await addPersonAt('Source', sourceAt);
      await repo.mergePersons({
        tenant_id: seed.tenantId,
        target_id: target,
        source_id: source,
        user_id: seed.userId,
      });
      return target;
    }

    const ELM = { street_num: '10', street1: 'Elm St' };
    const OAK = { street_num: '22', street1: 'Oak Ave' };
    let placeholder: string;

    beforeEach(async () => {
      placeholder = await addHousehold();
      await db
        .updateTable('tenants')
        .set({ placeholder_household_id: placeholder })
        .where('id', '=', seed.tenantId)
        .execute();
    });

    it('comes from the removed record, with its tags, when the kept record is in the placeholder', async () => {
      const elm = await addHousehold(ELM);
      const tagId = rand();
      const by = { tenant_id: seed.tenantId, createdby_id: seed.userId, updatedby_id: seed.userId };
      await db
        .insertInto('tags')
        .values({ ...by, id: tagId, name: 'corner lot' })
        .execute();
      await db
        .insertInto('map_households_tags')
        .values({ ...by, household_id: elm, tag_id: tagId })
        .execute();

      const kept = await merge(placeholder, elm);

      expect(await householdOf(kept)).toBe(elm);
      const tags = await db
        .selectFrom('map_households_tags')
        .select('household_id')
        .where('tenant_id', '=', seed.tenantId)
        .execute();
      expect(tags).toHaveLength(1);
      await db.deleteFrom('map_households_tags').where('tenant_id', '=', seed.tenantId).execute();
      await db.deleteFrom('tags').where('tenant_id', '=', seed.tenantId).execute();
    });

    it('comes from the removed record when other people live there too', async () => {
      const elm = await addHousehold(ELM);
      await addPersonAt('Housemate', elm);
      expect(await householdOf(await merge(placeholder, elm))).toBe(elm);
    });

    it('comes from the removed record when the kept record is in another household with no address', async () => {
      const elm = await addHousehold(ELM);
      expect(await householdOf(await merge(await addHousehold(), elm))).toBe(elm);
    });

    it('comes from the removed record when the kept record’s household holds only a phone number', async () => {
      const elm = await addHousehold(ELM);
      expect(await householdOf(await merge(await addHousehold({ home_phone: '555-0100' }), elm))).toBe(elm);
    });

    it('stays the kept record’s when both have one, and the emptied household is deleted', async () => {
      const elm = await addHousehold(ELM);
      const oak = await addHousehold(OAK);
      expect(await householdOf(await merge(oak, elm))).toBe(oak);
      expect(await existingHouseholds()).not.toContain(elm);
    });

    it('stays the kept record’s when the removed record has none', async () => {
      const oak = await addHousehold(OAK);
      expect(await householdOf(await merge(oak, placeholder))).toBe(oak);
      expect(await existingHouseholds()).toContain(placeholder);
    });

    it('does not move the kept record out of the placeholder into a household with no address', async () => {
      expect(await householdOf(await merge(placeholder, await addHousehold()))).toBe(placeholder);
    });
  });

  it('fails when a new column names a person and the merge was not taught about it', async () => {
    // Two sources, because neither alone is enough:
    //
    //  - Column NAME, so a table that names a person with no foreign key at all is still
    //    caught — workflow_runs.person_id names a person this way.
    //  - Foreign keys read from `pg_catalog`, so a reference under a differently-named
    //    column (teams.team_captain_id) is caught too. This deliberately does NOT use
    //    `information_schema.constraint_column_usage`: that view only shows constraints on
    //    tables the current role owns, the specs connect as `pplcrm_app` while the tables
    //    are owned by `pplcrm_owner`, and it therefore returns zero rows here — a
    //    foreign-key clause written against it is silently dead, which is exactly how
    //    teams.team_captain_id slipped past this guard before.
    const byName = await sql<{ table_name: string; column_name: string }>`
      SELECT c.table_name, c.column_name
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema
         AND t.table_name = c.table_name
         AND t.table_type = 'BASE TABLE'
       WHERE c.table_schema = 'public'
         AND c.column_name LIKE '%person_id'
       ORDER BY 1, 2
    `.execute(db);

    const byForeignKey = await sql<{ table_name: string; column_name: string }>`
      SELECT child.relname AS table_name, att.attname AS column_name
        FROM pg_constraint con
        JOIN pg_class child ON child.oid = con.conrelid
        JOIN pg_class parent ON parent.oid = con.confrelid
        JOIN pg_namespace ns ON ns.oid = child.relnamespace
        JOIN unnest(con.conkey) AS k(attnum) ON true
        JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
       WHERE con.contype = 'f'
         AND ns.nspname = 'public'
         AND parent.relname = 'persons'
         AND child.relname <> 'persons'
         -- Two-column keys also list tenant_id, which names the workspace and not a person.
         AND att.attname <> 'tenant_id'
       ORDER BY 1, 2
    `.execute(db);

    // A half that silently matches nothing is not a guard, so assert each one found something
    // before trusting the combined list.
    expect(byName.rows.length, 'no column named like %person_id was found at all').toBeGreaterThan(0);
    expect(byForeignKey.rows.length, 'no foreign key to persons(id) was found at all').toBeGreaterThan(0);

    const columns = {
      rows: [...new Set([...byName.rows, ...byForeignKey.rows].map((r) => `${r.table_name}.${r.column_name}`))]
        .sort()
        .map((key) => {
          const [table_name, column_name] = key.split('.');
          return { table_name, column_name };
        }),
    };

    const source = readFileSync(join(__dirname, 'persons-merge.repo.ts'), 'utf8');
    const markerIndex = source.indexOf('public async mergePersons');
    expect(markerIndex, 'mergePersons was renamed — this guard test can no longer find it').toBeGreaterThan(-1);
    const ownBody = source.slice(markerIndex);
    // Tables with a status are merged by helpers in their own file; one counts only if it is called.
    const calledHelpers = readFileSync(join(__dirname, 'merge-status-rows.ts'), 'utf8')
      .split('export async function ')
      .slice(1)
      .filter((helper) => ownBody.includes(`${helper.slice(0, helper.indexOf('('))}(`));
    const mergeBody = [ownBody, ...calledHelpers].join('\n');

    // Looks for the column being set to the kept person in a statement on that table: a table can name
    // two people (delivery_requests: who asked, who handed it over), and moving one is not enough.
    const unhandledIn = (body: string): string[] =>
      columns.rows
        .filter((row) => {
          if (NOT_RE_POINTED[`${row.table_name}.${row.column_name}`]) return false;
          return !new RegExp(
            `(?:updateTable|insertInto)\\(['"\`]${row.table_name}['"\`]\\)[^;]*?\\b${row.column_name}: (?:input|ids)\\.target_id`,
          ).test(body);
        })
        .map((row) => `${row.table_name}.${row.column_name}`);
    const unhandled = unhandledIn(mergeBody);

    // The check must notice one forgotten column of a table whose other column is moved.
    expect(unhandledIn(mergeBody.replace('delivered_by_person_id: input.target_id', ''))).toEqual([
      'delivery_requests.delivered_by_person_id',
      ...unhandled,
    ]);

    expect(
      unhandled,
      [
        `These columns name a person but mergePersons() never moves them to the kept person:`,
        `  ${unhandled.join('\n  ')}`,
        ``,
        `Merging two people hard-deletes the source person row, so each of these either`,
        `becomes null, is cascade-deleted, or (when there is no foreign key) keeps pointing`,
        `at a row that no longer exists. Pick one and do it in`,
        `apps/backend/src/app/modules/persons/repositories/persons-merge.repo.ts:`,
        ``,
        `  1. No per-person uniqueness -> add a plain UPDATE ... SET <col> = target`,
        `     alongside donations/tasks/workflow_runs in step 6.`,
        `  2. Unique or partial-unique on the person -> follow campaign_person_facts or`,
        `     companion_volunteers in step 7: decide which row survives a collision,`,
        `     drop or revoke the other, then re-point the rest.`,
        `  3. Genuinely fine to lose -> add it to NOT_RE_POINTED in this file WITH the`,
        `     reason, the way potential_duplicates.person_id is documented.`,
        ``,
        `Every statement must carry .where('tenant_id', ...) and stay inside the merge`,
        `transaction. Add a case to this spec file for whichever branch you picked.`,
      ].join('\n'),
    ).toEqual([]);
  });
});
