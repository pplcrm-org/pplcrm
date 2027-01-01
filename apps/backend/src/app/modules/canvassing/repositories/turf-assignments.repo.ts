import { randomBytes } from 'node:crypto';

import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import { textableNumber } from '@common';

import { hashToken } from '../../../lib/token-hash';
import { BaseRepository } from '../../../lib/base.repo';
import { pinnedCampaignId, runAcrossTenants } from '../../../lib/tenant-context';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

export interface ResolvedAssignment {
  id: string;
  tenant_id: string;
  turf_id: string;
  team_id: string | null;
  status: string;
  /** Real CRM account that deployed this Companion — the responsible actor for
   *  synced knocks (§22.7: honest attribution, never a fabricated user). */
  created_by: string;
  /** The person this link belongs to — the companion access layer verifies against them. */
  volunteer_person_id: string | null;
  /** Optional hard expiry for the capability link. */
  expires_at: Date | null;
}

/** One volunteer currently walking a turf. Several may share one turf (§13: group canvassing). */
export interface TurfCanvasser {
  assignment_id: string;
  person_id: string;
  name: string;
  team_id: string | null;
  team_name: string | null;
  assigned_at: string | null;
  expires_at: string | null;
}

/** Someone who can be put on a turf: which turfs they hold now, and how a link would reach them. */
export interface AssignableVolunteer {
  person_id: string;
  name: string;
  turfs: { id: string; name: string }[];
  can_email: boolean;
  can_text: boolean;
}

/** One answer of the volunteer picker. `total` counts everyone who matches, not only `rows`. */
export interface AssignableVolunteers {
  rows: AssignableVolunteer[];
  total: number;
}

/**
 * False for an assignment whose turf belongs to an archived campaign. The volunteer's access stops
 * while the campaign is archived; the row stays active, so unarchiving gives the access back.
 */
const CAMPAIGN_NOT_ARCHIVED = sql<boolean>`NOT EXISTS (
  SELECT 1 FROM turfs
  JOIN campaigns ON campaigns.id = turfs.campaign_id AND campaigns.tenant_id = turfs.tenant_id
  WHERE turfs.id = turf_assignments.turf_id
    AND turfs.tenant_id = turf_assignments.tenant_id
    AND campaigns.status = 'archived'
)`;

/** True once the assignment's end time has passed. The row keeps the status 'active'. */
export function assignmentExpired(assignment: { expires_at: Date | null }): boolean {
  return assignment.expires_at != null && assignment.expires_at < new Date();
}

/** A high-entropy, URL-safe Companion token (the bearer credential). */
export function generateTurfToken(): string {
  return randomBytes(24).toString('base64url');
}

export class TurfAssignmentsRepo extends BaseRepository<'turf_assignments'> {
  constructor() {
    super('turf_assignments');
  }

  /**
   * This volunteer's live assignment on one turf — the membership check behind every
   * session-first request. Tenant-scoped, unlike `resolveByToken`, because the caller
   * already knows the tenant from their session.
   *
   * `usable_only` leaves out an assignment in an archived campaign. Pass it wherever the answer lets
   * the volunteer read or write; leave it out to ask whether the row exists. An expired assignment is
   * returned either way: check it with `assignmentExpired`.
   */
  public async findActiveForVolunteer(
    input: { tenant_id: string; turf_id: string; volunteer_person_id: string; usable_only?: boolean },
    trx?: Transaction<Models>,
  ): Promise<ResolvedAssignment | null> {
    const row = await this.getSelect(trx)
      .select(['id', 'tenant_id', 'turf_id', 'team_id', 'status', 'createdby_id', 'volunteer_person_id', 'expires_at'])
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('volunteer_person_id', '=', input.volunteer_person_id)
      .where('status', '=', 'active')
      .$if(input.usable_only === true, (qb) => qb.where(CAMPAIGN_NOT_ARCHIVED))
      .executeTakeFirst();
    return row ? this.toResolved(row) : null;
  }

  /** Whether this volunteer ever had an assignment, of any status, on a turf that is now retired. */
  public async wasOnRetiredTurf(input: {
    tenant_id: string;
    turf_id: string;
    volunteer_person_id: string;
  }): Promise<boolean> {
    const row = await this.getSelect()
      .innerJoin('turfs', (join) =>
        join
          .onRef('turfs.id', '=', 'turf_assignments.turf_id')
          .onRef('turfs.tenant_id', '=', 'turf_assignments.tenant_id'),
      )
      .select('turf_assignments.id')
      .where('turf_assignments.tenant_id', '=', input.tenant_id)
      .where('turf_assignments.turf_id', '=', input.turf_id)
      .where('turf_assignments.volunteer_person_id', '=', input.volunteer_person_id)
      .where('turfs.status', '=', 'retired')
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Every turf this volunteer is assigned to, except those of an archived campaign. An expired
   * assignment is included and marked: the volunteer cannot open that turf, but it still says which
   * campaign they belong to.
   */
  public async activeTurfsForVolunteer(
    input: { tenant_id: string; volunteer_person_id: string },
    trx?: Transaction<Models>,
  ): Promise<{ turf_id: string; expired: boolean }[]> {
    const rows = await this.getSelect(trx)
      .select(['turf_id', 'expires_at'])
      .where('tenant_id', '=', input.tenant_id)
      .where('volunteer_person_id', '=', input.volunteer_person_id)
      .where('status', '=', 'active')
      .where(CAMPAIGN_NOT_ARCHIVED)
      .execute();
    return rows.map((r) => ({ turf_id: String(r.turf_id), expired: assignmentExpired(r) }));
  }

  /**
   * Whether this volunteer's place is in an archived campaign: they are assigned to one of its turfs, or
   * were until the turf was retired, which archiving does to every delivery outing.
   */
  public async placedInArchivedCampaign(
    input: { tenant_id: string; volunteer_person_id: string },
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    const row = await this.getSelect(trx)
      .innerJoin('turfs', (join) =>
        join
          .onRef('turfs.id', '=', 'turf_assignments.turf_id')
          .onRef('turfs.tenant_id', '=', 'turf_assignments.tenant_id'),
      )
      .innerJoin('campaigns', (join) =>
        join
          .onRef('campaigns.id', '=', 'turfs.campaign_id')
          .onRef('campaigns.tenant_id', '=', 'turf_assignments.tenant_id'),
      )
      .select('turf_assignments.id')
      .where('turf_assignments.tenant_id', '=', input.tenant_id)
      .where('turf_assignments.volunteer_person_id', '=', input.volunteer_person_id)
      .where('campaigns.status', '=', 'archived')
      .where((eb) => eb.or([eb('turf_assignments.status', '=', 'active'), eb('turfs.status', '=', 'retired')]))
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  public async create(
    input: {
      tenant_id: string;
      turf_id: string;
      team_id: string | null;
      token: string;
      user_id: string;
      volunteer_person_id: string;
      expires_at: Date | null;
    },
    trx?: Transaction<Models>,
  ): Promise<string> {
    const row = {
      tenant_id: input.tenant_id,
      turf_id: input.turf_id,
      team_id: input.team_id,
      token_hash: hashToken(input.token),
      status: 'active',
      volunteer_person_id: input.volunteer_person_id,
      expires_at: input.expires_at,
      createdby_id: input.user_id,
      updatedby_id: input.user_id,
    } as OperationDataType<'turf_assignments', 'insert'>;
    const created = await this.getInsert(trx).values(row).returning('id').executeTakeFirst();
    return String(created?.id ?? '');
  }

  /**
   * Retire EVERY active link on a turf. Used when the turf itself is retired.
   *
   * Do NOT call this on assignment: a turf can hold several volunteers at once
   * (a group walking it together), so evicting the others is exactly the bug
   * `revokeForVolunteer` exists to avoid.
   */
  public async revokeForTurf(
    input: { tenant_id: string; turf_id: string; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({ status: 'revoked', updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('status', '=', 'active')
      .execute();
  }

  /**
   * Retire one volunteer's link on one turf, leaving everyone else on it untouched.
   *
   * This backs both "remove them from the roster" and "re-issue their link" — the
   * latter revokes then creates, because the raw token is hashed and can never be
   * re-displayed (see the 2026-07-27 token-hash migration).
   */
  public async revokeForVolunteer(
    input: { tenant_id: string; turf_id: string; volunteer_person_id: string; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({ status: 'revoked', updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('volunteer_person_id', '=', input.volunteer_person_id)
      .where('status', '=', 'active')
      .execute();
  }

  /**
   * The people an organizer can put on a turf, those without a turf first.
   *
   * A volunteer is anyone with a volunteer standing, the rule of the built-in "All Volunteers" list,
   * or anyone who was let into the volunteer app. `person_ids` names people outright and then ignores
   * the other two filters. Someone who has died is never offered.
   */
  public async findAssignable(input: {
    tenant_id: string;
    everyone: boolean;
    limit: number;
    person_ids?: string[];
    search?: string;
  }): Promise<AssignableVolunteers> {
    const search = this.normalizeSearch(input.search);
    const name = sql<string>`concat_ws(' ', nullif(btrim(persons.first_name), ''), nullif(btrim(persons.last_name), ''))`;
    const onTurf = sql<boolean>`EXISTS (
      SELECT 1 FROM turf_assignments ta
      JOIN turfs ON turfs.id = ta.turf_id AND turfs.tenant_id = ta.tenant_id
      WHERE ta.tenant_id = persons.tenant_id AND ta.volunteer_person_id = persons.id
        AND ta.status = 'active' AND turfs.status <> 'retired'
    )`;

    let query = this.db
      .selectFrom('persons')
      .where('persons.tenant_id', '=', input.tenant_id)
      .where('persons.deceased_at', 'is', null);
    if (input.person_ids) {
      if (input.person_ids.length === 0) return { rows: [], total: 0 };
      query = query.where('persons.id', 'in', input.person_ids);
    } else {
      if (!input.everyone) {
        query = query.where(
          sql<boolean>`(persons.volunteer_status IS NOT NULL OR EXISTS (
            SELECT 1 FROM companion_volunteers cv
            WHERE cv.tenant_id = persons.tenant_id AND cv.person_id = persons.id AND cv.status = 'approved'
          ))`,
        );
      }
      if (search) {
        query = query.where(
          sql<boolean>`(${name} ILIKE ${search} OR persons.email ILIKE ${search} OR persons.mobile ILIKE ${search})`,
        );
      }
    }

    const people = await query
      .select(['persons.id as id', 'persons.email as email', 'persons.mobile as mobile'])
      .select([name.as('name'), sql<string>`count(*) OVER ()`.as('total')])
      .orderBy(onTurf)
      .orderBy(sql`lower(${name})`)
      .orderBy('persons.id')
      .limit(input.limit)
      .execute();
    const turfs = await this.turfsByPerson(
      input.tenant_id,
      people.map((p) => String(p.id)),
    );

    return {
      rows: people.map((p) => ({
        person_id: String(p.id),
        name: p.name || 'Unnamed person',
        turfs: turfs.get(String(p.id)) ?? [],
        can_email: Boolean(p.email?.trim()),
        can_text: textableNumber(p.mobile) != null,
      })),
      total: Number(people[0]?.total ?? 0),
    };
  }

  /** The turfs in use that each person is on. Someone limited to one campaign sees that campaign's turfs only. */
  private async turfsByPerson(
    tenant_id: string,
    person_ids: string[],
  ): Promise<Map<string, { id: string; name: string }[]>> {
    const byPerson = new Map<string, { id: string; name: string }[]>();
    if (person_ids.length === 0) return byPerson;
    const pin = pinnedCampaignId();
    const rows = await this.getSelect()
      .innerJoin('turfs', (join) =>
        join.onRef('turfs.id', '=', 'turf_assignments.turf_id').on('turfs.tenant_id', '=', tenant_id),
      )
      .where('turf_assignments.tenant_id', '=', tenant_id)
      .where('turf_assignments.status', '=', 'active')
      .where('turf_assignments.volunteer_person_id', 'in', person_ids)
      .where('turfs.status', '<>', 'retired')
      .$if(pin !== null, (qb) => qb.where('turfs.campaign_id', '=', pin))
      .orderBy('turfs.id')
      .select(['turf_assignments.volunteer_person_id as person_id', 'turfs.id as id', 'turfs.name as name'])
      .execute();
    for (const row of rows) {
      const key = String(row.person_id);
      byPerson.set(key, [...(byPerson.get(key) ?? []), { id: String(row.id), name: row.name }]);
    }
    return byPerson;
  }

  /**
   * The active roster, keyed by turf id.
   *
   * Deliberately a second query rather than a join on the turf list: with several
   * active assignments per turf, joining fans the turf rows out and silently
   * multiplies every aggregate hanging off them.
   */
  public async canvassersByTurf(
    input: { tenant_id: string; turf_id?: string },
    trx?: Transaction<Models>,
  ): Promise<Map<string, TurfCanvasser[]>> {
    let qb = this.getSelect(trx)
      .innerJoin('persons', (join) =>
        join
          .onRef('persons.id', '=', 'turf_assignments.volunteer_person_id')
          .on('persons.tenant_id', '=', input.tenant_id),
      )
      .leftJoin('teams', 'teams.id', 'turf_assignments.team_id')
      .where('turf_assignments.tenant_id', '=', input.tenant_id)
      .where('turf_assignments.status', '=', 'active');

    if (input.turf_id) qb = qb.where('turf_assignments.turf_id', '=', input.turf_id);

    const rows = await qb
      .orderBy('turf_assignments.assigned_at')
      .select([
        'turf_assignments.id as assignment_id',
        'turf_assignments.turf_id as turf_id',
        'turf_assignments.volunteer_person_id as person_id',
        'turf_assignments.team_id as team_id',
        'turf_assignments.assigned_at as assigned_at',
        'turf_assignments.expires_at as expires_at',
        'teams.name as team_name',
        'persons.first_name as first_name',
        'persons.last_name as last_name',
      ])
      .execute();

    const byTurf = new Map<string, TurfCanvasser[]>();
    for (const r of rows) {
      const turfId = String(r.turf_id);
      const list = byTurf.get(turfId) ?? [];
      list.push({
        assignment_id: String(r.assignment_id),
        person_id: String(r.person_id),
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || 'Unnamed person',
        team_id: r.team_id == null ? null : String(r.team_id),
        team_name: r.team_name ? String(r.team_name) : null,
        assigned_at: r.assigned_at ? new Date(String(r.assigned_at)).toISOString() : null,
        expires_at: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      });
      byTurf.set(turfId, list);
    }
    return byTurf;
  }

  /**
   * Resolve a Companion token to its assignment. This is the ONLY intentionally
   * un-tenant-scoped query in the module: the token itself is the bearer
   * credential and is what identifies the tenant (exactly like a session token —
   * cf. the `sessions` entry in the no-unscoped-db-query ignoreTables). Every
   * downstream read/write is then scoped by the resolved `tenant_id`.
   */
  public async resolveByToken(token: string, trx?: Transaction<Models>): Promise<ResolvedAssignment | null> {
    // NOTE: intentionally NOT tenant-scoped — the token IS the credential and is
    // what resolves the tenant (see the method doc above). Every downstream query
    // is scoped by the resolved tenant_id.
    const row = await runAcrossTenants(() =>
      this.getSelect(trx)
        .select([
          'id',
          'tenant_id',
          'turf_id',
          'team_id',
          'status',
          'createdby_id',
          'volunteer_person_id',
          'expires_at',
        ])
        .where('token_hash', '=', hashToken(token))
        .where('status', '=', 'active')
        .where(CAMPAIGN_NOT_ARCHIVED)
        .executeTakeFirst(),
    );
    return row ? this.toResolved(row) : null;
  }

  private toResolved(row: {
    id: unknown;
    tenant_id: unknown;
    turf_id: unknown;
    team_id: unknown;
    status: unknown;
    createdby_id: unknown;
    volunteer_person_id?: unknown;
    expires_at?: unknown;
  }): ResolvedAssignment {
    return {
      id: String(row.id),
      tenant_id: String(row.tenant_id),
      turf_id: String(row.turf_id),
      team_id: row.team_id == null ? null : String(row.team_id),
      status: String(row.status),
      created_by: String(row.createdby_id),
      volunteer_person_id: row.volunteer_person_id == null ? null : String(row.volunteer_person_id),
      expires_at: row.expires_at ? new Date(String(row.expires_at)) : null,
    };
  }
}
