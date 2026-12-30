import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';

import { DonationsController } from '../modules/donations/controller';
import { ImportsController } from '../modules/imports/controller';
import { PersonsController } from '../modules/persons/controller';
import { BaseRepository } from './base.repo';

/**
 * Rules held by the database since the 2026-12-19 migrations, checked through the controllers where a
 * controller is involved. Each workspace is new, so rows are left for the suite's own truncate.
 */
const db = (BaseRepository as any)._db;
const rand = () => String(Math.floor(Math.random() * 1_000_000_000) + 10_000_000);

interface Workspace {
  tenantId: string;
  userId: string;
  campaignId: string;
  householdId: string;
  personId: string;
  turfId: string;
  importId: string;
}

async function createWorkspace(): Promise<Workspace> {
  const ws: Workspace = {
    tenantId: rand(),
    userId: rand(),
    campaignId: rand(),
    householdId: rand(),
    personId: rand(),
    turfId: rand(),
    importId: rand(),
  };
  const tenant = { tenant_id: ws.tenantId };
  const audit = { ...tenant, createdby_id: ws.userId, updatedby_id: ws.userId };
  await db.insertInto('tenants').values({ id: ws.tenantId, name: 'Integrity' }).execute();
  await db
    .insertInto('authusers')
    .values({
      ...audit,
      id: ws.userId,
      email: `integrity-${ws.userId}@example.com`,
      password: 'x',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({ ...audit, id: ws.campaignId, admin_id: ws.userId, name: 'Office' })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: ws.userId, createdby_id: ws.userId })
    .where('id', '=', ws.tenantId)
    .execute();
  await db
    .insertInto('data_imports')
    .values({
      ...audit,
      id: ws.importId,
      file_name: 'people.csv',
      source: 'people',
      row_count: 1,
      inserted_count: 1,
      error_count: 0,
      skipped_count: 0,
      households_created: 1,
      status: 'completed',
    })
    .execute();
  await db
    .insertInto('households')
    .values({ ...audit, id: ws.householdId, campaign_id: ws.campaignId })
    .execute();
  await db
    .insertInto('persons')
    .values({
      ...audit,
      id: ws.personId,
      campaign_id: ws.campaignId,
      household_id: ws.householdId,
      file_id: ws.importId,
      first_name: 'Vol',
      last_name: 'Unteer',
      email: `vol-${ws.personId}@example.com`,
    })
    .execute();
  await db
    .insertInto('turfs')
    .values({ ...audit, id: ws.turfId, campaign_id: ws.campaignId, name: 'Turf', status: 'active' })
    .execute();
  return ws;
}

describe('schema integrity', () => {
  let ws: Workspace;
  let auth: any;
  let audit: { tenant_id: string; createdby_id: string; updatedby_id: string };

  beforeEach(async () => {
    ws = await createWorkspace();
    auth = { tenant_id: ws.tenantId, user_id: ws.userId, role: 'owner', name: 'Test' };
    audit = { tenant_id: ws.tenantId, createdby_id: ws.userId, updatedby_id: ws.userId };
  });

  const rowsOf = (table: string): Promise<any[]> =>
    db.selectFrom(table).selectAll().where('tenant_id', '=', ws.tenantId).execute();

  describe('a deleted volunteer loses companion access', () => {
    beforeEach(async () => {
      const volunteer = await db
        .insertInto('companion_volunteers')
        .values({ ...audit, person_id: ws.personId, status: 'approved' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('companion_sessions')
        .values({
          tenant_id: ws.tenantId,
          volunteer_id: volunteer.id,
          token_hash: `session-${rand()}`,
          expires_at: new Date(Date.now() + 86_400_000),
        })
        .execute();
      const assignment = await db
        .insertInto('turf_assignments')
        .values({ ...audit, turf_id: ws.turfId, volunteer_person_id: ws.personId, token_hash: `link-${rand()}` })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('turf_segment_claims')
        .values({
          tenant_id: ws.tenantId,
          turf_id: ws.turfId,
          assignment_id: assignment.id,
          volunteer_person_id: ws.personId,
          street_key: 'maple ave',
          street_label: 'Maple Ave',
          canvasser_name: 'Vol Unteer',
          expires_at: new Date(Date.now() + 86_400_000),
        })
        .execute();
    });

    it.each([
      [
        'the import that created them is deleted with its people',
        () => new ImportsController().deleteImport({ id: ws.importId, deletePeople: true }, auth),
      ],
      ['they are deleted', () => new PersonsController().delete(ws.tenantId, ws.personId, ws.userId)],
    ])('when %s', async (_case, remove) => {
      await remove();

      expect(await rowsOf('persons')).toHaveLength(0);
      expect(await rowsOf('companion_volunteers')).toHaveLength(0);
      expect(await rowsOf('companion_sessions')).toHaveLength(0);
      expect(await rowsOf('turf_assignments')).toMatchObject([{ status: 'revoked', volunteer_person_id: null }]);
      const [claim] = await rowsOf('turf_segment_claims');
      expect(claim.released_at).not.toBeNull();
    });
  });

  it('keeps a door knock, without what was written at the door, when its household is deleted', async () => {
    const door = rand();
    await db
      .insertInto('households')
      .values({ ...audit, id: door, campaign_id: ws.campaignId })
      .execute();
    await db
      .insertInto('turf_knocks')
      .values({
        ...audit,
        turf_id: ws.turfId,
        household_id: door,
        outcome: 'conversation',
        response: 'supporter',
        canvasser_name: 'Vol Unteer',
        notes: 'Ask for Sam',
        contact_phone: '555-0100',
        contact_email: 'sam@example.com',
      })
      .execute();

    await db.deleteFrom('households').where('tenant_id', '=', ws.tenantId).where('id', '=', door).execute();

    expect(await rowsOf('turf_knocks')).toMatchObject([
      {
        household_id: null,
        deleted_household_id: door,
        outcome: 'conversation',
        response: 'supporter',
        canvasser_name: 'Vol Unteer',
        notes: null,
        contact_phone: null,
        contact_email: null,
      },
    ]);
  });

  it('stores the currency with a gift, so a later change of the setting leaves it alone', async () => {
    const controller = new DonationsController();
    const setCurrency = (value: string): Promise<unknown> =>
      db
        .insertInto('settings')
        .values({ ...audit, key: 'organization.currency', value: JSON.stringify(value) })
        .onConflict((oc: any) => oc.columns(['tenant_id', 'key']).doUpdateSet({ value: JSON.stringify(value) }))
        .execute();
    const give = (chargedCurrency?: string): Promise<any> =>
      controller.recordSuccessfulDonation(
        ws.tenantId,
        ws.personId,
        5000,
        `cs_${rand()}`,
        'ON',
        'Canada',
        ws.userId,
        undefined,
        'card',
        ws.campaignId,
        null,
        null,
        undefined,
        chargedCurrency,
      );

    await setCurrency('USD');
    const first = await give();
    await setCurrency('GBP');
    const second = await give();
    const chargedInEuro = await give('eur');

    expect([first.currency, second.currency, chargedInEuro.currency]).toEqual(['USD', 'GBP', 'EUR']);
    const stored = await db.selectFrom('donations').select('currency').where('id', '=', first.id).executeTakeFirst();
    expect(stored.currency).toBe('USD');
  });

  it('refuses a row that points at another workspace', async () => {
    const other = await createWorkspace();
    await expect(
      db
        .updateTable('persons')
        .set({ household_id: other.householdId })
        .where('tenant_id', '=', ws.tenantId)
        .where('id', '=', ws.personId)
        .execute(),
    ).rejects.toMatchObject({ code: '23503', constraint: 'fk_household_id' });
  });

  it.each([
    ['newsletter image', 'fk_newsletter_images_file'],
    ['profile picture', 'fk_profiles_avatar_file_tenant'],
  ])('refuses a file of another workspace as a %s', async (kind, constraint) => {
    const other = await createWorkspace();
    const addFile = async (tenantId: string): Promise<string> => {
      const file = await db
        .insertInto('files')
        .values({
          tenant_id: tenantId,
          filename: 'a.png',
          mime_type: 'image/png',
          size_bytes: 1,
          storage_key: `uploads/${tenantId}/${rand()}`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(file.id);
    };
    const attach = (fileId: string): Promise<unknown> =>
      kind === 'profile picture'
        ? db
            .insertInto('profiles')
            .values({ ...audit, id: ws.userId, auth_id: ws.userId, avatar_file_id: fileId })
            .execute()
        : db
            .insertInto('newsletter_images')
            .values({
              tenant_id: ws.tenantId,
              public_id: rand().padStart(22, 'a'),
              file_id: fileId,
              content_type: 'image/png',
              size_bytes: 1,
            })
            .execute();

    await expect(attach(await addFile(other.tenantId))).rejects.toMatchObject({ code: '23503', constraint });
    // Control: a file of the same workspace is accepted.
    await attach(await addFile(ws.tenantId));
  });

  it('refuses a status outside the list', async () => {
    await expect(
      db.updateTable('turfs').set({ status: 'finished' }).where('tenant_id', '=', ws.tenantId).execute(),
    ).rejects.toMatchObject({ code: '23514', constraint: 'chk_turfs_status' });
  });

  it('maintains updated_at by trigger on every table that has the column', async () => {
    const { rows } = await sql<{ table_name: string }>`
      SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'updated_at' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND NOT EXISTS (
          SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.oid AND p.proname = 'set_updated_at'
        )
    `.execute(db);
    expect(rows).toEqual([]);
  });
});
