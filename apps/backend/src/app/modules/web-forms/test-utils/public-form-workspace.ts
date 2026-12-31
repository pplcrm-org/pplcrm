import { sql } from 'kysely';

import { WebFormsController } from '../controller';
import { BaseRepository } from '../../../lib/base.repo';

/**
 * A workspace with an office, an election campaign and published forms, for the specs that send public
 * submissions through the real service. A submission opens its own transaction, so the rows are
 * committed; every one belongs to one random workspace, and `removeFormWorkspace` deletes them all.
 */

// Untyped on purpose, as in lib/test-utils/automation-workspace.ts: the generated insert types require every column
// that has a database default, and these fixtures set only the columns the tests are about.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;

const LOCK_POLL_MS = 20;
const LOCK_POLLS = 250;

export const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

export interface FormWorkspace {
  tenantId: string;
  slug: string;
  userId: string;
  officeId: string;
  electionId: string;
  /** The household of people without a known address. */
  placeholderId: string;
}

export async function seedFormWorkspace(): Promise<FormWorkspace> {
  const tenantId = randomId();
  const w: FormWorkspace = {
    tenantId,
    slug: `forms${tenantId}`,
    userId: randomId(),
    officeId: randomId(),
    electionId: randomId(),
    placeholderId: randomId(),
  };
  const by = { tenant_id: tenantId, createdby_id: w.userId, updatedby_id: w.userId };
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Public forms',
      slug: w.slug,
      subscription_plan: 'movement',
      campaign_addon_status: 'active',
    })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...by,
      id: w.userId,
      email: `forms-${w.userId}@example.com`,
      password: 'x',
      first_name: 'Sam',
      last_name: 'Staff',
      role: 'owner',
      verified: true,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values([
      { ...by, id: w.officeId, admin_id: w.userId, name: 'Office', kind: 'office' },
      { ...by, id: w.electionId, admin_id: w.userId, name: 'Election', kind: 'election' },
    ])
    .execute();
  await db
    .insertInto('households')
    .values({ ...by, id: w.placeholderId, campaign_id: w.officeId })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: w.userId, createdby_id: w.userId, placeholder_household_id: w.placeholderId })
    .where('id', '=', tenantId)
    .execute();
  return w;
}

export async function removeFormWorkspace(w: FormWorkspace): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', w.tenantId)
    .execute();
  await db.deleteFrom('rate_limits').where('key', 'like', `%:${w.tenantId}%`).execute();
  for (const table of [
    'webhook_events',
    'background_jobs',
    'delivery_requests',
    'form_submissions',
    'campaign_subscriptions',
    'map_peoples_tags',
    'map_lists_persons',
    'user_activity',
    'donations',
    'donation_pledges',
    'web_forms',
    'lists',
    'tags',
    'persons',
    'households',
    'settings',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', w.tenantId).execute();
}

/** One field of a form as the Forms page stores it, switched on. Only email is required. */
export const field = (key: string, extra: object = {}): object => ({
  key,
  label: key,
  type: 'text',
  on: true,
  required: key === 'email',
  ...extra,
});

/** A published form in the office unless `row` says otherwise. Returns its id. */
export async function addForm(w: FormWorkspace, slug: string, row: Record<string, unknown> = {}): Promise<string> {
  const { fields, ...rest } = row;
  const created = await db
    .insertInto('web_forms')
    .values({
      tenant_id: w.tenantId,
      campaign_id: w.officeId,
      name: slug,
      slug,
      status: 'published',
      form_type: 'standard',
      fields: JSON.stringify(fields ?? [field('email')]),
      target_tags: JSON.stringify([]),
      createdby_id: w.userId,
      updatedby_id: w.userId,
      ...rest,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(created.id);
}

let visitor = 0;

/** Sends one submission, each from its own internet address so that no limit applies. */
export function submitForm(w: FormWorkspace, slug: string, body: Record<string, unknown>) {
  visitor += 1;
  return new WebFormsController().submitFormPublic(
    { id: w.tenantId, slug: w.slug },
    slug,
    body,
    `form-visitor-${w.tenantId}-${visitor}`,
  );
}

/** 'saved', or the message of the refusal. */
export function outcomeOf(work: Promise<unknown>): Promise<string> {
  return work.then(
    () => 'saved',
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
}

/** Resolves once another connection waits for a lock while running a statement that starts like this. */
export async function waitUntilBlocked(statement: string): Promise<void> {
  for (let poll = 0; poll < LOCK_POLLS; poll++) {
    const { rows } = await sql`select pid from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock' and query ilike ${`${statement}%`}`.execute(db);
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error(`Fixture: no other connection waited for a lock in "${statement}"`);
}
