import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/** The two reminder emails, and the payload key that names who each one is for. */
export const REMINDER_TARGET_KEYS = {
  'send-event-reminder': 'registrationId',
  'send-shift-reminder': 'shiftId',
} as const;

export type ReminderJobType = keyof typeof REMINDER_TARGET_KEYS;

export interface ReminderTarget {
  /** The registration or shift the reminder is for. */
  id: string;
  person_id: string;
}

/** The reminder goes out this long before the start. */
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;

/** Rows per INSERT, so that a very large event stays below Postgres's limit on bound parameters. */
const INSERT_CHUNK_SIZE = 1000;

/**
 * Replace the waiting reminders of one event after its start time changed or its reminders were
 * switched on. Someone whose last reminder was already sent for this same start time does not get
 * another one. Someone reminded of an earlier start time does, because that email is now wrong.
 *
 * The caller must hold the lock on the event row, so that nobody registers in between.
 *
 * What was sent is read from the finished jobs. They are kept for 7 days and a reminder goes out at
 * most one day before the start, so none is missing while it matters.
 */
export async function rescheduleReminders(
  trx: Transaction<Models>,
  input: {
    tenant_id: string;
    event_id: string;
    type: ReminderJobType;
    start_time: Date;
    /** Whether this save changed the start time. Decides how to read jobs queued without one. */
    start_changed: boolean;
    targets: ReminderTarget[];
  },
): Promise<void> {
  const { tenant_id, event_id, type } = input;
  const targetKey = REMINDER_TARGET_KEYS[type];
  const startIso = input.start_time.toISOString();
  const nowMs = Date.now();

  await trx
    .deleteFrom('background_jobs')
    .where('tenant_id', '=', tenant_id)
    .where('status', '=', 'pending')
    .where(sql`payload->>'type'`, '=', type)
    .where(sql`payload->>'eventId'`, '=', event_id)
    .execute();
  if (input.start_time.getTime() <= nowMs || input.targets.length === 0) return;

  const sent = await trx
    .selectFrom('background_jobs')
    .select([
      sql<string | null>`payload->>${sql.lit(targetKey)}`.as('target_id'),
      sql<string | null>`payload->>'startTime'`.as('start_time'),
    ])
    .where('tenant_id', '=', tenant_id)
    .where('status', 'in', ['completed', 'processing'])
    .where(sql`payload->>'type'`, '=', type)
    .where(sql`payload->>'eventId'`, '=', event_id)
    .orderBy('id', 'asc')
    .execute();
  /** The start time in each person's most recent reminder; null when the job did not record it. */
  const lastReminded = new Map<string, string | null>();
  for (const job of sent) if (job.target_id !== null) lastReminded.set(job.target_id, job.start_time);

  const alreadyReminded = (id: string): boolean => {
    const remindedOf = lastReminded.get(id);
    if (remindedOf === undefined) return false;
    return remindedOf === null ? !input.start_changed : remindedOf === startIso;
  };

  const runAt = new Date(Math.max(nowMs, input.start_time.getTime() - REMINDER_LEAD_MS));
  const jobs = input.targets
    .filter((target) => !alreadyReminded(target.id))
    .map((target) => ({
      tenant_id,
      queue: 'default',
      status: 'pending' as const,
      payload: JSON.stringify({
        type,
        [targetKey]: target.id,
        eventId: event_id,
        personId: target.person_id,
        tenantId: tenant_id,
        startTime: startIso,
      }),
      run_at: runAt,
    }));
  for (let i = 0; i < jobs.length; i += INSERT_CHUNK_SIZE) {
    await trx
      .insertInto('background_jobs')
      .values(jobs.slice(i, i + INSERT_CHUNK_SIZE))
      .execute();
  }
}
