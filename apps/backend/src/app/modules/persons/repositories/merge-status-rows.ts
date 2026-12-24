import { sql, type Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * Merging the child rows that a person may hold only one of (per event, or per automation) and that
 * carry a status. When both people have one, the row in the stronger state is kept whichever person
 * it belonged to, so merging never replaces a live sign-up with a cancelled one.
 */
export interface PersonMergeIds {
  tenant_id: string;
  target_id: string;
  source_id: string;
  user_id: string;
}

/** Strongest first: the same order the one-shift-per-volunteer migration used. */
const REGISTRATION_STATUS_ORDER = ['attended', 'registered', 'no_show', 'cancelled'] as const;
const SHIFT_STATUS_ORDER = ['attended', 'signed_up', 'no_show', 'cancelled'] as const;

/** Splits two rows for the same event into the one to keep and the one to drop. The target wins a tie. */
function pickStronger<S extends string, R extends { status: S }>(
  order: readonly S[],
  target: R,
  source: R,
): { kept: R; dropped: R } {
  return order.indexOf(source.status) < order.indexOf(target.status)
    ? { kept: source, dropped: target }
    : { kept: target, dropped: source };
}

/** Both notes, the kept row's first. The same text is not repeated. */
function combineNotes(kept: string | null, dropped: string | null): string | null {
  const notes = [kept, dropped].map((note) => note?.trim()).filter((note): note is string => !!note);
  return notes.length > 0 ? [...new Set(notes)].join('\n\n') : null;
}

/** Pairs the source's rows with the target's row for the same event. */
function pairByEvent<R extends { event_id: string; person_id: string }>(rows: R[], ids: PersonMergeIds): [R, R][] {
  const byEvent = new Map(
    rows.filter((row) => String(row.person_id) === String(ids.target_id)).map((row) => [String(row.event_id), row]),
  );
  return rows.flatMap((row): [R, R][] => {
    if (String(row.person_id) !== String(ids.source_id)) return [];
    const target = byEvent.get(String(row.event_id));
    return target ? [[target, row]] : [];
  });
}

/** Whether a fact recorded at `at` is newer than one recorded at `other`. A missing `other` is the oldest. */
function isRecordedLater(at: Date | string | null, other: Date | string | null): boolean {
  if (other == null) return true;
  return at != null && new Date(at).getTime() > new Date(other).getTime();
}

/**
 * campaign_person_facts: unique on (tenant_id, campaign_id, person_id). The target's support level and
 * voting status win. Where the target has none, the source's is kept, with who recorded it and when,
 * unless the target was set to Unknown after that. A later reset of the source's to Unknown is kept in
 * the same way, so that an older answer from a phone that was offline does not replace it.
 */
export async function mergeCampaignPersonFacts(trx: Transaction<Models>, ids: PersonMergeIds): Promise<void> {
  const rows = await trx
    .selectFrom('campaign_person_facts')
    .selectAll()
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', 'in', [ids.target_id, ids.source_id])
    .orderBy('id')
    .forUpdate()
    .execute();
  const targetByCampaign = new Map(
    rows.filter((row) => String(row.person_id) === String(ids.target_id)).map((row) => [String(row.campaign_id), row]),
  );

  for (const source of rows) {
    if (String(source.person_id) !== String(ids.source_id)) continue;
    const target = targetByCampaign.get(String(source.campaign_id));
    if (!target) continue;
    const support =
      target.support_level == null && isRecordedLater(source.support_recorded_at, target.support_recorded_at)
        ? {
            support_level: source.support_level,
            support_source: source.support_source,
            support_recorded_by: source.support_recorded_by,
            support_recorded_at: source.support_recorded_at,
          }
        : {};
    const voting =
      target.voting_status == null && isRecordedLater(source.voting_recorded_at, target.voting_recorded_at)
        ? {
            voting_status: source.voting_status,
            voting_source: source.voting_source,
            voting_recorded_by: source.voting_recorded_by,
            voting_recorded_at: source.voting_recorded_at,
          }
        : {};
    const missing = { ...support, ...voting };
    if (Object.keys(missing).length > 0) {
      await trx
        .updateTable('campaign_person_facts')
        .set({ ...missing, updatedby_id: ids.user_id, updated_at: sql`now()` })
        .where('tenant_id', '=', ids.tenant_id)
        .where('id', '=', target.id)
        .execute();
    }
    await trx
      .deleteFrom('campaign_person_facts')
      .where('tenant_id', '=', ids.tenant_id)
      .where('id', '=', source.id)
      .execute();
  }

  await trx
    .updateTable('campaign_person_facts')
    .set({ person_id: ids.target_id, updatedby_id: ids.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', '=', ids.source_id)
    .execute();
}

/** event_registrations: unique on (tenant_id, event_id, person_id). */
export async function mergeEventRegistrations(trx: Transaction<Models>, ids: PersonMergeIds): Promise<void> {
  const rows = await trx
    .selectFrom('event_registrations')
    .select(['id', 'event_id', 'person_id', 'status', 'ticket_type_id', 'checked_in_at', 'notes'])
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', 'in', [ids.target_id, ids.source_id])
    .orderBy('id')
    .forUpdate()
    .execute();

  for (const [target, source] of pairByEvent(rows, ids)) {
    const { kept, dropped } = pickStronger(REGISTRATION_STATUS_ORDER, target, source);
    // A check-in or ticket only counts from a registration that is as alive as the one kept: a
    // cancelled registration's must not reappear on a live one.
    const checkIns = [kept, ...(dropped.status === kept.status ? [dropped] : [])]
      .map((row) => row.checked_in_at)
      .filter((at) => at != null)
      .map((at) => new Date(at).getTime());
    const ticketTypeId = kept.ticket_type_id ?? (dropped.status === 'cancelled' ? null : dropped.ticket_type_id);

    await trx
      .deleteFrom('event_registrations')
      .where('tenant_id', '=', ids.tenant_id)
      .where('id', '=', dropped.id)
      .execute();
    await trx
      .updateTable('event_registrations')
      .set({
        person_id: ids.target_id,
        ticket_type_id: ticketTypeId,
        checked_in_at: checkIns.length > 0 ? new Date(Math.min(...checkIns)) : null,
        notes: combineNotes(kept.notes, dropped.notes),
        updatedby_id: ids.user_id,
        updated_at: sql`now()`,
      })
      .where('tenant_id', '=', ids.tenant_id)
      .where('id', '=', kept.id)
      .execute();
  }

  await trx
    .updateTable('event_registrations')
    .set({ person_id: ids.target_id, updatedby_id: ids.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', '=', ids.source_id)
    .execute();
}

/** volunteer_shifts: unique on (tenant_id, event_id, person_id). */
export async function mergeVolunteerShifts(trx: Transaction<Models>, ids: PersonMergeIds): Promise<void> {
  const rows = await trx
    .selectFrom('volunteer_shifts')
    .select(['id', 'event_id', 'person_id', 'status', 'hours_worked', 'notes'])
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', 'in', [ids.target_id, ids.source_id])
    .orderBy('id')
    .forUpdate()
    .execute();

  for (const [target, source] of pairByEvent(rows, ids)) {
    const { kept, dropped } = pickStronger(SHIFT_STATUS_ORDER, target, source);
    const hours = [kept.hours_worked, dropped.hours_worked].filter((h) => h != null).map(Number);

    await trx
      .deleteFrom('volunteer_shifts')
      .where('tenant_id', '=', ids.tenant_id)
      .where('id', '=', dropped.id)
      .execute();
    await trx
      .updateTable('volunteer_shifts')
      .set({
        person_id: ids.target_id,
        // The larger figure, not the sum: both rows describe the same shift.
        hours_worked: hours.length > 0 ? Math.max(...hours) : null,
        notes: combineNotes(kept.notes, dropped.notes),
        updatedby_id: ids.user_id,
        updated_at: sql`now()`,
      })
      .where('tenant_id', '=', ids.tenant_id)
      .where('id', '=', kept.id)
      .execute();
  }

  await trx
    .updateTable('volunteer_shifts')
    .set({ person_id: ids.target_id, updatedby_id: ids.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', '=', ids.source_id)
    .execute();
}

/**
 * workflow_enrollments: unique on (tenant_id, workflow_id, person_id) among ACTIVE rows only, so
 * finished enrollments all move over as history. When both people are part-way through the same
 * automation, the one furthest along keeps running and the other is cancelled (the rule of the
 * one-active-enrollment migration), so nobody gets the same steps twice.
 */
export async function mergeWorkflowEnrollments(trx: Transaction<Models>, ids: PersonMergeIds): Promise<void> {
  const active = await trx
    .selectFrom('workflow_enrollments')
    .select(['id', 'workflow_id', 'person_id', 'current_step_number'])
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', 'in', [ids.target_id, ids.source_id])
    .where('status', '=', 'active')
    .orderBy('id')
    .forUpdate()
    .execute();

  const targetByWorkflow = new Map(
    active
      .filter((row) => String(row.person_id) === String(ids.target_id))
      .map((row) => [String(row.workflow_id), row]),
  );
  for (const source of active) {
    if (String(source.person_id) !== String(ids.source_id)) continue;
    const target = targetByWorkflow.get(String(source.workflow_id));
    if (!target) continue;
    const behind = Number(source.current_step_number) > Number(target.current_step_number) ? target : source;
    await trx
      .updateTable('workflow_enrollments')
      .set({ status: 'cancelled', next_run_at: null, updated_at: sql`now()` })
      .where('tenant_id', '=', ids.tenant_id)
      .where('id', '=', behind.id)
      .execute();
  }

  await trx
    .updateTable('workflow_enrollments')
    .set({ person_id: ids.target_id, updated_at: sql`now()` })
    .where('tenant_id', '=', ids.tenant_id)
    .where('person_id', '=', ids.source_id)
    .execute();
}
