import { expect, type BrowserContextOptions, type Page } from '@playwright/test';
import argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { Client } from 'pg';

/**
 * A ready-to-use workspace written straight into the database: approved, on the Movement plan, out of
 * demo mode, with a verified sending identity. The sign-up path itself is covered by
 * authenticated-journey.spec.ts, and sign-up allows only 5 attempts an hour per address, so these
 * journeys start after it.
 *
 * Workspaces are left in place afterwards, like the ones authenticated-journey.spec.ts creates.
 */

export interface SeededUser {
  id: string;
  email: string;
  password: string;
}

export interface SeededWorkspace {
  tenantId: string;
  slug: string;
  owner: SeededUser;
  /** The workspace's office campaign. */
  officeId: string;
}

/** Runs `work` on a connection that may write to any workspace, with the DB_* settings the backend uses. */
export async function withDatabase<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const migrationUser = process.env['DB_MIGRATION_USER'];
  const client = new Client({
    host: process.env['DB_HOST'] ?? 'localhost',
    port: Number(process.env['DB_PORT'] ?? '5432'),
    database: process.env['DB_NAME'] ?? 'pplcrm',
    user: migrationUser ?? process.env['DB_USER'] ?? 'pplcrm_owner',
    password: (migrationUser ? process.env['DB_MIGRATION_PASSWORD'] : process.env['DB_PASSWORD']) ?? undefined,
  });
  await client.connect();
  try {
    // Row-level security returns no rows to a connection that does not say which workspace it is for.
    await client.query(`SELECT set_config('app.all_tenants', 'on', false)`);
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Runs an INSERT ... RETURNING id and gives back the id. */
export async function insertId(client: Client, sql: string, values: unknown[]): Promise<string> {
  const result = await client.query<{ id: string }>(sql, values);
  const id = result.rows[0]?.id;
  if (id == null) throw new Error(`The insert returned no id: ${sql}`);
  return String(id);
}

/** Letters and digits that no other run uses. */
export function uniqueSuffix(): string {
  return randomBytes(6).toString('hex');
}

export async function addUser(
  client: Client,
  tenantId: string,
  options: { role: 'owner' | 'user'; firstName: string; campaignId?: string },
): Promise<SeededUser> {
  const email = `e2e.${options.role}.${uniqueSuffix()}@example.com`;
  const password = `Vf-${uniqueSuffix()}-Xq7!`;
  const id = await insertId(
    client,
    `INSERT INTO authusers
       (tenant_id, email, password, first_name, last_name, role, verified, campaign_id, passkey_setup_dismissed_at)
     VALUES ($1, $2, $3, $4, 'Tester', $5, true, $6, now()) RETURNING id`,
    [
      tenantId,
      email,
      await argon2.hash(password, { type: argon2.argon2id }),
      options.firstName,
      options.role,
      options.campaignId ?? null,
    ],
  );
  await client.query('INSERT INTO profiles (id, tenant_id, auth_id) VALUES ($1, $2, $1)', [id, tenantId]);
  return { id, email, password };
}

export async function addCampaign(
  client: Client,
  workspace: { tenantId: string; ownerId: string },
  options: { name: string; kind: 'office' | 'election' },
): Promise<string> {
  return insertId(
    client,
    `INSERT INTO campaigns (tenant_id, admin_id, createdby_id, updatedby_id, name, kind)
     VALUES ($1, $2, $2, $2, $3, $4) RETURNING id`,
    [workspace.tenantId, workspace.ownerId, options.name, options.kind],
  );
}

/**
 * Forgets the sign-ins this computer has made. The backend allows 20 address checks per computer
 * every 15 minutes, and a second run of the suite or a CI retry would be refused for that reason alone.
 */
async function clearLocalSignInCounts(client: Client): Promise<void> {
  await client.query(
    `DELETE FROM rate_limits
      WHERE key IN ('::1:signIn', '127.0.0.1:signIn', '::ffff:127.0.0.1:signIn',
                    '::1:checkEmail', '127.0.0.1:checkEmail', '::ffff:127.0.0.1:checkEmail')`,
  );
}

export async function seedWorkspace(client: Client): Promise<SeededWorkspace> {
  await clearLocalSignInCounts(client);
  const slug = `e2e${uniqueSuffix()}`;
  const tenantId = await insertId(
    client,
    `INSERT INTO tenants (name, slug, subscription_plan, subscription_status, approval_status, approved_at,
                          sending_phone, sending_phone_verified_at)
     VALUES ($1, $2, 'movement', 'active', 'approved', now(), '+16135550100', now()) RETURNING id`,
    [`E2E ${slug}`, slug],
  );
  const owner = await addUser(client, tenantId, { role: 'owner', firstName: 'Olive' });
  const officeId = await addCampaign(client, { tenantId, ownerId: owner.id }, { name: 'Office', kind: 'office' });
  const householdId = await insertId(
    client,
    `INSERT INTO households (tenant_id, campaign_id, createdby_id, updatedby_id, is_placeholder)
     VALUES ($1, $2, $3, $3, true) RETURNING id`,
    [tenantId, officeId, owner.id],
  );
  await client.query(
    'UPDATE tenants SET admin_id = $2, createdby_id = $2, placeholder_household_id = $3 WHERE id = $1',
    [tenantId, owner.id, householdId],
  );

  const settings: Record<string, unknown> = {
    'organization.name': `E2E ${slug}`,
    'organization.address': '1 Test Street, Ottawa ON',
    'communications.default_from_email': `hello@${slug}.example.com`,
    'communications.default_from_name': `E2E ${slug}`,
    'communications.verified_domains': [{ domain: `${slug}.example.com`, status: 'verified' }],
    'donations.residency_acknowledged': true,
  };
  for (const [key, value] of Object.entries(settings)) {
    await client.query('INSERT INTO settings (tenant_id, key, value) VALUES ($1, $2, $3::jsonb)', [
      tenantId,
      key,
      JSON.stringify(value),
    ]);
  }
  return { tenantId, slug, owner, officeId };
}

const SESSION_MS = 60 * 60 * 1000;

export interface SeededTurf {
  id: string;
  /** Opens the turf at /t/<linkToken>. */
  linkToken: string;
  /** Proves which volunteer is holding the phone. */
  session: string;
  householdId: string;
  address: string;
}

/** The database keeps only this form of a companion token (backend lib/token-hash.ts). */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** One door on a turf, assigned to an approved volunteer whose phone is already verified. */
export async function addCanvassTurf(client: Client, ws: SeededWorkspace): Promise<SeededTurf> {
  const linkToken = randomBytes(32).toString('hex');
  const session = randomBytes(32).toString('hex');
  const by = [ws.tenantId, ws.owner.id];

  // Canvassing comes with the Campaign add-on, not with a plan.
  await client.query("UPDATE tenants SET campaign_addon_status = 'active' WHERE id = $1", [ws.tenantId]);

  const householdId = await insertId(
    client,
    `INSERT INTO households (tenant_id, createdby_id, updatedby_id, campaign_id, street_num, street1, city, lat, lng)
     VALUES ($1, $2, $2, $3, '12', 'Elm Street', 'Ottawa', 45.4215, -75.6972) RETURNING id`,
    [...by, ws.officeId],
  );
  await client.query(
    `INSERT INTO persons (tenant_id, createdby_id, updatedby_id, campaign_id, household_id, first_name, last_name)
     VALUES ($1, $2, $2, $3, $4, 'Rosa', 'Resident')`,
    [...by, ws.officeId, householdId],
  );
  const volunteerPersonId = await insertId(
    client,
    `INSERT INTO persons (tenant_id, createdby_id, updatedby_id, campaign_id, household_id, first_name, last_name)
     SELECT id, $2, $2, $3, placeholder_household_id, 'Vera', 'Volunteer' FROM tenants WHERE id = $1 RETURNING id`,
    [...by, ws.officeId],
  );

  const id = await insertId(
    client,
    `INSERT INTO turfs (tenant_id, createdby_id, updatedby_id, campaign_id, name, status)
     VALUES ($1, $2, $2, $3, 'Elm Street', 'active') RETURNING id`,
    [...by, ws.officeId],
  );
  await client.query(
    `INSERT INTO turf_households (tenant_id, createdby_id, updatedby_id, turf_id, household_id, walk_order)
     VALUES ($1, $2, $2, $3, $4, 1)`,
    [...by, id, householdId],
  );
  await client.query(
    `INSERT INTO turf_assignments (tenant_id, createdby_id, updatedby_id, turf_id, volunteer_person_id, token_hash)
     VALUES ($1, $2, $2, $3, $4, $5)`,
    [...by, id, volunteerPersonId, hashToken(linkToken)],
  );
  const volunteerId = await insertId(
    client,
    `INSERT INTO companion_volunteers (tenant_id, createdby_id, updatedby_id, person_id, status, verified_at, approved_at)
     VALUES ($1, $2, $2, $3, 'approved', now(), now()) RETURNING id`,
    [...by, volunteerPersonId],
  );
  await client.query(
    'INSERT INTO companion_sessions (tenant_id, volunteer_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [ws.tenantId, volunteerId, hashToken(session), new Date(Date.now() + SESSION_MS)],
  );
  return { id, linkToken, session, householdId, address: '12 Elm Street' };
}

/** What the workspace looks like once the paid month of its Campaign add-on is over. */
export async function endCampaignAddon(client: Client, tenantId: string): Promise<void> {
  await client.query('UPDATE tenants SET campaign_addon_status = NULL WHERE id = $1', [tenantId]);
}

/** What a phone holds after its volunteer entered the verification code (companion gate/companion-api.ts). */
export function companionStorage(origin: string, session: string): BrowserContextOptions['storageState'] {
  const stored = { token: session, expiresAt: new Date(Date.now() + SESSION_MS).toISOString() };
  return {
    cookies: [],
    origins: [{ origin, localStorage: [{ name: 'pc-companion-session', value: JSON.stringify(stored) }] }],
  };
}

/**
 * Removes Vite's error overlay as it appears: a type error anywhere in the watched workspace puts one,
 * which swallows clicks, on every page.
 */
export async function stripViteErrorOverlay(page: Page): Promise<void> {
  await page.addInitScript(() => {
    setInterval(() => document.querySelectorAll('vite-error-overlay').forEach((e) => e.remove()), 200);
  });
}

/** The two-step sign-in, up to and including the "Sign in" button. */
export async function enterPassword(page: Page, user: Pick<SeededUser, 'email' | 'password'>): Promise<void> {
  await stripViteErrorOverlay(page);
  await page.goto('/signin');
  await page.getByLabel('Email').fill(user.email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Signs in and waits for the dashboard. */
export async function signIn(page: Page, user: SeededUser): Promise<void> {
  await enterPassword(page, user);
  await expect(page).toHaveURL(/\/dashboard/);
}
