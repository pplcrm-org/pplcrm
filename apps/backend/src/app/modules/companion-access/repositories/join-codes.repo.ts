import { randomInt } from 'node:crypto';

import type { Transaction } from 'kysely';

import {
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  JOIN_LINK_MAX_LIMIT,
  JOIN_LINK_REQUESTS_PER_VOLUNTEER,
  JOIN_LINK_START_LIMIT,
  checkinLinkEndsAt,
  raisedJoinLinkLimit,
} from '../../../../../../../libs/common/src';
import type { JoinCodeRow } from '../../../../../../../libs/common/src';
import { BaseRepository } from '../../../lib/base.repo';
import { runAcrossTenants } from '../../../lib/tenant-context';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

/** A join code as the public join path sees it — everything needed to accept or refuse a scan. */
export interface ResolvedJoinCode {
  id: string;
  tenant_id: string;
  campaign_id: string | null;
  turf_id: string | null;
  /** Set = this code is the check-in link of one event, and opens nothing else. */
  event_id: string | null;
  code: string;
  label: string | null;
  status: string;
  /** For a check-in link: 12 hours after the event's end time, read from the event each time. */
  expires_at: Date | null;
  /** How many people may verify through this link. */
  max_uses: number;
  /** Sign-up requests so far. */
  use_count: number;
  /** People who verified for the first time through this link. */
  verified_count: number;
  /** The admin who created the code — the inviter we text, and the actor for what follows. */
  created_by: string;
}

/**
 * Human-typeable by design: the QR is the fast path, but a phone that can't scan (or a
 * cracked camera, or a volunteer reading it off a poster) has to be able to type it.
 * The alphabet drops 0/O/1/I for that reason. `randomInt` rather than `Math.random`
 * because this is a credential, not a display id.
 */
export function generateJoinCode(): string {
  let out = '';
  for (let i = 0; i < JOIN_CODE_LENGTH; i++) out += JOIN_CODE_ALPHABET[randomInt(0, JOIN_CODE_ALPHABET.length)];
  return out;
}

export class JoinCodesRepo extends BaseRepository<'campaign_join_codes'> {
  constructor() {
    super('campaign_join_codes');
  }

  /**
   * Resolve a scanned/typed code to its tenant.
   *
   * Intentionally NOT tenant-scoped — the scan arrives with no session and no tenant
   * context, so the code IS what identifies the tenant, exactly like `turf_assignments`
   * resolving a capability token. `code` is UNIQUE globally for that reason. Every
   * downstream read and write is scoped by the tenant this returns. Listed in the
   * `pplcrm-tenant-safety` exceptions.
   *
   * Returns revoked/expired/exhausted codes too: the caller decides, so the refusal can
   * be uniform and timing-stable rather than short-circuiting here.
   */
  public async resolveByCode(code: string, trx?: Transaction<Models>): Promise<ResolvedJoinCode | null> {
    const row = await runAcrossTenants(() =>
      this.selectWithEventEnd(trx).where('campaign_join_codes.code', '=', code.trim().toUpperCase()).executeTakeFirst(),
    );
    return row ? this.toResolved(row) : null;
  }

  /**
   * A code's own columns plus the end time of its event, when it is a check-in link. The link's
   * expiry is worked out from that end time on every read, so moving the event moves the expiry.
   */
  private selectWithEventEnd(trx?: Transaction<Models>) {
    return this.getSelect(trx)
      .leftJoin('events', (join) =>
        join
          .onRef('events.id', '=', 'campaign_join_codes.event_id')
          .onRef('events.tenant_id', '=', 'campaign_join_codes.tenant_id'),
      )
      .selectAll('campaign_join_codes')
      .select('events.end_time as event_end_time');
  }

  /** The active check-in link of an event, if it has one. An event has at most one. */
  public async findActiveForEvent(
    input: { tenant_id: string; event_id: string },
    trx?: Transaction<Models>,
  ): Promise<(ResolvedJoinCode & { created_at: Date }) | null> {
    const row = await this.selectWithEventEnd(trx)
      .where('campaign_join_codes.tenant_id', '=', input.tenant_id)
      .where('campaign_join_codes.event_id', '=', input.event_id)
      .where('campaign_join_codes.status', '=', 'active')
      .executeTakeFirst();
    return row ? { ...this.toResolved(row), created_at: new Date(String(row.created_at)) } : null;
  }

  /** People who signed up through this code, verified, and wait for an admin's approval. */
  public async countPending(input: { tenant_id: string; id: string }): Promise<number> {
    const row = await this.db
      .selectFrom('companion_volunteers')
      .select((eb) => eb.fn.countAll<string>().as('c'))
      .where('tenant_id', '=', input.tenant_id)
      .where('join_code_id', '=', input.id)
      .where('status', '=', 'verified')
      .executeTakeFirst();
    return Number(row?.c ?? 0);
  }

  public async findById(
    input: { tenant_id: string; id: string },
    trx?: Transaction<Models>,
  ): Promise<ResolvedJoinCode | null> {
    const row = await this.selectWithEventEnd(trx)
      .where('campaign_join_codes.tenant_id', '=', input.tenant_id)
      .where('campaign_join_codes.id', '=', input.id)
      .executeTakeFirst();
    return row ? this.toResolved(row) : null;
  }

  /**
   * Mint a code, retrying on the (astronomically unlikely) collision with the global
   * unique index rather than trusting entropy alone — 30^8 is large, but "large" is not
   * an integrity guarantee and the retry costs nothing. Every new link starts at the same limit,
   * so a replacement for a full link has room again.
   */
  public async createCode(
    input: {
      tenant_id: string;
      campaign_id: string | null;
      turf_id: string | null;
      event_id?: string | null;
      label: string | null;
      expires_at: Date | null;
      user_id: string;
    },
    trx?: Transaction<Models>,
  ): Promise<{ id: string; code: string }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateJoinCode();
      const row = {
        tenant_id: input.tenant_id,
        campaign_id: input.campaign_id,
        turf_id: input.turf_id,
        event_id: input.event_id ?? null,
        code,
        label: input.label,
        status: 'active',
        expires_at: input.expires_at,
        max_uses: JOIN_LINK_START_LIMIT,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      } as OperationDataType<'campaign_join_codes', 'insert'>;
      const created = await this.getInsert(trx)
        .values(row)
        .onConflict((oc) => oc.column('code').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (created?.id != null) return { id: String(created.id), code };
    }
    throw new Error('Could not generate a unique join code');
  }

  public async setStatus(
    input: { tenant_id: string; id: string; status: 'active' | 'revoked'; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({ status: input.status, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  public async setDetails(
    input: {
      tenant_id: string;
      id: string;
      label: string | null;
      expires_at: Date | null;
      user_id: string;
    },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.getUpdate(trx)
      .set({
        label: input.label,
        expires_at: input.expires_at,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /**
   * Count one more sign-up request against the link, or return false when it has none left.
   *
   * This bounds what a leaked poster can cost in text messages. The limit is in the WHERE clause, so
   * two requests at the same moment cannot both take the last one.
   */
  public async countRequest(input: { tenant_id: string; id: string }, trx: Transaction<Models>): Promise<boolean> {
    const result = await this.getUpdate(trx)
      .set((eb) => ({ use_count: eb('use_count', '+', 1), updated_at: new Date() }))
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('status', '=', 'active')
      .where((eb) => eb('use_count', '<', eb('max_uses', '*', JOIN_LINK_REQUESTS_PER_VOLUNTEER)))
      .executeTakeFirst();
    return Number(result?.numUpdatedRows ?? 0) > 0;
  }

  /**
   * Take one place on the link for someone who just verified for the first time. Null when it is full.
   *
   * The limit is in the WHERE clause, so two people cannot both take the last place. A link that was
   * turned off after the person asked for their code still counts them, as it still lets them in.
   */
  public async takePlace(
    input: { tenant_id: string; id: string },
    trx: Transaction<Models>,
  ): Promise<{ verified_count: number; max_uses: number } | null> {
    const row = await this.getUpdate(trx)
      .set((eb) => ({ verified_count: eb('verified_count', '+', 1), updated_at: new Date() }))
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where((eb) => eb('verified_count', '<', eb.ref('max_uses')))
      .returning(['verified_count', 'max_uses'])
      .executeTakeFirst();
    return row ? { verified_count: Number(row.verified_count), max_uses: Number(row.max_uses) } : null;
  }

  /**
   * Hold the link's row until the transaction ends. Signing up locks the link and then the volunteer,
   * so confirming a code has to take them in the same order or the two could deadlock.
   */
  public async lock(input: { tenant_id: string; id: string }, trx: Transaction<Models>): Promise<void> {
    await this.getSelect(trx)
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .forNoKeyUpdate()
      .execute();
  }

  /** Raise the limit by one step if it is still `current_limit`. Null when nothing was changed. */
  public async raiseLimit(
    input: { tenant_id: string; id: string; current_limit: number; user_id: string },
    trx: Transaction<Models>,
  ): Promise<number | null> {
    const row = await this.getUpdate(trx)
      .set({
        max_uses: raisedJoinLinkLimit(input.current_limit),
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('status', '=', 'active')
      .where('max_uses', '=', input.current_limit)
      .where('max_uses', '<', JOIN_LINK_MAX_LIMIT)
      .returning('max_uses')
      .executeTakeFirst();
    return row ? Number(row.max_uses) : null;
  }

  /**
   * The admin list for one campaign (or the office context when `campaign_id` is null).
   *
   * The waiting count comes from a correlated subquery rather than a join: a code with 40
   * volunteers behind it would otherwise fan its own row out 40 times.
   */
  public async getForCampaign(
    input: { tenant_id: string; campaign_id: string | null },
    trx?: Transaction<Models>,
  ): Promise<Omit<JoinCodeRow, 'url'>[]> {
    let qb = this.getSelect(trx)
      .leftJoin('campaigns', (join) =>
        join
          .onRef('campaigns.id', '=', 'campaign_join_codes.campaign_id')
          .on('campaigns.tenant_id', '=', input.tenant_id),
      )
      .leftJoin('turfs', (join) =>
        join.onRef('turfs.id', '=', 'campaign_join_codes.turf_id').on('turfs.tenant_id', '=', input.tenant_id),
      )
      .where('campaign_join_codes.tenant_id', '=', input.tenant_id)
      // The gate of a sign-up sheet link (stall_links) is a join code too. It is managed with its
      // form, and replacing it here would break the tablet's link, so it is not listed.
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('stall_links')
              .select('stall_links.id')
              .whereRef('stall_links.join_code_id', '=', 'campaign_join_codes.id')
              .where('stall_links.tenant_id', '=', input.tenant_id),
          ),
        ),
      );

    // An event's check-in link is shown and managed on the event's page only.
    qb = qb.where('campaign_join_codes.event_id', 'is', null);
    qb =
      input.campaign_id == null
        ? qb.where('campaign_join_codes.campaign_id', 'is', null)
        : qb.where('campaign_join_codes.campaign_id', '=', input.campaign_id);

    const rows = await qb
      .select((eb) => [
        'campaign_join_codes.id as id',
        'campaign_join_codes.code as code',
        'campaign_join_codes.label as label',
        'campaign_join_codes.campaign_id as campaign_id',
        'campaign_join_codes.turf_id as turf_id',
        'campaign_join_codes.status as status',
        'campaign_join_codes.expires_at as expires_at',
        'campaign_join_codes.max_uses as max_uses',
        'campaign_join_codes.use_count as use_count',
        'campaign_join_codes.verified_count as verified_count',
        'campaign_join_codes.created_at as created_at',
        'campaigns.name as campaign_name',
        'turfs.name as turf_name',
        eb
          .selectFrom('companion_volunteers')
          .select((e) => e.fn.countAll<string>().as('c'))
          .whereRef('companion_volunteers.join_code_id', '=', 'campaign_join_codes.id')
          .where('companion_volunteers.tenant_id', '=', input.tenant_id)
          .where('companion_volunteers.status', '=', 'verified')
          .as('pending_count'),
      ])
      .orderBy('campaign_join_codes.created_at', 'desc')
      .orderBy('campaign_join_codes.id', 'desc')
      .execute();

    return rows.map((r) => ({
      id: String(r.id),
      code: String(r.code),
      label: r.label == null ? null : String(r.label),
      campaign_id: r.campaign_id == null ? null : String(r.campaign_id),
      campaign_name: r.campaign_name == null ? null : String(r.campaign_name),
      turf_id: r.turf_id == null ? null : String(r.turf_id),
      turf_name: r.turf_name == null ? null : String(r.turf_name),
      status: String(r.status) === 'revoked' ? ('revoked' as const) : ('active' as const),
      expires_at: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      max_uses: Number(r.max_uses),
      use_count: Number(r.use_count),
      verified_count: Number(r.verified_count),
      pending_count: Number(r.pending_count ?? 0),
      created_at: new Date(String(r.created_at)).toISOString(),
    }));
  }

  private toResolved(row: Record<string, unknown>): ResolvedJoinCode {
    const eventId = row['event_id'] == null ? null : String(row['event_id']);
    const ownExpiry = row['expires_at'] ? new Date(String(row['expires_at'])) : null;
    // The event is always there: the code is deleted with it. The fallback keeps the link closed.
    const eventEnd = row['event_end_time'] ? new Date(String(row['event_end_time'])) : new Date(0);
    return {
      id: String(row['id']),
      tenant_id: String(row['tenant_id']),
      campaign_id: row['campaign_id'] == null ? null : String(row['campaign_id']),
      turf_id: row['turf_id'] == null ? null : String(row['turf_id']),
      event_id: eventId,
      code: String(row['code']),
      label: row['label'] == null ? null : String(row['label']),
      status: String(row['status']),
      expires_at: eventId ? checkinLinkEndsAt(eventEnd) : ownExpiry,
      max_uses: Number(row['max_uses']),
      use_count: Number(row['use_count']),
      verified_count: Number(row['verified_count']),
      created_by: String(row['createdby_id']),
    };
  }
}
