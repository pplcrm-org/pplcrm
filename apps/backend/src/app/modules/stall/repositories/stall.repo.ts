import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { StallReviewReason } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

/** A stall link as the server works with it. */
export interface StallLink {
  id: string;
  tenant_id: string;
  form_id: string;
  join_code_id: string;
  label: string | null;
  revoked_at: Date | null;
}

/** What the stall code needs to know about the form of a link. */
export interface StallForm {
  id: string;
  slug: string;
  name: string;
  status: string;
  form_type: string;
  campaign_id: string | null;
}

export interface StallLinkListRow extends StallLink {
  code: string;
  created_at: Date;
  waiting: number;
  last_reported_at: Date | null;
  pending_review: number;
}

export interface StallReviewEntry {
  id: string;
  tenant_id: string;
  stall_link_id: string;
  form_id: string;
  op_id: string;
  answers: Record<string, string>;
  submitted_at: Date;
  reason_code: StallReviewReason;
  reason: string;
  session_id: string | null;
  volunteer_person_id: string | null;
  status: 'pending' | 'accepted' | 'discarded';
  created_at: Date;
}

export interface StallReviewListRow extends StallReviewEntry {
  link_label: string | null;
  volunteer_first_name: string | null;
  volunteer_last_name: string | null;
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function toDateOrNull(value: unknown): Date | null {
  return value == null ? null : toDate(value);
}

/** Stored answers are a flat object of texts; anything else reads as no answers. */
function toAnswers(value: unknown): Record<string, string> {
  const parsed: unknown = typeof value === 'string' ? safeJson(value) : value;
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const answers: Record<string, string> = {};
  for (const [key, answer] of Object.entries(parsed)) {
    if (typeof answer === 'string') answers[key] = answer;
  }
  return answers;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function toLink(row: {
  id: unknown;
  tenant_id: unknown;
  form_id: unknown;
  join_code_id: unknown;
  label: unknown;
  revoked_at: unknown;
}): StallLink {
  return {
    id: String(row.id),
    tenant_id: String(row.tenant_id),
    form_id: String(row.form_id),
    join_code_id: String(row.join_code_id),
    label: row.label == null ? null : String(row.label),
    revoked_at: toDateOrNull(row.revoked_at),
  };
}

function toReview(row: Record<string, unknown>): StallReviewEntry {
  return {
    id: String(row['id']),
    tenant_id: String(row['tenant_id']),
    stall_link_id: String(row['stall_link_id']),
    form_id: String(row['form_id']),
    op_id: String(row['op_id']),
    answers: toAnswers(row['answers']),
    submitted_at: toDate(row['submitted_at']),
    reason_code: row['reason_code'] as StallReviewReason,
    reason: String(row['reason']),
    session_id: row['session_id'] == null ? null : String(row['session_id']),
    volunteer_person_id: row['volunteer_person_id'] == null ? null : String(row['volunteer_person_id']),
    status: row['status'] as StallReviewEntry['status'],
    created_at: toDate(row['created_at']),
  };
}

/**
 * Sign-up sheet links, what their tablets report, the entries waiting for a staff decision, and the
 * ledger row that makes a second upload of one entry do nothing.
 */
export class StallRepo extends BaseRepository<'stall_links'> {
  constructor() {
    super('stall_links');
  }

  public async createLink(
    input: { tenant_id: string; form_id: string; join_code_id: string; label: string | null; user_id: string },
    trx: Transaction<Models>,
  ): Promise<string> {
    const row = await trx
      .insertInto('stall_links')
      .values({
        tenant_id: input.tenant_id,
        form_id: input.form_id,
        join_code_id: input.join_code_id,
        label: input.label,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  public async findByJoinCode(input: { tenant_id: string; join_code_id: string }): Promise<StallLink | null> {
    const row = await this.getSelect()
      .select(['id', 'tenant_id', 'form_id', 'join_code_id', 'label', 'revoked_at'])
      .where('tenant_id', '=', input.tenant_id)
      .where('join_code_id', '=', input.join_code_id)
      .executeTakeFirst();
    return row ? toLink(row) : null;
  }

  public async findById(input: { tenant_id: string; id: string }): Promise<StallLink | null> {
    const row = await this.getSelect()
      .select(['id', 'tenant_id', 'form_id', 'join_code_id', 'label', 'revoked_at'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return row ? toLink(row) : null;
  }

  public async findForm(input: { tenant_id: string; form_id: string }): Promise<StallForm | null> {
    const row = await this.db
      .selectFrom('web_forms')
      .select(['id', 'slug', 'name', 'status', 'form_type', 'campaign_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.form_id)
      .executeTakeFirst();
    if (!row) return null;
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      status: String(row.status),
      form_type: String(row.form_type),
      campaign_id: row.campaign_id == null ? null : String(row.campaign_id),
    };
  }

  /** The links of one form, newest first, with what their tablets last reported. */
  public async listForForm(input: { tenant_id: string; form_id: string }): Promise<StallLinkListRow[]> {
    const rows = await this.db
      .selectFrom('stall_links')
      .innerJoin('campaign_join_codes', (join) =>
        join
          .onRef('campaign_join_codes.id', '=', 'stall_links.join_code_id')
          .on('campaign_join_codes.tenant_id', '=', input.tenant_id),
      )
      .where('stall_links.tenant_id', '=', input.tenant_id)
      .where('stall_links.form_id', '=', input.form_id)
      .select((eb) => [
        'stall_links.id as id',
        'stall_links.tenant_id as tenant_id',
        'stall_links.form_id as form_id',
        'stall_links.join_code_id as join_code_id',
        'stall_links.label as label',
        'stall_links.revoked_at as revoked_at',
        'stall_links.created_at as created_at',
        'campaign_join_codes.code as code',
        eb
          .selectFrom('stall_devices')
          .select((e) => e.fn.coalesce(e.fn.sum<string>('stall_devices.waiting'), sql<string>`0`).as('n'))
          .whereRef('stall_devices.stall_link_id', '=', 'stall_links.id')
          .where('stall_devices.tenant_id', '=', input.tenant_id)
          .as('waiting'),
        eb
          .selectFrom('stall_devices')
          .select((e) => e.fn.max('stall_devices.reported_at').as('at'))
          .whereRef('stall_devices.stall_link_id', '=', 'stall_links.id')
          .where('stall_devices.tenant_id', '=', input.tenant_id)
          .as('last_reported_at'),
        eb
          .selectFrom('stall_review_entries')
          .select((e) => e.fn.countAll<string>().as('n'))
          .whereRef('stall_review_entries.stall_link_id', '=', 'stall_links.id')
          .where('stall_review_entries.tenant_id', '=', input.tenant_id)
          .where('stall_review_entries.status', '=', 'pending')
          .as('pending_review'),
      ])
      .orderBy('stall_links.created_at', 'desc')
      .orderBy('stall_links.id', 'desc')
      .execute();
    return rows.map((row) => ({
      ...toLink(row),
      code: String(row.code),
      created_at: toDate(row.created_at),
      waiting: Number(row.waiting ?? 0),
      last_reported_at: toDateOrNull(row.last_reported_at),
      pending_review: Number(row.pending_review ?? 0),
    }));
  }

  /** Turns a link off. Keeps the first time when called twice. Returns whether this call did it. */
  public async revoke(
    input: { tenant_id: string; id: string; user_id: string },
    trx: Transaction<Models>,
  ): Promise<boolean> {
    const row = await this.getUpdate(trx)
      .set({ revoked_at: new Date(), revokedby_id: input.user_id, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('revoked_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Stores how many entries one tablet says it still holds. */
  public async reportWaiting(input: {
    tenant_id: string;
    stall_link_id: string;
    session_id: string;
    waiting: number;
  }): Promise<void> {
    await this.db
      .insertInto('stall_devices')
      .values({
        tenant_id: input.tenant_id,
        stall_link_id: input.stall_link_id,
        session_id: input.session_id,
        waiting: input.waiting,
      })
      .onConflict((oc) =>
        oc
          .columns(['tenant_id', 'stall_link_id', 'session_id'])
          .doUpdateSet({ waiting: input.waiting, reported_at: new Date() }),
      )
      .execute();
  }

  /** Entries the tablets of one volunteer last said they still hold, over all links. */
  public async waitingForVolunteer(input: { tenant_id: string; volunteer_id: string }): Promise<number> {
    const row = await this.db
      .selectFrom('stall_devices')
      .innerJoin('companion_sessions', (join) =>
        join
          .onRef('companion_sessions.id', '=', 'stall_devices.session_id')
          .on('companion_sessions.tenant_id', '=', input.tenant_id),
      )
      .where('stall_devices.tenant_id', '=', input.tenant_id)
      .where('companion_sessions.volunteer_id', '=', input.volunteer_id)
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('stall_devices.waiting'), sql<string>`0`).as('n'))
      .executeTakeFirst();
    return Number(row?.n ?? 0);
  }

  /** The admins and owners who can sign in. Same rule as the notice about a volunteer waiting for approval. */
  public async findActiveAdminIds(trx: Transaction<Models>, tenant_id: string): Promise<string[]> {
    const rows = await trx
      .selectFrom('authusers')
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('role', 'in', ['admin', 'owner'])
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .execute();
    return rows.map((row) => String(row.id));
  }

  /**
   * Writes the ledger row of one entry. False when the row was there already: the entry was applied
   * by an earlier upload, and this one must write nothing.
   */
  public async claimOp(trx: Transaction<Models>, input: { tenant_id: string; op_id: string }): Promise<boolean> {
    const row = await trx
      .insertInto('companion_ops')
      .values({ tenant_id: input.tenant_id, op_id: input.op_id, scope: 'stall' })
      .onConflict((oc) => oc.columns(['tenant_id', 'op_id']).doNothing())
      .returning('op_id')
      .executeTakeFirst();
    return row !== undefined;
  }

  public async insertReview(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      stall_link_id: string;
      form_id: string;
      op_id: string;
      answers: Record<string, string>;
      submitted_at: Date;
      reason_code: StallReviewReason;
      reason: string;
      session_id: string | null;
      volunteer_person_id: string | null;
    },
  ): Promise<void> {
    await trx
      .insertInto('stall_review_entries')
      .values({ ...input, answers: JSON.stringify(input.answers) })
      .execute();
  }

  public async countPendingReview(input: { tenant_id: string; stall_link_id: string }): Promise<number> {
    const row = await this.db
      .selectFrom('stall_review_entries')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', input.tenant_id)
      .where('stall_link_id', '=', input.stall_link_id)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    return Number(row?.n ?? 0);
  }

  /** The entries of one form that wait for a staff decision, oldest first. */
  public async listPendingReview(input: { tenant_id: string; form_id: string }): Promise<StallReviewListRow[]> {
    const rows = await this.db
      .selectFrom('stall_review_entries')
      .innerJoin('stall_links', (join) =>
        join
          .onRef('stall_links.id', '=', 'stall_review_entries.stall_link_id')
          .on('stall_links.tenant_id', '=', input.tenant_id),
      )
      .leftJoin('persons', (join) =>
        join
          .onRef('persons.id', '=', 'stall_review_entries.volunteer_person_id')
          .on('persons.tenant_id', '=', input.tenant_id),
      )
      .where('stall_review_entries.tenant_id', '=', input.tenant_id)
      .where('stall_review_entries.form_id', '=', input.form_id)
      .where('stall_review_entries.status', '=', 'pending')
      .select([
        'stall_review_entries.id as id',
        'stall_review_entries.tenant_id as tenant_id',
        'stall_review_entries.stall_link_id as stall_link_id',
        'stall_review_entries.form_id as form_id',
        'stall_review_entries.op_id as op_id',
        'stall_review_entries.answers as answers',
        'stall_review_entries.submitted_at as submitted_at',
        'stall_review_entries.reason_code as reason_code',
        'stall_review_entries.reason as reason',
        'stall_review_entries.session_id as session_id',
        'stall_review_entries.volunteer_person_id as volunteer_person_id',
        'stall_review_entries.status as status',
        'stall_review_entries.created_at as created_at',
        'stall_links.label as link_label',
        'persons.first_name as volunteer_first_name',
        'persons.last_name as volunteer_last_name',
      ])
      .orderBy('stall_review_entries.submitted_at', 'asc')
      .orderBy('stall_review_entries.id', 'asc')
      .limit(500)
      .execute();
    return rows.map((row) => ({
      ...toReview(row),
      link_label: row.link_label == null ? null : String(row.link_label),
      volunteer_first_name: row.volunteer_first_name == null ? null : String(row.volunteer_first_name),
      volunteer_last_name: row.volunteer_last_name == null ? null : String(row.volunteer_last_name),
    }));
  }

  public async findReview(input: { tenant_id: string; id: string }): Promise<StallReviewEntry | null> {
    const row = await this.db
      .selectFrom('stall_review_entries')
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return row ? toReview(row) : null;
  }

  /**
   * Marks a waiting entry as decided. False when it was decided already, so that two people who
   * accept one entry at the same moment make one response.
   */
  public async decideReview(
    input: {
      tenant_id: string;
      id: string;
      user_id: string;
      status: 'accepted' | 'discarded';
      answers: Record<string, string>;
    },
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    const row = await (trx ?? this.db)
      .updateTable('stall_review_entries')
      .set({
        status: input.status,
        answers: JSON.stringify(input.answers),
        decidedby_id: input.user_id,
        decided_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('status', '=', 'pending')
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }
}
