import type { Transaction } from 'kysely';
import { sql } from 'kysely';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** The `background_jobs` rows the volunteer-events module writes: shift reminders and the signup notification. */
export class ShiftReminderJobsRepo extends BaseRepository<'background_jobs'> {
  constructor() {
    super('background_jobs');
  }

  /** Remove every reminder still waiting to be sent for one volunteer event. */
  public async deletePendingRemindersForEvent(input: { tenant_id: string; event_id: string }): Promise<void> {
    await this.db
      .deleteFrom('background_jobs')
      .where('tenant_id', '=', input.tenant_id)
      .where('status', '=', 'pending')
      .where(sql`payload->>'type'`, '=', 'send-shift-reminder')
      .where(sql`payload->>'eventId'`, '=', input.event_id)
      .execute();
  }

  /** Remove the reminder still waiting to be sent for one shift. */
  public async deletePendingReminderForShift(
    input: { tenant_id: string; shift_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    const db = trx || this.db;
    await db
      .deleteFrom('background_jobs')
      .where('tenant_id', '=', input.tenant_id)
      .where('status', '=', 'pending')
      .where(sql`payload->>'type'`, '=', 'send-shift-reminder')
      .where(sql`payload->>'shiftId'`, '=', input.shift_id)
      .execute();
  }

  /** Queue the reminder email for one shift, to run at `run_at`. */
  public async queueShiftReminder(
    input: { tenant_id: string; shift_id: string; event_id: string; person_id: string; run_at: Date },
    trx?: Transaction<Models>,
  ): Promise<void> {
    const db = trx || this.db;
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-shift-reminder',
          shiftId: input.shift_id,
          eventId: input.event_id,
          personId: input.person_id,
          tenantId: input.tenant_id,
        }),
        run_at: input.run_at,
      })
      .execute();
  }

  /** Queue the emails that follow a public signup. Runs now. */
  public async queueSignupNotification(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      event_id: string;
      email: string;
      first_name: string | null;
      last_name: string | null;
      mobile: string | null;
      notes: string | null;
    },
  ): Promise<void> {
    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-form-notifications',
          eventId: input.event_id,
          tenantId: input.tenant_id,
          email: input.email,
          firstName: input.first_name,
          lastName: input.last_name,
          mobile: input.mobile,
          notes: input.notes,
        }),
        run_at: new Date(),
      })
      .execute();
  }
}
