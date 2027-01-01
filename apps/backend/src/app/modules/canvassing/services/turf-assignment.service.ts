import {
  ASSIGNABLE_VOLUNTEERS_LIMIT,
  type AddTurfType,
  type AssignTurfType,
  type AssignableVolunteersType,
  type IAuthKeyPayload,
  type UpdateTurfType,
} from '../../../../../../../libs/common/src';
import { env } from '../../../../env';
import { assertVolunteerLinkResendAllowed } from '../../../lib/volunteer-link-resend-limit';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { notifyVolunteerOfLink, type VolunteerLinkSendResult } from '../../../lib/mail/volunteer-link-notify';
import { publicOrgName } from '../../../lib/public-tenant';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ListsRepo } from '../../lists/repositories/lists.repo';
import {
  type AssignableVolunteers,
  type TurfCanvasser,
  generateTurfToken,
} from '../repositories/turf-assignments.repo';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import type { TurfLookupsService } from './turf-lookups.service';

/** Its doors may have been cut into other turfs since, so sending someone would double them up. */
function refuseRetired(status: string | null): void {
  if (status === 'retired') {
    throw new BadRequestError('A retired turf cannot be assigned. Cut new turfs for its doors instead.');
  }
}

/** Assigning volunteers to a turf, and adding, changing and retiring turfs. */
export class TurfAssignmentService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
  ) {
    super(deps);
  }

  // -------------------------------------------------------- assignment ------

  public async assignTurf(
    auth: IAuthKeyPayload,
    input: AssignTurfType,
  ): Promise<{ token: string; sent: VolunteerLinkSendResult }> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: input.turf_id });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
    refuseRetired(turf.status);
    // A link into an archived campaign does not open, so none is sent.
    if (turf.campaign_id != null) {
      await this.campaignsRepo.assertWritable({ tenant_id: auth.tenant_id, campaign_id: String(turf.campaign_id) });
    }
    const teamId = input.team_id != null ? String(input.team_id) : null;
    const volunteerPersonId = String(input.volunteer_person_id);

    // The link is personal: the companion access layer verifies the holder
    // against this person's contacts, so they must exist (and ideally have an
    // email or mobile on file — the gate explains it if they don't).
    const person = await this.knocks.db
      .selectFrom('persons')
      .select(['first_name', 'email', 'mobile'])
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', volunteerPersonId)
      .executeTakeFirst();
    if (!person) throw new BadRequestError('Pick the volunteer this link belongs to.');

    const token = generateTurfToken();
    const expiresAt = await this.lookups.assignmentExpiry(auth.tenant_id, String(turf.campaign_id ?? ''));
    const orgName = await publicOrgName(auth.tenant_id);
    let sent: VolunteerLinkSendResult = { email: false, sms: false, sms_limit_reached: false };

    // Repeated assign/unassign of the same person would otherwise be an unlimited SMS bomber aimed
    // at their number (H3). Counted per person on the turf, not per turf: a group walking one turf
    // together is several people who each get one link. Counted before the transaction because the
    // limiter uses its own connection (N-1).
    await assertVolunteerLinkResendAllowed(auth.tenant_id, `${input.turf_id}:${volunteerPersonId}`, person.mobile);

    await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        // It may have been retired since the check above; from here on a retirement waits for this.
        refuseRetired(await this.turfsRepo().lockStatus(trx, { tenant_id: auth.tenant_id, id: input.turf_id }));
        // Retire only THIS volunteer's previous link on this turf, not everyone's:
        // several volunteers can walk one turf together, so assigning a second
        // person must add them to the roster rather than evict the first.
        // Re-assigning the same person still rotates their token, because the raw
        // value is hashed and cannot be re-displayed.
        await this.assignments.revokeForVolunteer(
          {
            tenant_id: auth.tenant_id,
            turf_id: input.turf_id,
            volunteer_person_id: volunteerPersonId,
            user_id: auth.user_id,
          },
          trx,
        );
        await this.assignments.create(
          {
            tenant_id: auth.tenant_id,
            turf_id: input.turf_id,
            team_id: teamId,
            token,
            user_id: auth.user_id,
            volunteer_person_id: volunteerPersonId,
            expires_at: expiresAt,
          },
          trx,
        );
        await this.turfsRepo().update(
          {
            tenant_id: auth.tenant_id,
            id: input.turf_id,
            row: { status: 'active', updatedby_id: auth.user_id, updated_at: new Date() },
          },
          trx,
        );
        // Assignment sends the personal link — same transaction, so a rollback sends nothing.
        sent = await notifyVolunteerOfLink(
          {
            tenant_id: auth.tenant_id,
            person,
            orgName,
            kindLabel: 'canvassing turf',
            itemName: turf.name,
            url: `${env.companionUrl}/t/${encodeURIComponent(token)}`,
          },
          trx,
        );
      });

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'assign',
      entity: 'turf',
      entity_id: input.turf_id,
      metadata: {
        volunteer_person_id: volunteerPersonId,
        link_sent: sent,
        ...(teamId ? { team_id: teamId } : { link: 'tokenised' }),
      },
    });

    return { token, sent };
  }

  /** The people an organizer can put on a turf, with the turfs they already have and how a link reaches them. */
  public findAssignable(auth: IAuthKeyPayload, input: AssignableVolunteersType): Promise<AssignableVolunteers> {
    return this.assignments.findAssignable({
      tenant_id: auth.tenant_id,
      everyone: input.everyone,
      limit: input.person_ids ? input.person_ids.length : ASSIGNABLE_VOLUNTEERS_LIMIT,
      person_ids: input.person_ids,
      search: input.search,
    });
  }

  /** The active roster for one turf — who is walking it right now. */
  public async getTurfCanvassers(auth: IAuthKeyPayload, turfId: string): Promise<TurfCanvasser[]> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
    const byTurf = await this.assignments.canvassersByTurf({ tenant_id: auth.tenant_id, turf_id: turfId });
    return byTurf.get(turfId) ?? [];
  }

  /**
   * Take one volunteer off a turf, leaving the rest of the roster walking it.
   *
   * Their link stops resolving immediately. Knocks they already synced stay — the
   * work happened, and `turf_knocks.canvasser_name` keeps crediting them.
   */
  public async removeVolunteerFromTurf(
    auth: IAuthKeyPayload,
    input: { turf_id: string; volunteer_person_id: string },
  ): Promise<void> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: input.turf_id });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');

    const roster = await this.assignments.canvassersByTurf({
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
    });
    const onTurf = (roster.get(input.turf_id) ?? []).some((c) => c.person_id === input.volunteer_person_id);
    if (!onTurf) throw new NotFoundError('That volunteer is not on this turf.');

    await this.assignments.revokeForVolunteer({
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
      volunteer_person_id: input.volunteer_person_id,
      user_id: auth.user_id,
    });

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'turf',
      entity_id: input.turf_id,
      metadata: {
        action: 'canvasser_removed',
        volunteer_person_id: input.volunteer_person_id,
        message: 'Removed a canvasser from the turf',
      },
    });
  }

  public async retireTurf(auth: IAuthKeyPayload, turfId: string): Promise<void> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
    await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        // First, so a refresh running now finishes before its requests are released below.
        await this.turfsRepo().lockStatus(trx, { tenant_id: auth.tenant_id, id: turfId });
        await this.assignments.revokeForTurf(
          { tenant_id: auth.tenant_id, turf_id: turfId, user_id: auth.user_id },
          trx,
        );
        // A retiring delivery outing hands its undelivered requests back to the pool —
        // one of the turf pointer's two clear sites (the other is request decline).
        if (turf.mode === 'delivery') {
          await this.deliveries.releaseTurfPointers(
            { tenant_id: auth.tenant_id, turf_id: turfId, user_id: auth.user_id },
            trx,
          );
        }
        await this.turfsRepo().update(
          {
            tenant_id: auth.tenant_id,
            id: turfId,
            row: { status: 'retired', updatedby_id: auth.user_id, updated_at: new Date() },
          },
          trx,
        );
      });
    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'turf',
      entity_id: turfId,
      metadata: { retired: true },
    });
  }

  public async addTurf(auth: IAuthKeyPayload, input: AddTurfType): Promise<{ id: string }> {
    if (input.list_id != null) {
      await new ListsRepo().assertWithinPin({ tenant_id: auth.tenant_id, ids: [String(input.list_id)] });
    }
    const row = {
      tenant_id: auth.tenant_id,
      // The context this turf is knocked for (§15).
      campaign_id: await this.campaignsRepo.resolveForWrite({
        tenant_id: auth.tenant_id,
        campaign_id: input.campaign_id,
      }),
      name: input.name,
      status: 'draft',
      mode: input.mode ?? 'canvass',
      travel: input.travel ?? 'walk',
      list_id: input.list_id != null ? String(input.list_id) : null,
      notes: input.notes ?? null,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    } as OperationDataType<'turfs', 'insert'>;
    const created = await this.turfsRepo().add({ row });
    return { id: created?.id != null ? String(created.id) : '' };
  }

  public async updateTurf(auth: IAuthKeyPayload, id: string, input: UpdateTurfType): Promise<void> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');

    const row = {
      ...(input.name != null ? { name: input.name } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      updatedby_id: auth.user_id,
      updated_at: new Date(),
    } as OperationDataType<'turfs', 'update'>;
    await this.turfsRepo().update({ tenant_id: auth.tenant_id, id, row });

    // A rename is the one thing about a turf staff change by hand, and the name is
    // load-bearing: canvassers already walking it see it in the Companion and the field
    // report files the turf under it. The turf's own activity log is where someone looks
    // to find out who changed it, so it is recorded in the `changes` shape the log renders.
    if (input.name != null && input.name !== turf.name) {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'turf',
        entity_id: id,
        metadata: { changes: { name: { from: turf.name, to: input.name } } },
      });
    }
  }
}
