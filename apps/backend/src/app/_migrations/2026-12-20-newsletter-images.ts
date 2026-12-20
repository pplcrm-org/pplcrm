import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Images uploaded into a newsletter or automation email, served to recipients without sign-in.
 *
 * A row here is what makes a stored file publicly readable: the public route
 * (`/api/newsletter-images/<public_id>.<ext>`) looks up this table and nothing else, so a file
 * that only exists in `files` can never be reached through it. A separate table is needed because
 * uploads are sha256-deduplicated: `files.registerFile` may return a row another feature already
 * owns, so a tag on `files` cannot say "this row is a newsletter image".
 *
 * - `public_id`: 22 base64url characters (128 random bits). Globally unique, because the public
 *   route resolves it before any workspace is known. Kept in plain text: it is printed in every
 *   email that shows the image and grants nothing but reading that image.
 * - `content_type`: decided on the server from the file's first bytes, never from the browser.
 * - `file_id` is RESTRICT: the file row must outlive every image row that serves it. The Files
 *   page refuses the delete through lib/file-references.ts before Postgres would.
 * - `newsletter_id` records where the image was first uploaded, for information only. An image
 *   belongs to the workspace: copies of a newsletter and automation steps can use it too.
 * - `first_sent_at` is set the first time any send includes the image. From then on it is kept for
 *   as long as the workspace exists, because a sent email cannot be recalled.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE public.newsletter_images (
      id             bigserial PRIMARY KEY,
      tenant_id      bigint NOT NULL,
      public_id      text NOT NULL,
      file_id        bigint NOT NULL,
      content_type   text NOT NULL,
      size_bytes     bigint NOT NULL,
      newsletter_id  bigint,
      first_sent_at  timestamptz,
      createdby_id   bigint,
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_newsletter_images_public_id UNIQUE (public_id),
      CONSTRAINT chk_newsletter_images_public_id CHECK (public_id ~ '^[A-Za-z0-9_-]{22}$'),
      CONSTRAINT chk_newsletter_images_content_type
        CHECK (content_type IN ('image/jpeg', 'image/png', 'image/gif')),
      CONSTRAINT chk_newsletter_images_size CHECK (size_bytes > 0),
      CONSTRAINT fk_newsletter_images_tenant FOREIGN KEY (tenant_id)
        REFERENCES public.tenants(id) ON DELETE CASCADE,
      CONSTRAINT fk_newsletter_images_file FOREIGN KEY (file_id)
        REFERENCES public.files(id) ON DELETE RESTRICT,
      CONSTRAINT fk_newsletter_images_newsletter FOREIGN KEY (newsletter_id)
        REFERENCES public.newsletters(id) ON DELETE SET NULL,
      CONSTRAINT fk_newsletter_images_createdby FOREIGN KEY (createdby_id)
        REFERENCES public.authusers(id) ON DELETE SET NULL
    )
  `.execute(db);
  await sql`CREATE INDEX idx_newsletter_images_tenant_created ON public.newsletter_images (tenant_id, created_at)`.execute(
    db,
  );
  await sql`CREATE INDEX idx_newsletter_images_file ON public.newsletter_images (file_id)`.execute(db);
  await sql`CREATE INDEX idx_newsletter_images_newsletter ON public.newsletter_images (newsletter_id)`.execute(db);
  await sql`CREATE INDEX idx_newsletter_images_createdby ON public.newsletter_images (createdby_id)`.execute(db);

  await sql`ALTER TABLE public.newsletter_images ENABLE ROW LEVEL SECURITY`.execute(db);
  await sql`ALTER TABLE public.newsletter_images FORCE ROW LEVEL SECURITY`.execute(db);
  await sql`
    CREATE POLICY tenant_isolation ON public.newsletter_images
      USING ((current_setting('app.all_tenants', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint))
      WITH CHECK ((current_setting('app.all_tenants', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint))
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE IF EXISTS public.newsletter_images`.execute(db);
}
