import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { BadRequestError } from '../errors/app-errors';

/**
 * `assigned_to` / assignee lookups against `authusers`.
 *
 * Two things make this its own module rather than an inline query at each callsite:
 *
 * 1. **The FK does not scope by tenant.** `fk_tasks_assigned_to` references `authusers(id)`
 *    and is not composite with `tenant_id`, so Postgres will happily store an `assigned_to`
 *    belonging to another tenant on `tasks`, `persons` and `emails`. Nothing else validates it.
 * 2. **`authusers` is on the `local/no-unscoped-db-query` ignore list**, so the lint rule that
 *    normally catches a missing `.where('tenant_id', ...)` is silent here. Row-level security
 *    still blocks the read on the tRPC path, but that degrades an unscoped lookup to a silently
 *    missing notification rather than an error — the app layer needs its own scope.
 *
 * Use {@link assertAssigneeInTenant} on the write path (prevention) and
 * {@link findUserToNotify} on the notify path (defence in depth).
 */

/** The assignee fields every "you were assigned X" notification needs. */
export interface AssigneeNotificationTarget {
  email: string | null;
  first_name: string | null;
  profile_preferences: unknown;
}

/**
 * Reject an `assigned_to` that is not a member of this tenant, before it is written.
 * A null/undefined assignee is "unassigned" and always allowed.
 */
export async function assertAssigneeInTenant(
  db: Kysely<Models>,
  tenantId: string,
  assignedTo: string | null | undefined,
): Promise<void> {
  if (assignedTo == null || assignedTo === '') return;

  const member = await db
    .selectFrom('authusers')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', assignedTo)
    .executeTakeFirst();

  if (!member) {
    throw new BadRequestError('That assignee is not a member of this workspace.');
  }
}

/**
 * Reject a user who is not an active member of this workspace, before they are stored as the lead of a
 * team. Only the code can refuse one of another workspace: see point 1 above.
 */
export async function assertTeamLeadInTenant(db: Kysely<Models>, tenantId: string, userId: string): Promise<void> {
  const member = await db
    .selectFrom('authusers')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', userId)
    .where('deactivated_at', 'is', null)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();

  if (!member)
    throw new BadRequestError('The team lead must be an active user of this workspace. Choose someone else.');
}

/**
 * Reject a `person_id` that is not a contact of this workspace, before it is written. The database
 * refuses it too (its foreign key includes the workspace), but with an error nobody can act on.
 * No person at all is allowed.
 */
export async function assertPersonInTenant(
  db: Kysely<Models>,
  tenantId: string,
  personId: string | null | undefined,
): Promise<void> {
  if (personId == null || personId === '') return;

  const person = await db
    .selectFrom('persons')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', personId)
    .executeTakeFirst();

  if (!person) {
    throw new BadRequestError('That person is not in this workspace. They may have been deleted or merged.');
  }
}

/**
 * Load one user's notification details (address, first name, preferences), scoped to the tenant.
 * Used for every staff notice: "you were assigned X", "your export/import/statements are ready".
 * Returns undefined when the user is not a member, or is deactivated or deleted (their access is
 * revoked, so they are told nothing about the workspace), in which case the caller sends nothing.
 */
export async function findUserToNotify(
  db: Kysely<Models>,
  tenantId: string,
  assignedTo: string,
): Promise<AssigneeNotificationTarget | undefined> {
  return db
    .selectFrom('authusers')
    .leftJoin('profiles', 'profiles.auth_id', 'authusers.id')
    .select(['authusers.email', 'authusers.first_name', 'profiles.preferences as profile_preferences'])
    .where('authusers.tenant_id', '=', tenantId)
    .where('authusers.id', '=', assignedTo)
    .where('authusers.deleted_at', 'is', null)
    .where('authusers.deactivated_at', 'is', null)
    .executeTakeFirst();
}

/**
 * Pick the staff user who receives a workspace-level alert when there is no specific person to
 * tell (a public form submission, or a scheduled newsletter whose last editor has since left).
 *
 * Live, active users only, owners before admins before everyone else, oldest account first as a
 * deterministic tie-break. Without an ORDER BY, Postgres may return a different row on each run.
 */
export async function findStaffAlertRecipient(
  db: Kysely<Models>,
  tenantId: string,
): Promise<{ id: string; email: string; first_name: string } | null> {
  const recipient = await db
    .selectFrom('authusers')
    .select(['id', 'email', 'first_name'])
    .where('tenant_id', '=', tenantId)
    .where('deleted_at', 'is', null)
    .where('deactivated_at', 'is', null)
    .orderBy(sql`case authusers.role when 'owner' then 0 when 'admin' then 1 else 2 end`)
    .orderBy('authusers.id', 'asc')
    .limit(1)
    .executeTakeFirst();

  if (!recipient || !recipient.email) return null;
  return { id: String(recipient.id), email: recipient.email, first_name: recipient.first_name ?? '' };
}
