import type { LocationPrecision, IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { isLocationPrecision } from '../../../../../../../libs/common/src';
import { AppError, NotFoundError } from '../../../errors/app-errors';
import { chunk } from '../../../lib/chunk';
import { turfAssignmentExpiry } from '../../../lib/volunteer-link-policy';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { bindRequestTenant } from '../../../lib/tenant-context';
import type { TurfAssignmentsRepo } from '../repositories/turf-assignments.repo';
import type { TurfRow } from '../repositories/turfs.repo';
import type { ResidentRow, TurfDisplayStatus, CompanionContext } from '../types';
import { CanvassingService } from './canvassing-service.base';

// A turf is "in the field" if a knock landed within this window. Exported because the
// dashboard's field-operations card counts "knocking now" turfs with the same window —
// two definitions of "now" would eventually disagree.
export const IN_FIELD_WINDOW_MS = 6 * 60 * 60 * 1000;

/** Every door has been tried at least once. */
export function turfIsFinished(turf: { door_count: number; attempted: number }): boolean {
  return turf.door_count > 0 && turf.attempted >= turf.door_count;
}

/**
 * The one definition of "waiting for a canvasser", which the turf table shows as "Needs canvassers":
 * not retired, not finished, and nobody is assigned. The turf status, the header sentence and the Live
 * tab all use it, so their counts agree. Knocks do not matter: a turf that was started and then lost its
 * only volunteer needs someone as much as a new one.
 */
export function turfWaitsForCanvasser(turf: {
  status: string;
  door_count: number;
  attempted: number;
  hasCanvassers: boolean;
}): boolean {
  return turf.status !== 'retired' && !turfIsFinished(turf) && !turf.hasCanvassers;
}

const HTTP_GONE = 410;

/**
 * The volunteer was on this turf and staff retired it. A retired turf never comes back, so the answer
 * is 410 and not 404: the phone stops offering to send its results again.
 */
export class TurfRetiredError extends AppError {
  constructor() {
    super('This turf was retired. Tell your organizer what you recorded.', HTTP_GONE, 'NOT_FOUND');
  }
}

/** Small lookups and formatters that more than one canvassing service needs. */
export class TurfLookupsService extends CanvassingService {
  /**
   * A CRM-shaped caller for the Deliveries module, standing in for a companion device.
   *
   * The Companion has no signed-in user, so every write it makes is attributed to the staff
   * account that deployed the turf link (§22.7) — the same actor the knock rows carry. The
   * volunteer's own name travels separately in the activity metadata, so nothing here
   * invents a user who does not exist.
   */
  public companionAuth(tenant_id: string, actor: string): IAuthKeyPayload {
    return { session_id: '', tenant_id, user_id: actor };
  }

  /** Each campaign's live-location precision; anything unset or unrecognized reads 'street'. */
  public async locationPrecisionByCampaign(tenant_id: string): Promise<Map<string, LocationPrecision>> {
    const rows = await this.knocks.db
      .selectFrom('campaigns')
      .select(['id', 'canvass_location_precision'])
      .where('tenant_id', '=', tenant_id)
      .execute();
    const map = new Map<string, LocationPrecision>();
    for (const r of rows) {
      map.set(
        String(r.id),
        isLocationPrecision(r.canvass_location_precision) ? r.canvass_location_precision : 'street',
      );
    }
    return map;
  }

  /** Shared with the companion-access layer's QR-join path — see volunteer-link-policy. */
  public assignmentExpiry(tenant_id: string, campaign_id: string): Promise<Date> {
    return turfAssignmentExpiry(this.knocks.db, tenant_id, campaign_id);
  }

  /** Resolve + expiry-check an assignment token (uniform dead-link semantics). */
  public async resolveActiveAssignment(
    token: string,
  ): Promise<NonNullable<Awaited<ReturnType<TurfAssignmentsRepo['resolveByToken']>>>> {
    const assignment = await this.assignments.resolveByToken(token);
    if (!assignment) throw new NotFoundError('This canvassing link is invalid or has been retired.');
    if (assignment.expires_at && assignment.expires_at < new Date()) {
      throw new NotFoundError('This canvassing link is invalid or has been retired.');
    }
    bindRequestTenant(assignment.tenant_id);
    return assignment;
  }

  /**
   * Authorize a session-first request against one turf.
   *
   * Two independent checks, and both matter: the session says who they are (and that an
   * admin approved them), the active assignment says they belong on this turf. Roaming
   * changes who may CREATE an assignment — never who may read one they do not have.
   */
  public async assignmentForSession(sessionToken: string | null, turfId: string): Promise<CompanionContext> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    const mine = await this.assignments.findActiveForVolunteer({
      tenant_id: session.tenant_id,
      turf_id: turfId,
      volunteer_person_id: session.person_id,
      usable_only: true,
    });
    if (!mine) {
      // Retiring a turf ends every assignment on it. Only somebody who had one is told that it was
      // retired; anybody else gets the same answer as for a turf that does not exist.
      const retired = await this.assignments.wasOnRetiredTurf({
        tenant_id: session.tenant_id,
        turf_id: turfId,
        volunteer_person_id: session.person_id,
      });
      if (retired) throw new TurfRetiredError();
      throw new NotFoundError('You are not assigned to these doors.');
    }
    if (mine.expires_at && mine.expires_at < new Date()) {
      throw new NotFoundError('This canvassing link is invalid or has been retired.');
    }
    return mine;
  }

  /** Campaign display name + companion survey vocabulary + per-mode scripts for a turf's campaign. */
  public async companionCampaign(
    tenant_id: string,
    campaign_id: string,
  ): Promise<{ name: string; issues: string[]; script: string; gotv_script: string; delivery_script: string }> {
    if (campaign_id) {
      const row = await this.knocks.db
        .selectFrom('campaigns')
        .select(['name', 'canvass_issues', 'canvass_script', 'gotv_script', 'delivery_script'])
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', campaign_id)
        .executeTakeFirst();
      if (row) {
        return {
          name: String(row.name),
          issues: Array.isArray(row.canvass_issues) ? row.canvass_issues.map(String) : [],
          script: row.canvass_script ?? '',
          gotv_script: row.gotv_script ?? '',
          delivery_script: row.delivery_script ?? '',
        };
      }
    }
    return { name: '', issues: [], script: '', gotv_script: '', delivery_script: '' };
  }

  public async personFirstLast(tenant_id: string, person_id: string): Promise<string> {
    const row = await this.knocks.db
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
    return [row?.first_name, row?.last_name].filter(Boolean).join(' ') || 'Volunteer';
  }

  /**
   * Residents per household — names, DNC, and the two door-recorded person flags.
   *
   * Still payload-minimized (spec §2): no emails, phones, donations or notes. `last_name`
   * travels separately from the joined `name` so the walk list can fold a shared surname
   * into one line instead of printing it once per resident on a phone-width row.
   */
  public async peopleByHousehold(tenant_id: string, household_ids: string[]): Promise<Map<string, ResidentRow[]>> {
    const map = new Map<string, ResidentRow[]>();
    // Chunked: a turf is normally a few hundred doors, but a list refresh on an unmapped turf can
    // grow one to universe size, and this must degrade to more queries — not a failed statement.
    for (const ids of chunk(household_ids)) {
      const rows = await this.knocks.db
        .selectFrom('persons')
        .select(['id', 'household_id', 'first_name', 'last_name', 'do_not_contact', 'deceased_at', 'senior', 'email'])
        .where('tenant_id', '=', tenant_id)
        .where('household_id', 'in', ids)
        .orderBy('id')
        .execute();
      this.collectResidents(map, rows);
    }
    return map;
  }

  private collectResidents(
    map: Map<string, ResidentRow[]>,
    rows: {
      id: unknown;
      household_id: unknown;
      first_name: string | null;
      last_name: string | null;
      do_not_contact: boolean | null;
      deceased_at: Date | null;
      senior: boolean | null;
      email: string | null;
    }[],
  ): void {
    for (const r of rows) {
      const hid = String(r.household_id);
      const list = map.get(hid) ?? [];
      list.push({
        id: String(r.id),
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || 'Unnamed resident',
        last_name: r.last_name ?? null,
        dnc: Boolean(r.do_not_contact),
        deceased: r.deceased_at != null,
        senior: r.senior ?? null,
        has_email: Boolean(r.email),
      });
      map.set(hid, list);
    }
  }

  /**
   * The campaign a knock's support reading belongs to: the turf's own context.
   *
   * Inside a transaction, pass it. A query sent without it waits for a second pooled connection
   * while the caller holds the first, and enough of those at once leave none to finish (N-1).
   */
  public async resolveKnockCampaignId(
    tenant_id: string,
    turf_id: string,
    trx?: Transaction<Models>,
  ): Promise<string | null> {
    const turf = await (trx ?? this.knocks.db)
      .selectFrom('turfs')
      .select(['campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', turf_id)
      .executeTakeFirst();
    if (turf?.campaign_id) return String(turf.campaign_id);
    const campaigns = await this.campaignsRepo.getSwitcherList({ tenant_id }, trx);
    const office = campaigns.find((c) => c.kind === 'office');
    return office ? String(office.id) : null;
  }

  // ----------------------------------------------------------- helpers ------

  public displayStatus(
    row: TurfRow,
    attempted: number,
    lastAt: Date | null,
    hasCanvassers: boolean,
  ): TurfDisplayStatus {
    if (row.status === 'retired') return 'retired';
    // Volunteers can be removed from the roster one at a time, so a turf whose stored status is
    // 'active' can end up with nobody on it. The roster decides, not the stored status.
    if (turfWaitsForCanvasser({ status: row.status, door_count: row.door_count, attempted, hasCanvassers })) {
      return 'draft';
    }
    if (turfIsFinished({ door_count: row.door_count, attempted })) return 'complete';
    if (lastAt && Date.now() - lastAt.getTime() <= IN_FIELD_WINDOW_MS) return 'in_field';
    return 'assigned';
  }

  public formatAddress(d: {
    street_num: string | null;
    street1: string | null;
    apt?: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
  }): string {
    const line = [d.street_num, d.street1].filter(Boolean).join(' ');
    // The unit goes second, where a courier and a canvasser both look for it. Bare digits
    // get "Unit" in front so "302" can't read as part of the street number.
    const apt = d.apt?.trim();
    const unit = apt ? (/^[\d\s-]+$/.test(apt) ? `Unit ${apt}` : apt) : null;
    const tail = [d.city, d.state, d.zip].filter(Boolean).join(', ');
    return [line, unit, tail].filter(Boolean).join(', ') || 'Address unavailable';
  }
}

export function precisionOf(map: Map<string, LocationPrecision>, campaign_id: string | null): LocationPrecision {
  return (campaign_id != null ? map.get(campaign_id) : undefined) ?? 'street';
}
