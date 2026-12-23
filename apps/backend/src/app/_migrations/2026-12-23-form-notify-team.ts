import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Make the "Notify the team" switch of a form take effect. The form editor saved the switch in
 * `notify_team_on`, but the code that sends the alert reads `send_alert`, so switching it on sent
 * nothing. The editor now writes both columns; this gives the forms that already have the switch on
 * the alert they asked for.
 *
 * The other direction is left alone on purpose: donation forms, and forms made without the editor,
 * have `send_alert` on and `notify_team_on` off, and they must go on sending alerts.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`UPDATE public.web_forms SET send_alert = true WHERE notify_team_on AND NOT send_alert`.execute(db);
}

/** Nothing to undo: which forms were changed is not recorded, and the alert was asked for. */
export async function down(): Promise<void> {
  // Intentionally empty.
}
