import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Every stored email address is lowercase from here on.
 *
 * Addresses used to be stored as typed and compared through lower(email). Row-level security keeps
 * Postgres from using an index for such a comparison, so one lookup by address read every person of
 * the workspace. Queries now compare the plain column with a lowercase value, which an index serves.
 *
 * A trigger lowercases the address on every insert and update, so no import, mailbox sync or webhook
 * has to remember to, and none can fail for having capitals.
 */
// table -> its columns that hold an email address. email_image_senders is left out: its CHECK
// constraint already refuses capitals.
const EMAIL_COLUMNS: Record<string, readonly string[]> = {
  authusers: ['email', 'previous_email'],
  campaign_subscriptions: ['email'],
  companies: ['email'],
  donation_pledges: ['email'],
  donation_receipts: ['donor_email'],
  donations: ['email'],
  email_recipients: ['email'],
  email_suppressions: ['email'],
  emails: ['from_email', 'to_email'],
  events: ['contact_email'],
  google_oauth_tokens: ['google_email'],
  ms_oauth_tokens: ['ms_email'],
  newsletter_events: ['email'],
  newsletters: ['from_email'],
  person_newsletter_engagements: ['email'],
  persons: ['email', 'email2'],
  profiles: ['email2'],
  tenants: ['email', 'email2'],
  turf_knocks: ['contact_email'],
  volunteer_events: ['contact_email'],
};
/** These tables have no trigger that sets updated_at. */
const WITHOUT_UPDATED_AT_TRIGGER = ['email_suppressions', 'newsletter_events', 'person_newsletter_engagements'];

const tableRef = (table: string) => sql.table(`public.${table}`);
const functionRef = (table: string) => sql.raw(`public.lowercase_${table}_emails`);
const triggerRef = (table: string) => sql.ref(`trg_${table}_lowercase_emails`);

export async function up(db: Kysely<any>): Promise<void> {
  await removeDuplicatesByCase(db);

  for (const [table, columns] of Object.entries(EMAIL_COLUMNS)) {
    const hasCapitals = sql.join(
      columns.map((column) => sql`${sql.ref(column)} <> lower(${sql.ref(column)})`),
      sql` OR `,
    );
    const assignments = sql.join(columns.map((column) => sql`${sql.ref(column)} = lower(${sql.ref(column)})`));
    const updatedAt = WITHOUT_UPDATED_AT_TRIGGER.includes(table) ? null : sql.ref(`trg_${table}_updated_at`);

    // The rows did not change in a way anybody should see as an edit, so updated_at stays.
    if (updatedAt) await sql`ALTER TABLE ${tableRef(table)} DISABLE TRIGGER ${updatedAt}`.execute(db);
    await sql`UPDATE ${tableRef(table)} SET ${assignments} WHERE ${hasCapitals}`.execute(db);
    if (updatedAt) await sql`ALTER TABLE ${tableRef(table)} ENABLE TRIGGER ${updatedAt}`.execute(db);

    const newHasCapitals = sql.raw(columns.map((column) => `NEW.${column} <> lower(NEW.${column})`).join(' OR '));
    const body = columns.map((column) => `NEW.${column} := lower(NEW.${column});`).join(' ');
    await sql`
      CREATE FUNCTION ${functionRef(table)}() RETURNS trigger LANGUAGE plpgsql AS
      ${sql.lit(`BEGIN ${body} RETURN NEW; END`)}
    `.execute(db);
    await sql`
      CREATE TRIGGER ${triggerRef(table)} BEFORE INSERT OR UPDATE ON ${tableRef(table)}
      FOR EACH ROW WHEN (${newHasCapitals}) EXECUTE FUNCTION ${functionRef(table)}()
    `.execute(db);
  }

  await sql`DROP INDEX IF EXISTS public.idx_persons_tenant_email_unique`.execute(db);
  await sql`
    CREATE UNIQUE INDEX idx_persons_tenant_email_unique ON public.persons (tenant_id, email)
      WHERE email IS NOT NULL AND TRIM(BOTH FROM email) <> ''
  `.execute(db);
  // idx_persons_tenant_email_btree on (tenant_id, email) serves the lookups.
  await sql`DROP INDEX IF EXISTS public.idx_persons_tenant_email_lookup`.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_persons_tenant_email2_lookup`.execute(db);
  await sql`
    CREATE INDEX idx_persons_tenant_email2_lookup ON public.persons (tenant_id, email2) WHERE email2 IS NOT NULL
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_email_recipients_to_address`.execute(db);
  await sql`
    CREATE INDEX idx_email_recipients_to_address ON public.email_recipients (tenant_id, email) WHERE kind = 'to'
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_csub_tenant_campaign_lower_email`.execute(db);
  await sql`
    CREATE INDEX idx_csub_tenant_campaign_email ON public.campaign_subscriptions (tenant_id, campaign_id, email)
  `.execute(db);
  // uq_esup_email_reason starts with (tenant_id, email) and serves the lookups.
  await sql`DROP INDEX IF EXISTS public.idx_esup_tenant_lower_email`.execute(db);
}

/** Rows that differ only in capitals would break a unique rule once they are lowercase. */
async function removeDuplicatesByCase(db: Kysely<any>): Promise<void> {
  // Two sign-in accounts are never merged by a migration: stop, change nothing, and let a person decide.
  const accounts = await sql<{ n: string }>`
    SELECT count(*) AS n FROM (SELECT 1 FROM public.authusers GROUP BY lower(email) HAVING count(*) > 1) d
  `.execute(db);
  if (Number(accounts.rows[0]?.n ?? 0) > 0) {
    throw new Error(`${accounts.rows[0]?.n} sign-in addresses belong to accounts that differ only in capitals`);
  }

  // The same address suppressed twice for the same reason: keep the first.
  await sql`
    DELETE FROM public.email_suppressions later
    USING public.email_suppressions earlier
    WHERE later.tenant_id = earlier.tenant_id AND later.reason = earlier.reason
      AND lower(later.email) = lower(earlier.email) AND later.id > earlier.id
  `.execute(db);

  // One engagement row per newsletter and address: add the rows together.
  await sql`
    WITH removed AS (
      DELETE FROM public.person_newsletter_engagements p
      WHERE EXISTS (
        SELECT 1 FROM public.person_newsletter_engagements other
        WHERE other.tenant_id = p.tenant_id AND other.newsletter_id = p.newsletter_id
          AND lower(other.email) = lower(p.email) AND other.email <> p.email
      )
      RETURNING *
    )
    INSERT INTO public.person_newsletter_engagements (
      tenant_id, newsletter_id, email, open_count, click_count, has_unsubscribed, hard_bounced, soft_bounced,
      first_opened_at, last_opened_at, first_clicked_at, last_clicked_at, bounced_at, unsubscribed_at
    )
    -- The trailing space keeps this row apart from the ones being deleted, which still hold their key.
    SELECT tenant_id, newsletter_id, lower(email) || ' ', sum(open_count), sum(click_count), bool_or(has_unsubscribed),
      bool_or(hard_bounced), bool_or(soft_bounced), min(first_opened_at), max(last_opened_at),
      min(first_clicked_at), max(last_clicked_at), min(bounced_at), min(unsubscribed_at)
    FROM removed GROUP BY tenant_id, newsletter_id, lower(email)
  `.execute(db);
  await sql`
    UPDATE public.person_newsletter_engagements SET email = rtrim(email) WHERE email LIKE '% '
  `.execute(db);
}

/** Addresses stay lowercase: how they were typed is not kept anywhere. */
export async function down(db: Kysely<any>): Promise<void> {
  for (const table of Object.keys(EMAIL_COLUMNS)) {
    await sql`DROP TRIGGER IF EXISTS ${triggerRef(table)} ON ${tableRef(table)}`.execute(db);
    await sql`DROP FUNCTION IF EXISTS ${functionRef(table)}()`.execute(db);
  }
  await sql`CREATE INDEX idx_esup_tenant_lower_email ON public.email_suppressions (tenant_id, lower(email))`.execute(
    db,
  );
  await sql`DROP INDEX IF EXISTS public.idx_csub_tenant_campaign_email`.execute(db);
  await sql`
    CREATE INDEX idx_csub_tenant_campaign_lower_email
      ON public.campaign_subscriptions (tenant_id, campaign_id, lower(email))
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_email_recipients_to_address`.execute(db);
  await sql`
    CREATE INDEX idx_email_recipients_to_address ON public.email_recipients (tenant_id, lower(email)) WHERE kind = 'to'
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_persons_tenant_email2_lookup`.execute(db);
  await sql`
    CREATE INDEX idx_persons_tenant_email2_lookup ON public.persons (tenant_id, lower(email2)) WHERE email2 IS NOT NULL
  `.execute(db);
  await sql`
    CREATE INDEX idx_persons_tenant_email_lookup ON public.persons (tenant_id, lower(email)) WHERE email IS NOT NULL
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_persons_tenant_email_unique`.execute(db);
  await sql`
    CREATE UNIQUE INDEX idx_persons_tenant_email_unique ON public.persons (tenant_id, lower(email))
      WHERE email IS NOT NULL AND TRIM(BOTH FROM email) <> ''
  `.execute(db);
}
