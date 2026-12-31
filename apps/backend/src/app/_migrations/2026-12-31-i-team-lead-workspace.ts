import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Deleting a user clears them as the lead of a team, in whichever workspace that team is.
 *
 * The key compares the user's id only, like every key to `authusers` (its tenant_id may be NULL, so it
 * cannot be part of a key), so the database accepts a lead of another workspace. The teams module
 * refuses one. A row that names one all the same must not stop the deletion of the lead's workspace,
 * which removes the teams of that workspace only and then its users.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.teams
      DROP CONSTRAINT IF EXISTS fk_teams_team_lead_user,
      ADD CONSTRAINT fk_teams_team_lead_user FOREIGN KEY (team_lead_user_id)
        REFERENCES public.authusers(id) ON DELETE SET NULL
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.teams
      DROP CONSTRAINT IF EXISTS fk_teams_team_lead_user,
      ADD CONSTRAINT fk_teams_team_lead_user FOREIGN KEY (team_lead_user_id) REFERENCES public.authusers(id)
  `.execute(db);
}
