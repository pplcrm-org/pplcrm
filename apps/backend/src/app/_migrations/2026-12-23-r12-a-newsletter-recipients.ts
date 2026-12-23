import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The addresses a newsletter was sent to. "Resend to people who did not open" may only write to these,
 * and nothing kept them: the send log holds counts, and delivery events are deleted after a time that
 * depends on the plan. The resend then wrote to people who joined the list later.
 *
 * One row per address the mail provider accepted. Copies made by a resend need no rows, because a
 * resend cannot be resent.
 *
 * Newsletters sent before this migration get the addresses still known from their events and from the
 * opens and clicks kept per person. An address with only a `dropped` event was never sent to and is
 * left out. Where events were already deleted the list is incomplete, so a resend of such a newsletter
 * reaches fewer people. It never reaches somebody who did not get the original.
 *
 * Copying the old addresses is the slowest part of this group of migrations, and all of them hold their
 * locks until the last one ends. So this file runs first, and the keys are added after the copy: until
 * then only the deletion of a newsletter has to wait.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE public.newsletter_recipients (
      tenant_id      bigint NOT NULL,
      newsletter_id  bigint NOT NULL,
      email          text NOT NULL
    )
  `.execute(db);

  // A newsletter deleted between the copy and its foreign key would make the key fail.
  await sql`SELECT id FROM public.newsletters FOR KEY SHARE`.execute(db);
  await fillFromHistory(db);
  await sql`
    ALTER TABLE public.newsletter_recipients
      ADD CONSTRAINT newsletter_recipients_pkey PRIMARY KEY (tenant_id, newsletter_id, email),
      ADD CONSTRAINT fk_newsletter_recipients_tenant FOREIGN KEY (tenant_id)
        REFERENCES public.tenants(id) ON DELETE CASCADE,
      ADD CONSTRAINT fk_newsletter_recipients_newsletter FOREIGN KEY (newsletter_id, tenant_id)
        REFERENCES public.newsletters(id, tenant_id) ON DELETE CASCADE
  `.execute(db);

  await sql`
    CREATE FUNCTION public.lowercase_newsletter_recipients_emails() RETURNS trigger LANGUAGE plpgsql AS
    'BEGIN NEW.email := lower(NEW.email); RETURN NEW; END'
  `.execute(db);
  await sql`
    CREATE TRIGGER trg_newsletter_recipients_lowercase_emails BEFORE INSERT OR UPDATE ON public.newsletter_recipients
    FOR EACH ROW WHEN (NEW.email <> lower(NEW.email))
    EXECUTE FUNCTION public.lowercase_newsletter_recipients_emails()
  `.execute(db);

  await sql`ALTER TABLE public.newsletter_recipients ENABLE ROW LEVEL SECURITY`.execute(db);
  await sql`ALTER TABLE public.newsletter_recipients FORCE ROW LEVEL SECURITY`.execute(db);
  await sql`
    CREATE POLICY tenant_isolation ON public.newsletter_recipients
      USING ((current_setting('app.all_tenants', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint))
      WITH CHECK ((current_setting('app.all_tenants', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint))
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE IF EXISTS public.newsletter_recipients`.execute(db);
  await sql`DROP FUNCTION IF EXISTS public.lowercase_newsletter_recipients_emails()`.execute(db);
}

/** Its own function so that the spec can run it without locking `tenants` and `newsletters`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fillFromHistory(db: Kysely<any>): Promise<void> {
  await sql`
    INSERT INTO public.newsletter_recipients (tenant_id, newsletter_id, email)
    SELECT known.tenant_id, known.newsletter_id, known.email
    FROM (
      SELECT tenant_id, newsletter_id, lower(email) AS email
      FROM public.newsletter_events WHERE event_type <> 'dropped'
      UNION
      SELECT tenant_id, newsletter_id, lower(email) FROM public.person_newsletter_engagements
    ) known
    JOIN public.newsletters n ON n.id = known.newsletter_id AND n.tenant_id = known.tenant_id
    WHERE n.resend_of_id IS NULL
  `.execute(db);
}
