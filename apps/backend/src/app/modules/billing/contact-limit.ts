import { contactLimitFor, planDisplayName, PLANS_BY_KEY } from '@common';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError } from '../../errors/app-errors';

/**
 * The contact limit of the Free plan (`PlanDef.contacts`). It applies where staff add people: the
 * person form, and a CSV import, which is refused before its first row is saved. Nothing is hidden or
 * deleted above the limit, so a workspace that moves to Free with more people keeps all of them.
 * Sign-ups from public pages are never refused, because the person at the other end cannot do anything
 * about it; those pages need a paid plan anyway.
 */

const formatted = (n: number): string => n.toLocaleString('en-US');

/** Emails looked up in one query. */
const EMAIL_LOOKUP_BATCH = 1_000;

/** Every person in the workspace, with or without an email address. */
export async function countContacts(tenantId: string, db: Kysely<Models>): Promise<number> {
  const row = await db
    .selectFrom('persons')
    .select((eb) => eb.fn.countAll().as('cnt'))
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();
  return Number(row?.cnt ?? 0);
}

async function readPlan(tenantId: string, db: Kysely<Models>): Promise<string | null | undefined> {
  const tenant = await db
    .selectFrom('tenants')
    .select('subscription_plan')
    .where('id', '=', tenantId)
    .executeTakeFirst();
  return tenant?.subscription_plan;
}

/** Refuses when one more person would go over the plan's contact limit. */
export async function assertCanAddContact(tenantId: string, db: Kysely<Models>): Promise<void> {
  const plan = await readPlan(tenantId, db);
  const limit = contactLimitFor(plan);
  if (limit === null || (await countContacts(tenantId, db)) < limit) return;
  throw new ForbiddenError(
    `The ${planDisplayName(plan)} plan includes ${formatted(limit)} contacts, and you’ve reached that limit. ` +
      `Upgrade to ${PLANS_BY_KEY.grassroots.name} for unlimited contacts, or delete people you no longer need.`,
  );
}

/** What the counting pass of an import learned about the people in the file. */
export interface ImportedPeople {
  /** Rows that will be read as a person. */
  rows: number;
  /** The different email addresses in those rows, in lower case. */
  emails: ReadonlySet<string>;
  /** Rows that have an email address. */
  rowsWithEmail: number;
  duplicateDecision: 'merge' | 'skip' | 'import_new';
}

/** How many of the addresses belong to a person already on file. */
async function countKnownEmails(tenantId: string, emails: ReadonlySet<string>, db: Kysely<Models>): Promise<number> {
  const all = [...emails];
  let known = 0;
  for (let i = 0; i < all.length; i += EMAIL_LOOKUP_BATCH) {
    const row = await db
      .selectFrom('persons')
      .select((eb) => eb.fn.countAll().as('cnt'))
      .where('tenant_id', '=', tenantId)
      .where('email', 'in', all.slice(i, i + EMAIL_LOOKUP_BATCH))
      .executeTakeFirst();
    known += Number(row?.cnt ?? 0);
  }
  return known;
}

/**
 * Why a people import does not fit the plan's contact limit, or null when it does. Rows that merge into
 * or are skipped for a person with the same email address add nobody, so updating the people already on
 * file works at the limit too.
 */
export async function contactLimitRefusal(
  tenantId: string,
  plan: string | null | undefined,
  file: ImportedPeople,
  db: Kysely<Models>,
): Promise<string | null> {
  const limit = contactLimitFor(plan);
  if (limit === null) return null;

  const added =
    file.duplicateDecision === 'import_new'
      ? file.rows
      : file.rows - file.rowsWithEmail + file.emails.size - (await countKnownEmails(tenantId, file.emails, db));
  if (added === 0) return null;
  const total = (await countContacts(tenantId, db)) + added;
  if (total <= limit) return null;

  return (
    `This file would bring you to ${formatted(total)} contacts, and the ${planDisplayName(plan)} plan includes ` +
    `${formatted(limit)}. Nothing was imported. Upgrade to ${PLANS_BY_KEY.grassroots.name} for unlimited contacts, ` +
    `or import a smaller file.`
  );
}
