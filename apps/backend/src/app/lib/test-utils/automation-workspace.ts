import { sql } from 'kysely';

import { BaseRepository } from '../base.repo';

/**
 * Committed rows for the specs that run an automation through the real job handlers. The handlers and
 * the workflows controller open their own transactions, so a transaction that is rolled back at the
 * end of the test cannot be used. Every row belongs to one random workspace, and `removeWorkspace`
 * deletes them all.
 */

// Untyped on purpose: the generated insert types require every column that has a database default,
// and these fixtures set only the columns the tests are about (the sibling specs do the same).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;

export const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

export interface AutomationWorkspace {
  tenantId: string;
  userId: string;
  campaignId: string;
  householdId: string;
}

export async function seedAutomationWorkspace(): Promise<AutomationWorkspace> {
  const w = { tenantId: randomId(), userId: randomId(), campaignId: randomId(), householdId: randomId() };
  const by = { createdby_id: w.userId, updatedby_id: w.userId };
  await db
    .insertInto('tenants')
    .values({ id: w.tenantId, name: 'Automation spec', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: w.userId,
      tenant_id: w.tenantId,
      email: `automation-${w.userId}@example.com`,
      password: 'x',
      first_name: 'Sam',
      last_name: 'Staff',
      role: 'owner',
      verified: true,
      ...by,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: w.userId }).where('id', '=', w.tenantId).execute();
  await db
    .insertInto('campaigns')
    .values({ id: w.campaignId, tenant_id: w.tenantId, admin_id: w.userId, name: 'Office', kind: 'office', ...by })
    .execute();
  await db
    .insertInto('households')
    .values({ id: w.householdId, tenant_id: w.tenantId, campaign_id: w.campaignId, ...by })
    .execute();
  return w;
}

/** Adds `count` people with this first name, in id order. */
export async function addPeople(w: AutomationWorkspace, firstName: string, count = 1): Promise<string[]> {
  const result = await sql<{ id: string }>`
    INSERT INTO persons (tenant_id, campaign_id, household_id, first_name, email, createdby_id, updatedby_id)
    SELECT ${w.tenantId}, ${w.campaignId}, ${w.householdId}, ${firstName},
      ${firstName.toLowerCase()} || g || '-' || ${w.tenantId}::text || '@example.com', ${w.userId}, ${w.userId}
    FROM generate_series(1, ${count}::int) g
    RETURNING id`.execute(db);
  return result.rows.map((r) => String(r.id));
}

export interface AutomationSeed {
  trigger_type: string;
  trigger_event_id?: string | null;
  conditions?: object;
  exit_conditions?: string[];
  steps?: { kind: string; config?: object; delay_days?: number }[];
}

/** An automation that is on. The default step waits five days, so an enrollment stays active. */
export async function addAutomation(w: AutomationWorkspace, seed: AutomationSeed): Promise<string> {
  const id = randomId();
  await db
    .insertInto('workflows')
    .values({
      id,
      tenant_id: w.tenantId,
      name: seed.trigger_type,
      trigger_type: seed.trigger_type,
      trigger_event_id: seed.trigger_event_id ?? null,
      status: 'active',
      conditions: seed.conditions ? JSON.stringify(seed.conditions) : null,
      exit_conditions: seed.exit_conditions ? JSON.stringify(seed.exit_conditions) : null,
      createdby_id: w.userId,
      updatedby_id: w.userId,
    })
    .execute();
  const steps = seed.steps ?? [{ kind: 'wait', delay_days: 5 }];
  for (const [index, step] of steps.entries()) {
    await db
      .insertInto('workflow_steps')
      .values({
        tenant_id: w.tenantId,
        workflow_id: id,
        step_number: index + 1,
        kind: step.kind,
        config: step.config ? JSON.stringify(step.config) : null,
        delay_days: step.delay_days ?? 0,
        delay_unit: 'days',
      })
      .execute();
  }
  return id;
}

/** The people ever enrolled in one automation, one entry per enrollment, in enrollment order. */
export async function enrolledIn(w: AutomationWorkspace, workflowId: string): Promise<string[]> {
  const rows: { person_id: unknown }[] = await db
    .selectFrom('workflow_enrollments')
    .select('person_id')
    .where('tenant_id', '=', w.tenantId)
    .where('workflow_id', '=', workflowId)
    .orderBy('id')
    .execute();
  return rows.map((r) => String(r.person_id));
}

/** Ends every active enrollment, as the automation job does after the last step. */
export async function completeEnrollments(w: AutomationWorkspace): Promise<void> {
  await db
    .updateTable('workflow_enrollments')
    .set({ status: 'completed', next_run_at: null })
    .where('tenant_id', '=', w.tenantId)
    .where('status', '=', 'active')
    .execute();
}

/** Makes every active enrollment due, as it is once its wait is over. */
export async function makeEnrollmentsDue(w: AutomationWorkspace): Promise<void> {
  await db
    .updateTable('workflow_enrollments')
    .set({ next_run_at: new Date('1990-01-01T00:00:00Z') })
    .where('tenant_id', '=', w.tenantId)
    .where('status', '=', 'active')
    .execute();
}

export async function removeWorkspace(w: AutomationWorkspace): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', w.tenantId).execute();
  for (const table of [
    'background_jobs',
    'notifications',
    'workflow_runs',
    'workflow_enrollments',
    'workflow_steps',
    'workflows',
    'zapier_subscriptions',
    'map_peoples_tags',
    'tags',
    'donation_receipts',
    'donations',
    'map_lists_persons',
    'lists',
    'tasks',
    'user_activity',
    'persons',
    'households',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', w.tenantId).execute();
}
