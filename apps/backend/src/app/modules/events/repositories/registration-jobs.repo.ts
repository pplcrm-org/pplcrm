import type { Transaction } from 'kysely';
import { sql } from 'kysely';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** The `background_jobs` rows the events module writes: the confirmation and reminder emails of a registration. */
export class RegistrationJobsRepo extends BaseRepository<'background_jobs'> {
  constructor() {
    super('background_jobs');
  }

  /** Remove every reminder still waiting to be sent for one event. */
  public async deletePendingRemindersForEvent(input: { tenant_id: string; event_id: string }): Promise<void> {
    await this.db
      .deleteFrom('background_jobs')
      .where('tenant_id', '=', input.tenant_id)
      .where('status', '=', 'pending')
      .where(sql`payload->>'type'`, '=', 'send-event-reminder')
      .where(sql`payload->>'eventId'`, '=', input.event_id)
      .execute();
  }

  /** Remove the reminder still waiting to be sent for one registration. */
  public async deletePendingReminderForRegistration(input: {
    tenant_id: string;
    registration_id: string;
  }): Promise<void> {
    await this.db
      .deleteFrom('background_jobs')
      .where('tenant_id', '=', input.tenant_id)
      .where('status', '=', 'pending')
      .where(sql`payload->>'type'`, '=', 'send-event-reminder')
      .where(sql`payload->>'registrationId'`, '=', input.registration_id)
      .execute();
  }

  /** Remove the jobs of the given types still waiting to be sent for one registration. */
  public async deletePendingJobsForRegistration(
    trx: Transaction<Models>,
    input: { tenant_id: string; registration_id: string; types: readonly string[] },
  ): Promise<void> {
    await trx
      .deleteFrom('background_jobs')
      .where('tenant_id', '=', input.tenant_id)
      .where('status', '=', 'pending')
      .where(sql<string>`payload->>'type'`, 'in', input.types)
      .where(sql`payload->>'registrationId'`, '=', input.registration_id)
      .execute();
  }

  /** Queue one email job for a registration, to run at `run_at`. */
  public async queueRegistrationJob(
    input: {
      tenant_id: string;
      type: string;
      registration_id: string;
      event_id: string;
      person_id: string;
      run_at: Date;
    },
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
          type: input.type,
          registrationId: input.registration_id,
          eventId: input.event_id,
          personId: input.person_id,
          tenantId: input.tenant_id,
        }),
        run_at: input.run_at,
      })
      .execute();
  }
}
