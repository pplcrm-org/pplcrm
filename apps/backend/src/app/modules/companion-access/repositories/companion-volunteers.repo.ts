import type { Selectable, Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { runAcrossTenants } from '../../../lib/tenant-context';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { CompanionVolunteerRow, CompanionVolunteerStatus } from '../../../../../../../libs/common/src';

/** One person who arrived through a join code, with the contacts the caller then masks. */
export interface JoinCodeVolunteer {
  id: string;
  status: CompanionVolunteerStatus;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  mobile: string | null;
  verified_at: Date | null;
}

export interface CompanionVolunteer {
  id: string;
  tenant_id: string;
  person_id: string;
  status: string;
  verify_code_hash: string | null;
  verify_code_expires_at: Date | null;
  verify_attempts: number;
  verify_channel: string | null;
  verified_at: Date | null;
  /** Per-volunteer roam override; null = inherit the workspace roam setting. */
  can_roam: boolean | null;
  /** The join code this volunteer arrived through; null for admin-assigned volunteers. */
  join_code_id: string | null;
}

export class CompanionVolunteersRepo extends BaseRepository<'companion_volunteers'> {
  constructor() {
    super('companion_volunteers');
  }

  public async findByPerson(
    input: { tenant_id: string; person_id: string },
    trx?: Transaction<Models>,
  ): Promise<CompanionVolunteer | null> {
    const row = await this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .executeTakeFirst();
    return row ? this.toVolunteer(row) : null;
  }

  public async findById(
    input: { tenant_id: string; id: string },
    trx?: Transaction<Models>,
  ): Promise<CompanionVolunteer | null> {
    const row = await this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return row ? this.toVolunteer(row) : null;
  }

  /** Read a volunteer and hold the row until the transaction ends. */
  public async findByIdForUpdate(
    input: { tenant_id: string; id: string },
    trx: Transaction<Models>,
  ): Promise<CompanionVolunteer | null> {
    const row = await this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .forNoKeyUpdate()
      .executeTakeFirst();
    return row ? this.toVolunteer(row) : null;
  }

  /** Get-or-create the volunteer row for a person (idempotent on the unique key). */
  public async ensureForPerson(
    input: { tenant_id: string; person_id: string; created_by: string },
    trx?: Transaction<Models>,
  ): Promise<CompanionVolunteer> {
    const row = {
      tenant_id: input.tenant_id,
      person_id: input.person_id,
      createdby_id: input.created_by,
      updatedby_id: input.created_by,
    } as OperationDataType<'companion_volunteers', 'insert'>;
    await this.getInsert(trx)
      .values(row)
      .onConflict((oc) => oc.columns(['tenant_id', 'person_id']).doNothing())
      .execute();
    const found = await this.findByPerson(input, trx);
    if (!found) throw new Error('companion volunteer row missing after ensure');
    return found;
  }

  public async setVerifyCode(
    input: { tenant_id: string; id: string; code_hash: string; expires_at: Date; channel: 'email' | 'sms' },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({
        verify_code_hash: input.code_hash,
        verify_code_expires_at: input.expires_at,
        verify_attempts: 0,
        verify_channel: input.channel,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /**
   * Counts one wrong code. One statement that counts only while the count is under the limit, so
   * attempts at the same moment are all counted and no more than `limit` of them fit. `code_hash` is
   * the stored code the attempt was compared with. Returns false when this attempt did not fit: the
   * limit was reached, or the code was replaced, after the caller read the row.
   */
  public async countWrongVerifyCode(input: {
    tenant_id: string;
    id: string;
    code_hash: string;
    limit: number;
  }): Promise<boolean> {
    const row = await this.getUpdate()
      .set((eb) => ({ verify_attempts: eb('verify_attempts', '+', 1), updated_at: new Date() }))
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('verify_code_hash', '=', input.code_hash)
      .where('verify_attempts', '<', input.limit)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Invalidate a code (attempt lockout / after use). */
  public async clearVerifyCode(input: { tenant_id: string; id: string }, trx?: Transaction<Models>): Promise<void> {
    await this.getUpdate(trx)
      .set({ verify_code_hash: null, verify_code_expires_at: null, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /**
   * Record a successful code confirmation: clear the code and move
   * invited → verified. An already-approved volunteer stays approved.
   *
   * Uses the code up only while it is still the stored one and its wrong attempts are under the limit.
   * Returns false otherwise: another request used it, or wrong attempts at the same moment reached the
   * limit, after the caller read the row.
   */
  public async markVerified(
    input: { tenant_id: string; id: string; code_hash: string; attempt_limit: number },
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    const row = await this.getUpdate(trx)
      .set((eb) => ({
        verify_code_hash: null,
        verify_code_expires_at: null,
        verified_at: new Date(),
        status: eb
          .case()
          .when('status', '=', 'invited')
          .then('verified')
          .else(eb.ref('status'))
          .end()
          .$castTo<string>(),
        updated_at: new Date(),
      }))
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('verify_code_hash', '=', input.code_hash)
      .where('verify_attempts', '<', input.attempt_limit)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  public async approve(
    input: { tenant_id: string; id: string; admin_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({
        status: 'approved',
        approved_by: input.admin_id,
        approved_at: new Date(),
        revoked_at: null,
        updatedby_id: input.admin_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  public async revoke(
    input: { tenant_id: string; id: string; admin_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({
        status: 'revoked',
        revoked_at: new Date(),
        updatedby_id: input.admin_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** Admin page rows: volunteers joined with their person + approver. */
  public async getAllWithPerson(tenant_id: string): Promise<CompanionVolunteerRow[]> {
    const rows = await this.getSelect()
      .innerJoin('persons', (join) =>
        join
          .onRef('persons.id', '=', 'companion_volunteers.person_id')
          .onRef('persons.tenant_id', '=', 'companion_volunteers.tenant_id'),
      )
      .leftJoin('authusers', (join) =>
        join
          .onRef('authusers.id', '=', 'companion_volunteers.approved_by')
          .onRef('authusers.tenant_id', '=', 'companion_volunteers.tenant_id'),
      )
      .select([
        'companion_volunteers.id',
        'companion_volunteers.person_id',
        'companion_volunteers.status',
        'companion_volunteers.verify_channel',
        'companion_volunteers.verified_at',
        'companion_volunteers.approved_at',
        'companion_volunteers.created_at',
        'companion_volunteers.can_roam',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'authusers.first_name as approver_first_name',
        'authusers.last_name as approver_last_name',
      ])
      .where('companion_volunteers.tenant_id', '=', tenant_id)
      .orderBy('companion_volunteers.created_at', 'desc')
      .execute();

    return rows.map((r) => ({
      id: String(r.id),
      person_id: String(r.person_id),
      first_name: r.first_name,
      last_name: r.last_name,
      email: r.email,
      mobile: r.mobile,
      status: String(r.status) as CompanionVolunteerRow['status'],
      verify_channel: (r.verify_channel ?? null) as CompanionVolunteerRow['verify_channel'],
      verified_at: r.verified_at ? new Date(String(r.verified_at)).toISOString() : null,
      approved_at: r.approved_at ? new Date(String(r.approved_at)).toISOString() : null,
      can_roam: r.can_roam == null ? null : Boolean(r.can_roam),
      approved_by_name: r.approver_first_name ? `${r.approver_first_name} ${r.approver_last_name ?? ''}`.trim() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    }));
  }

  /**
   * Everyone who came in through one join code, in one of the given states.
   *
   * The organizer's mobile page is built on this: its token is scoped to a single code, so
   * the list it can show — and therefore the people it can approve — is exactly the people
   * who scanned that poster. Contacts come back raw and are masked by the caller, the same
   * way the approval screen does it.
   */
  public async getForJoinCode(input: {
    tenant_id: string;
    join_code_id: string;
    statuses: readonly CompanionVolunteerStatus[];
  }): Promise<JoinCodeVolunteer[]> {
    if (input.statuses.length === 0) return [];
    const rows = await this.getSelect()
      .innerJoin('persons', (join) =>
        join
          .onRef('persons.id', '=', 'companion_volunteers.person_id')
          .onRef('persons.tenant_id', '=', 'companion_volunteers.tenant_id'),
      )
      .select([
        'companion_volunteers.id',
        'companion_volunteers.status',
        'companion_volunteers.verified_at',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
      ])
      .where('companion_volunteers.tenant_id', '=', input.tenant_id)
      .where('companion_volunteers.join_code_id', '=', input.join_code_id)
      .where('companion_volunteers.status', 'in', [...input.statuses])
      .orderBy('companion_volunteers.verified_at', 'asc')
      .execute();

    return rows.map((r) => ({
      id: String(r.id),
      status: String(r.status) as CompanionVolunteerStatus,
      first_name: r.first_name,
      last_name: r.last_name,
      email: r.email,
      mobile: r.mobile,
      verified_at: r.verified_at ? new Date(String(r.verified_at)) : null,
    }));
  }

  /** Volunteers awaiting admin approval (the sidebar badge count). */
  public async pendingCount(tenant_id: string): Promise<number> {
    const row = await this.getSelect()
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('tenant_id', '=', tenant_id)
      .where('status', '=', 'verified')
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  private toVolunteer(row: Record<string, unknown>): CompanionVolunteer {
    return {
      id: String(row['id']),
      tenant_id: String(row['tenant_id']),
      person_id: String(row['person_id']),
      status: String(row['status']),
      verify_code_hash: row['verify_code_hash'] == null ? null : String(row['verify_code_hash']),
      verify_code_expires_at: row['verify_code_expires_at'] ? new Date(String(row['verify_code_expires_at'])) : null,
      verify_attempts: Number(row['verify_attempts'] ?? 0),
      verify_channel: row['verify_channel'] == null ? null : String(row['verify_channel']),
      verified_at: row['verified_at'] ? new Date(String(row['verified_at'])) : null,
      can_roam: row['can_roam'] == null ? null : Boolean(row['can_roam']),
      join_code_id: row['join_code_id'] == null ? null : String(row['join_code_id']),
    };
  }

  /**
   * Resolve the one-shot claim minted when someone scans a join QR.
   *
   * Intentionally NOT tenant-scoped: the claim stands in for the capability link the QR
   * path never had, arriving with no session and no tenant context, so it is what
   * resolves the tenant. Same bearer model as `turf_assignments.resolveByToken`; the
   * partial unique index on `join_claim_hash` is what makes it unambiguous. Listed in
   * `pplcrm-tenant-safety`.
   */
  public async findByJoinClaim(claimHash: string, trx?: Transaction<Models>): Promise<CompanionVolunteer | null> {
    const row = await runAcrossTenants(() =>
      this.getSelect(trx)
        .selectAll()
        .where('join_claim_hash', '=', claimHash)
        .where('join_claim_expires_at', '>', new Date())
        .executeTakeFirst(),
    );
    return row ? this.toVolunteer(row) : null;
  }

  /** Arm the join handshake. A second scan replaces the first — one live claim per person. */
  public async setJoinClaim(
    input: {
      tenant_id: string;
      id: string;
      claim_hash: string;
      expires_at: Date;
      join_code_id: string;
      user_id: string;
    },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({
        join_claim_hash: input.claim_hash,
        join_claim_expires_at: input.expires_at,
        join_code_id: input.join_code_id,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** Record the link an approved volunteer opened as the one they belong to. */
  public async setJoinCode(
    input: { tenant_id: string; id: string; join_code_id: string; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({ join_code_id: input.join_code_id, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** Burn the claim once redeemed. `join_code_id` stays — it is provenance, not a credential. */
  public async clearJoinClaim(input: { tenant_id: string; id: string }, trx?: Transaction<Models>): Promise<void> {
    await this.getUpdate(trx)
      .set({ join_claim_hash: null, join_claim_expires_at: null, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** Set or clear this volunteer's roam override (null = follow the workspace setting). */
  public async setCanRoam(
    input: { tenant_id: string; id: string; can_roam: boolean | null; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({ can_roam: input.can_roam, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** The first and last name of the user who approved this volunteer. */
  public findApproverName(
    tenant_id: string,
    volunteerId: string,
  ): Promise<Pick<Selectable<Models['authusers']>, 'first_name' | 'last_name'> | undefined> {
    return this.db
      .selectFrom('companion_volunteers')
      .innerJoin('authusers', (join) =>
        join
          .onRef('authusers.id', '=', 'companion_volunteers.approved_by')
          .onRef('authusers.tenant_id', '=', 'companion_volunteers.tenant_id'),
      )
      .select(['authusers.first_name', 'authusers.last_name'])
      .where('companion_volunteers.tenant_id', '=', tenant_id)
      .where('companion_volunteers.id', '=', volunteerId)
      .executeTakeFirst();
  }
}
