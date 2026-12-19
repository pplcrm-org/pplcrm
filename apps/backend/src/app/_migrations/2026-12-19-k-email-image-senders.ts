import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The senders whose remote images one user always wants to see in the inbox.
 *
 * Remote images are blocked by default, because loading one tells the sender that the message was
 * opened. A row here is one user's decision about one From address; nobody else is affected.
 *
 * `user_id` references `authusers` on the id alone, like every key to that table: its tenant_id may
 * be NULL, so (id, tenant_id) cannot be a target (see 2026-12-19-g).
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE public.email_image_senders (
      tenant_id     bigint NOT NULL,
      user_id       bigint NOT NULL,
      sender_email  text NOT NULL,
      created_at    timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT email_image_senders_pk PRIMARY KEY (tenant_id, user_id, sender_email),
      CONSTRAINT chk_email_image_senders_email
        CHECK (sender_email = lower(btrim(sender_email)) AND sender_email <> ''),
      CONSTRAINT fk_email_image_senders_tenant FOREIGN KEY (tenant_id)
        REFERENCES public.tenants(id) ON DELETE CASCADE,
      CONSTRAINT fk_email_image_senders_user FOREIGN KEY (user_id)
        REFERENCES public.authusers(id) ON DELETE CASCADE
    )
  `.execute(db);
  await sql`CREATE INDEX idx_email_image_senders_user ON public.email_image_senders (user_id)`.execute(db);

  await sql`ALTER TABLE public.email_image_senders ENABLE ROW LEVEL SECURITY`.execute(db);
  await sql`ALTER TABLE public.email_image_senders FORCE ROW LEVEL SECURITY`.execute(db);
  await sql`
    CREATE POLICY tenant_isolation ON public.email_image_senders
      USING (((NULLIF(current_setting('app.tenant_id'::text, true), ''::text) IS NULL)
        OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::bigint)))
      WITH CHECK (((NULLIF(current_setting('app.tenant_id'::text, true), ''::text) IS NULL)
        OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::bigint)))
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE IF EXISTS public.email_image_senders`.execute(db);
}
