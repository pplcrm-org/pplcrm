import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Messages that staff deleted for good from the shared inbox, so that a mailbox sync does not bring
 * them back. The message is still in Gmail or Outlook, and the sync knew an email only by its row.
 *
 * - `provider_message_id`: as in `emails.provider_message_id`, `google:<id>` or `ms:<id>`. A mailbox
 *   belongs to one campaign, so the campaign is part of the key.
 * - `internet_message_id` and `date_sent`: Outlook gives a message a new id when it is moved to another
 *   folder. The Message-ID header together with the time sent finds it again. The sender chooses the
 *   header, so it must never be used alone. It can be too long for a btree entry, so its index is a
 *   hash index.
 *
 * No subject, address or text is kept. Rows live as long as the mailbox is connected: whoever removes
 * the synced mail of a mailbox or a workspace removes these rows too.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE public.deleted_provider_messages (
      tenant_id            bigint NOT NULL,
      campaign_id          bigint NOT NULL,
      provider_message_id  text NOT NULL,
      internet_message_id  text,
      date_sent            timestamptz,
      deleted_at           timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT deleted_provider_messages_pkey PRIMARY KEY (tenant_id, campaign_id, provider_message_id),
      CONSTRAINT chk_deleted_provider_messages_provider CHECK (provider_message_id ~ '^(google|ms):.'),
      CONSTRAINT fk_deleted_provider_messages_tenant FOREIGN KEY (tenant_id)
        REFERENCES public.tenants(id) ON DELETE CASCADE,
      CONSTRAINT fk_deleted_provider_messages_campaign FOREIGN KEY (campaign_id, tenant_id)
        REFERENCES public.campaigns(id, tenant_id) ON DELETE CASCADE
    )
  `.execute(db);
  await sql`
    CREATE INDEX idx_deleted_provider_messages_internet_message_id
      ON public.deleted_provider_messages USING hash (internet_message_id) WHERE internet_message_id IS NOT NULL
  `.execute(db);

  await sql`ALTER TABLE public.deleted_provider_messages ENABLE ROW LEVEL SECURITY`.execute(db);
  await sql`ALTER TABLE public.deleted_provider_messages FORCE ROW LEVEL SECURITY`.execute(db);
  await sql`
    CREATE POLICY tenant_isolation ON public.deleted_provider_messages
      USING ((current_setting('app.all_tenants', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint))
      WITH CHECK ((current_setting('app.all_tenants', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint))
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE IF EXISTS public.deleted_provider_messages`.execute(db);
}
