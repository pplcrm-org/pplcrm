import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Newsletter images and profile pictures can only name a file of their own workspace, and a newsletter
 * image only a newsletter of its own workspace. See 2026-12-19-g-workspace-scoped-foreign-keys.
 *
 * `newsletter_images` was added after that migration with keys on the id alone; they are replaced.
 *
 * `profiles.tenant_id` may be NULL, and a two-column key checks nothing for such a row. So the profile
 * keeps its key on the id alone, and gets the two-column key beside it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE public.newsletter_images
      DROP CONSTRAINT fk_newsletter_images_file,
      DROP CONSTRAINT fk_newsletter_images_newsletter,
      ADD CONSTRAINT fk_newsletter_images_file FOREIGN KEY (file_id, tenant_id)
        REFERENCES public.files (id, tenant_id) ON DELETE RESTRICT,
      ADD CONSTRAINT fk_newsletter_images_newsletter FOREIGN KEY (newsletter_id, tenant_id)
        REFERENCES public.newsletters (id, tenant_id) ON DELETE SET NULL (newsletter_id)
  `.execute(db);
  await sql`
    ALTER TABLE public.profiles
      ADD CONSTRAINT fk_profiles_avatar_file_tenant FOREIGN KEY (avatar_file_id, tenant_id)
        REFERENCES public.files (id, tenant_id) ON DELETE SET NULL (avatar_file_id)
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE public.profiles DROP CONSTRAINT fk_profiles_avatar_file_tenant`.execute(db);
  await sql`
    ALTER TABLE public.newsletter_images
      DROP CONSTRAINT fk_newsletter_images_file,
      DROP CONSTRAINT fk_newsletter_images_newsletter,
      ADD CONSTRAINT fk_newsletter_images_file FOREIGN KEY (file_id)
        REFERENCES public.files (id) ON DELETE RESTRICT,
      ADD CONSTRAINT fk_newsletter_images_newsletter FOREIGN KEY (newsletter_id)
        REFERENCES public.newsletters (id) ON DELETE SET NULL
  `.execute(db);
}
