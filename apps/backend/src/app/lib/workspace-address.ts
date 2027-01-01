import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import {
  WORKSPACE_ADDRESS_PROBLEM_MESSAGES,
  WORKSPACE_ADDRESS_TAKEN_MESSAGE,
  normWorkspaceAddress,
  workspaceAddressProblem,
  type WorkspaceAddressCheck,
} from '@common';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

type Db = Kysely<Models> | Transaction<Models>;

/**
 * Who holds an address of the form `<slug>.pplforms.com` (libs/common/src/lib/workspace-address.ts).
 *
 * A workspace holds its address (`tenants.slug`) and every address it used before
 * (`tenants.former_slugs`). Only the first has a unique index, so everything that gives a workspace
 * an address (sign-up and the change in Workspace settings) takes `lockWorkspaceAddresses` first and
 * asks `findWorkspaceAddressHolder` inside the same transaction.
 */
export interface WorkspaceAddressHolder {
  tenantId: string;
  /** The workspace's address now. */
  slug: string;
  /** False when the workspace only used the address before. */
  current: boolean;
}

export const WORKSPACE_ADDRESS_CURRENT_MESSAGE = 'This is your address now.';

/** One lock for all addresses: they are given out rarely, and two names are checked per change. */
export async function lockWorkspaceAddresses(trx: Transaction<Models>): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('workspace-address'))`.execute(trx);
}

/**
 * The workspace that an address belongs to, now or before, or null when it is free. `tenants` is
 * looked up by its own key here, as in lib/public-tenant.ts: the address is what names the workspace.
 */
export async function findWorkspaceAddressHolder(db: Db, address: string): Promise<WorkspaceAddressHolder | null> {
  const slug = address.trim().toLowerCase();
  if (slug === '') return null;
  const current = await db.selectFrom('tenants').select(['id', 'slug']).where('slug', '=', slug).executeTakeFirst();
  if (current?.slug) return { tenantId: String(current.id), slug: current.slug, current: true };

  const former = await db
    .selectFrom('tenants')
    .select(['id', 'slug'])
    .where(sql<boolean>`former_slugs @> ${JSON.stringify([{ slug }])}::jsonb`)
    .executeTakeFirst();
  return former?.slug ? { tenantId: String(former.id), slug: former.slug, current: false } : null;
}

/**
 * Whether `tenantId` (or a new workspace, when null) can take `address`. An address the workspace
 * used before is free for it to take back.
 */
export async function checkWorkspaceAddress(
  db: Db,
  address: string,
  tenantId: string | null,
): Promise<WorkspaceAddressCheck> {
  const slug = normWorkspaceAddress(address);
  const problem = workspaceAddressProblem(slug);
  if (problem !== null) return { available: false, slug, message: WORKSPACE_ADDRESS_PROBLEM_MESSAGES[problem] };

  const holder = await findWorkspaceAddressHolder(db, slug);
  if (holder === null) return { available: true, slug };
  if (holder.tenantId !== tenantId) return { available: false, slug, message: WORKSPACE_ADDRESS_TAKEN_MESSAGE };
  return holder.current
    ? { available: false, slug, message: WORKSPACE_ADDRESS_CURRENT_MESSAGE }
    : { available: true, slug };
}

/** The workspace's address now, for code that builds its public links and has only its id. */
export async function findWorkspaceSlug(db: Db, tenantId: string): Promise<string | null> {
  const row = await db.selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst();
  return row?.slug ?? null;
}
