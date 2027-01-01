import type {
  AddVolunteerEventType,
  getAllOptionsType,
  UpdateVolunteerEventType,
} from '../../../../../../libs/common/src';
import { BaseController } from '../../lib/base.controller';
import {
  checkSignupLimit,
  parsePublicSubmission,
  PublicPageClosedError,
  requireSubmissionEmail,
} from '../../lib/public-submission';
import { hasPlanFeature } from '../../lib/plan-gate';
import { notesWithAddress, readPublicEventAnswers } from '../../lib/public-event-answers';
import { isRateLimited } from '../../lib/rate-limiter';
import { MISSING_REFERENCE, runAgainAfterCollision } from '../../lib/run-again';
import { BadRequestError, ConflictError } from '../../errors/app-errors';
import { VolunteerEventsRepo, type ShiftStatus } from './repositories/volunteer-events.repo';
import { ShiftReminderJobsRepo } from './repositories/shift-reminder-jobs.repo';
import { PublicSignupRepo } from './repositories/public-signup.repo';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import type {
  AddVolunteerShiftType,
  UpdateVolunteerShiftType,
  VolunteerStatus,
} from '../../../../../../libs/common/src';
import type { OperationDataType, Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction, UpdateObject } from 'kysely';
import { sql } from 'kysely';
import { slugAfterRename } from '@common';
import { TRPCError } from '@trpc/server';
import { publicOrgName, publicWorkspaceTimeZone } from '../../lib/public-tenant';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import { REMINDER_LEAD_MS, rescheduleReminders, wasReminded } from '../../lib/jobs/reminder-jobs';

const DEFAULT_FIELDS = ['first_name', 'last_name', 'email', 'mobile', 'notes'];

// Counters live in the shared swept limiter (lib/rate-limiter) so distinct visitor IPs on this
// public endpoint don't accumulate in-process for the life of the server.
const SIGNUP_RATE_LIMIT_MAX = 5;
const SIGNUP_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute

// The shift statuses the automation editor offers as a 'volunteer_shift_status' trigger target
// (SHIFT_STATUS_OPTIONS in apps/frontend/.../workflows/ui/workflow-form.ts). 'signed_up' is
// deliberately absent — signups fire the separate 'volunteer_signup' trigger.
const AUTOMATION_SHIFT_STATUSES: readonly string[] = ['attended', 'no_show', 'cancelled'];

/**
 * The volunteer status of someone who signs up on the public page and had none, as for "I want to
 * volunteer" in a door survey or on a giving page. Staff make them active. It is what puts them in the
 * "All Volunteers" list and in the volunteer pickers; the tag does not.
 */
const SIGNUP_VOLUNTEER_STATUS = 'prospective' satisfies VolunteerStatus;

type LockedEvent = Awaited<ReturnType<VolunteerEventsRepo['lockEvent']>>;

interface ShiftTarget {
  tenant_id: string;
  event_id: string;
  person_id: string;
  shift_id: string;
}

export class VolunteerEventsController extends BaseController<'volunteer_events', VolunteerEventsRepo> {
  private readonly reminderJobs = new ShiftReminderJobsRepo();
  private readonly signupRepo = new PublicSignupRepo();

  constructor() {
    super(new VolunteerEventsRepo());
  }

  public async getAllEvents(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.getRepo().getAllEventsWithCount({
      tenant_id: auth.tenant_id,
      options,
    });
  }

  // payload is the pre-coercion wire shape (start_time/end_time arrive as ISO
  // strings from the tRPC boundary, not Date); typing it to the parsed DTO would
  // reject those. Left loose at this coercion boundary — see events/controller.
  public async addEvent(payload: AddVolunteerEventType, auth: IAuthKeyPayload) {
    const existing = await this.getRepo().findEventIdBySlug({ tenant_id: auth.tenant_id, slug: payload.slug });
    if (existing) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'That page address is already in use. Try adding the date.',
      });
    }

    if (payload.start_time && payload.end_time && new Date(payload.end_time) <= new Date(payload.start_time)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'The end date and time must be after the start.' });
    }

    const row = {
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
      name: payload.name,
      description: payload.description ?? null,
      location_address: payload.location_address ?? null,
      start_time: payload.start_time,
      end_time: payload.end_time,
      capacity: payload.capacity ?? null,
      contact_email: payload.contact_email ?? null,
      contact_phone: payload.contact_phone ?? null,
      is_private: payload.is_private ?? false,
      send_reminder: payload.send_reminder ?? true,
      send_signup_confirmation: payload.send_signup_confirmation ?? true,
      send_volunteer_alert: payload.send_volunteer_alert ?? true,
      slug: payload.slug,
      // `fields` is a jsonb column but the generated Kysely model types it as `string[]`.
      // node-postgres serializes a raw JS array parameter as a Postgres ARRAY literal
      // (e.g. `{a,b,c}`), which Postgres then rejects as invalid JSON for a jsonb column.
      // Stringifying it first makes node-postgres send plain text, which Postgres casts
      // to jsonb correctly.
      fields: JSON.stringify(payload.fields ?? DEFAULT_FIELDS) as unknown as string[],
    } as OperationDataType<'volunteer_events', 'insert'>;
    return this.add(row);
  }

  public async checkSlugUnique(slug: string, excludeId: string | null, _auth: IAuthKeyPayload) {
    if (!slug) return { unique: true };
    const existing = await this.getRepo().findEventIdBySlug({
      tenant_id: _auth.tenant_id,
      slug,
      ...(excludeId ? { exclude_id: excludeId } : {}),
    });
    return { unique: !existing };
  }

  // Loose at the coercion boundary, same as addEvent above.
  public async updateEvent(id: string, payload: UpdateVolunteerEventType, auth: IAuthKeyPayload) {
    if (payload.slug) {
      const existing = await this.getRepo().findEventIdBySlug({
        tenant_id: auth.tenant_id,
        slug: payload.slug,
        exclude_id: id,
      });
      if (existing) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'That page address is already in use. Try adding the date.',
        });
      }
    }

    if (payload.start_time && payload.end_time && new Date(payload.end_time) <= new Date(payload.start_time)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'The end date and time must be after the start.' });
    }

    // `fields` is a jsonb column but modeled as `string[]`; pull it out of the raw payload
    // spread and stringify it so node-postgres sends valid JSON text instead of a Postgres
    // ARRAY literal (see addEvent() above for the full explanation).
    const { fields, ...restPayload } = payload;
    const row = {
      ...restPayload,
      ...(fields !== undefined ? { fields: JSON.stringify(fields) as unknown as string[] } : {}),
      updatedby_id: auth.user_id,
    } as OperationDataType<'volunteer_events', 'update'>;
    const before = await this.getRepo().findReminderSettings({ tenant_id: auth.tenant_id, id });
    const result = await this.update({
      tenant_id: auth.tenant_id,
      id,
      row,
    });

    // Only when this save moved the start or switched reminders on or off. The form sends every field
    // on every save, so doing this each time emailed everyone again in the last 24 hours.
    try {
      await this.syncReminders(id, before, auth);
    } catch (err) {
      logger.error({ err }, 'Failed to re-schedule shift reminders');
    }

    return result;
  }

  private async syncReminders(
    id: string,
    before: { start_time: Date; send_reminder: boolean } | undefined,
    auth: IAuthKeyPayload,
  ): Promise<void> {
    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const event = await this.getRepo().lockEvent(trx, { tenant_id: auth.tenant_id, event_id: String(id) });
        const startTime = new Date(event.start_time);
        const startChanged = before ? new Date(before.start_time).getTime() !== startTime.getTime() : false;
        const wasOn = before?.send_reminder !== false;
        const isOn = event.send_reminder !== false;
        if (isOn === wasOn && !startChanged) return;

        const people = isOn
          ? await this.getRepo().findSignedUpShifts({ tenant_id: auth.tenant_id, event_id: event.id }, trx)
          : [];
        await rescheduleReminders(trx, {
          tenant_id: auth.tenant_id,
          event_id: event.id,
          type: 'send-shift-reminder',
          start_time: startTime,
          start_changed: startChanged,
          targets: people.map((p) => ({ id: String(p.id), person_id: String(p.person_id) })),
        });
      });
  }

  public async getShiftsForEvent(event_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getShiftsForEvent({
      tenant_id: auth.tenant_id,
      event_id,
    });
  }

  public async signupVolunteer(payload: AddVolunteerShiftType, auth: IAuthKeyPayload) {
    const result = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const event = await this.getRepo().lockEvent(trx, {
          tenant_id: auth.tenant_id,
          event_id: payload.event_id,
        });
        return this.takePlace(trx, event, {
          tenant_id: auth.tenant_id,
          person_id: payload.person_id,
          status: payload.status ?? 'signed_up',
          hours_worked: payload.hours_worked ?? null,
          notes: payload.notes ?? null,
          user_id: auth.user_id,
          alreadySignedUp: () => new ConflictError('This person is already signed up for this shift.'),
        });
      });

    if (result.status === 'signed_up') {
      // Trigger volunteer signup workflows
      try {
        await this.getRepo()
          .transaction()
          .execute(async (trx) => {
            await emitDomainEvent(
              {
                type: 'volunteer.signed_up',
                tenantId: auth.tenant_id,
                personId: String(payload.person_id),
                eventId: String(payload.event_id),
              },
              trx,
            );
          });
      } catch (err) {
        logger.error({ err }, 'Failed to trigger volunteer signup workflows');
      }
    }

    // No 'volunteer_shift_status' trigger here: a new shift starts at 'signed_up', which the
    // automation editor's status picker never offers, so firing it only matched "any status"
    // automations and made signups look like status changes. Signups are covered by the
    // separate 'volunteer_signup' trigger fired above.

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'assign',
        entity: 'volunteer_shifts',
        entity_id: String(result.id),
        quantity: 1,
        metadata: { id: result.id, event_id: payload.event_id, person_id: payload.person_id },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log shift signup activity');
    }

    return result;
  }

  /**
   * Give one person a place at an event that `lockEvent` has locked in this transaction, and queue
   * their reminder with it. The public form and the staff screen both come through here.
   */
  private async takePlace(
    trx: Transaction<Models>,
    event: LockedEvent,
    input: {
      tenant_id: string;
      person_id: string;
      status: ShiftStatus;
      hours_worked: number | null;
      notes: string | null;
      user_id: string;
      alreadySignedUp: () => Error;
    },
  ) {
    const { shift, previous } = await this.getRepo().signupVolunteer(
      { ...input, event_id: event.id, capacity: event.capacity },
      trx,
    );
    const target: ShiftTarget = {
      tenant_id: input.tenant_id,
      event_id: event.id,
      person_id: input.person_id,
      shift_id: String(shift.id),
    };
    if (previous) {
      // Keep what the cancelled shift said; its row now holds the new sign-up.
      await this.userActivity.log(
        {
          tenant_id: input.tenant_id,
          user_id: input.user_id,
          activity: 'update',
          entity: 'volunteer_shifts',
          entity_id: target.shift_id,
          quantity: 1,
          metadata: {
            id: target.shift_id,
            event_id: event.id,
            person_id: input.person_id,
            signed_up_again: true,
            changes: { status: { from: previous.status, to: shift.status } },
            previous,
          },
        },
        trx,
      );
      await this.clearShiftReminder(trx, target);
    }
    if (shift.status === 'signed_up') await this.queueShiftReminder(trx, event, target);
    return shift;
  }

  private async queueShiftReminder(trx: Transaction<Models>, event: LockedEvent, target: ShiftTarget): Promise<void> {
    const startMs = new Date(event.start_time).getTime();
    const nowMs = Date.now();
    if (event.send_reminder === false || startMs <= nowMs) return;
    await this.reminderJobs.queueShiftReminder(
      {
        tenant_id: target.tenant_id,
        shift_id: target.shift_id,
        event_id: target.event_id,
        person_id: target.person_id,
        run_at: new Date(Math.max(nowMs, startMs - REMINDER_LEAD_MS)),
        start_time: new Date(event.start_time),
      },
      trx,
    );
  }

  private async clearShiftReminder(
    trx: Transaction<Models>,
    target: Pick<ShiftTarget, 'tenant_id' | 'shift_id'>,
  ): Promise<void> {
    await this.reminderJobs.deletePendingReminderForShift(
      { tenant_id: target.tenant_id, shift_id: target.shift_id },
      trx,
    );
  }

  /**
   * Write a shift change. Moving a cancelled shift to any other status takes a place, so it is refused
   * when the event is full. The reminder is written with it: removed when the volunteer is no longer
   * due to come, queued again when they are. Returns the status the shift had before.
   */
  private async changeShift(id: string, payload: UpdateVolunteerShiftType, auth: IAuthKeyPayload) {
    const repo = this.getRepo();
    return repo.transaction().execute(async (trx) => {
      const read = () => repo.findShiftForChange(trx, { tenant_id: auth.tenant_id, id });
      const found = await read();
      if (!found) return { result: undefined, statusBefore: undefined };
      const event = await repo.lockEvent(trx, { tenant_id: auth.tenant_id, event_id: String(found.event_id) });
      // Read again now that nobody else can change who is coming.
      const before = await read();
      if (!before) return { result: undefined, statusBefore: undefined };

      if (before.status === 'cancelled' && payload.status && payload.status !== 'cancelled') {
        await repo.assertPlaceFree(trx, { tenant_id: auth.tenant_id, event_id: event.id, capacity: event.capacity });
      }
      const result = await repo.updateShift(
        { tenant_id: auth.tenant_id, id, row: payload, user_id: auth.user_id },
        trx,
      );
      // Only on a real change: the shift form sends the status on every save, and inside the last 24
      // hours a reminder queued again goes out at once.
      if (payload.status && payload.status !== before.status) {
        const target: ShiftTarget = {
          tenant_id: auth.tenant_id,
          event_id: event.id,
          person_id: String(before.person_id),
          shift_id: String(id),
        };
        await this.clearShiftReminder(trx, target);
        if (payload.status === 'signed_up') {
          // Undoing a wrong 'attended' or 'no_show': the reminder may have gone out before it.
          const reminded = await wasReminded(trx, {
            tenant_id: auth.tenant_id,
            type: 'send-shift-reminder',
            target_id: target.shift_id,
            start_time: new Date(event.start_time),
          });
          if (before.status === 'cancelled' || !reminded) await this.queueShiftReminder(trx, event, target);
        }
      }
      return { result, statusBefore: before.status };
    });
  }

  public async updateShift(id: string, payload: UpdateVolunteerShiftType, auth: IAuthKeyPayload) {
    const newStatus = payload.status;

    // The shift form sends the current status on every save (including hours/notes edits), so the
    // payload carrying a status is not proof the status changed.
    const { result, statusBefore } = await this.changeShift(id, payload, auth);

    if (result) {
      // Trigger volunteer shift status workflows, but only on a real change to a status the
      // automation editor's picker offers — so an hours/notes save never re-fires them.
      if (newStatus && newStatus !== statusBefore && AUTOMATION_SHIFT_STATUSES.includes(newStatus)) {
        try {
          await this.getRepo()
            .transaction()
            .execute(async (trx) => {
              await emitDomainEvent(
                {
                  type: 'volunteer.shift_status_changed',
                  tenantId: auth.tenant_id,
                  personId: String(result.person_id),
                  status: newStatus,
                },
                trx,
              );
            });
        } catch (err) {
          logger.error({ err }, 'Failed to trigger volunteer_shift_status workflows');
        }
      }
    }

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'volunteer_shifts',
        entity_id: id,
        quantity: 1,
        metadata: { id, status: payload.status, ...(result ? { event_id: String(result.event_id) } : {}) },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log shift update activity');
    }

    return result;
  }

  public async deleteShift(id: string, auth: IAuthKeyPayload) {
    const eventId = await this.getRepo().deleteShift({
      tenant_id: auth.tenant_id,
      id,
    });
    const result = eventId !== null;

    if (result) {
      try {
        await this.reminderJobs.deletePendingReminderForShift({ tenant_id: auth.tenant_id, shift_id: String(id) });
      } catch (err) {
        logger.error({ err }, 'Failed to delete pending shift reminder job');
      }
    }

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'delete',
        entity: 'volunteer_shifts',
        entity_id: id,
        quantity: 1,
        metadata: { id, ...(eventId === null ? {} : { event_id: eventId }) },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log shift delete activity');
    }

    return result;
  }

  public async getHistoryForPerson(person_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getHistoryForPerson({
      tenant_id: auth.tenant_id,
      person_id,
    });
  }

  public async getVolunteerStats(person_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getVolunteerStats({
      tenant_id: auth.tenant_id,
      person_id,
    });
  }

  public async getTenantPublic(tenantId: string) {
    return this.signupRepo.findTenantName(tenantId);
  }

  public async getUpcomingEventsPublic(tenantId: string) {
    return this.getRepo().findUpcomingPublicEvents(tenantId);
  }

  /**
   * Public signup-page lookup. Tenant-scoped by slug: volunteer-event slugs are unique per tenant,
   * and the tenant is resolved from the subdomain (lib/public-tenant) before any event query runs.
   */
  public async getEventPublic(tenantId: string, slug: string) {
    return this.getRepo().findPublicEventBySlug(tenantId, slug);
  }

  /**
   * Everything the public /v/:slug SPA page renders in one payload: the event, live signup count,
   * the org name, and the time zone the event's times are in. Unknown slugs throw NOT_FOUND.
   * On a plan without shifts it answers `closed`, with only the shift's name and the org name.
   */
  public async getPublicEventConfig(tenantId: string, slug: string) {
    const event = await this.getEventPublic(tenantId, slug);
    if (!event) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that shift. It may have been deleted.' });
    }

    if (!(await this.planHasShifts(tenantId))) {
      return { status: 'closed' as const, orgName: await publicOrgName(tenantId), name: String(event.name) };
    }

    const [orgName, timeZone] = await Promise.all([publicOrgName(tenantId), publicWorkspaceTimeZone(tenantId)]);
    const volunteersCount = Number(event.volunteers_count || 0);
    const isPast = new Date(event.end_time) < new Date();
    const isFull = event.capacity !== null && volunteersCount >= event.capacity;
    const remaining = event.capacity !== null ? Math.max(0, event.capacity - volunteersCount) : null;

    const fields: string[] = Array.isArray(event.fields)
      ? event.fields
      : typeof event.fields === 'string'
        ? JSON.parse(event.fields)
        : ['first_name', 'last_name', 'email', 'mobile', 'notes'];

    return {
      orgName,
      timeZone,
      event: {
        name: String(event.name),
        description: event.description ?? null,
        location_address: event.location_address ?? null,
        start_time: event.start_time,
        end_time: event.end_time,
        capacity: event.capacity ?? null,
        contact_email: event.contact_email ?? null,
        contact_phone: event.contact_phone ?? null,
        is_private: !!event.is_private,
        fields,
      },
      volunteersCount,
      isPast,
      isFull,
      remaining,
    };
  }

  /** Whether the workspace's plan has shifts. Without them its public pages take no sign-ups. */
  private planHasShifts(tenantId: string): Promise<boolean> {
    return hasPlanFeature(this.getRepo().db, tenantId, 'volunteers');
  }

  /** Upcoming public volunteer events for the tenant's /volunteer listing page. None on a plan without shifts. */
  public async getPublicEventListing(tenantId: string) {
    const [orgName, timeZone, open] = await Promise.all([
      publicOrgName(tenantId),
      publicWorkspaceTimeZone(tenantId),
      this.planHasShifts(tenantId),
    ]);
    const events = open ? await this.getUpcomingEventsPublic(tenantId) : [];
    return {
      orgName,
      timeZone,
      events: events.map((ev) => {
        const volunteersCount = Number(ev.volunteers_count || 0);
        const remaining = ev.capacity !== null ? Math.max(0, ev.capacity - volunteersCount) : null;
        return {
          slug: String(ev.slug),
          name: String(ev.name),
          description: ev.description ?? null,
          location_address: ev.location_address ?? null,
          start_time: ev.start_time,
          end_time: ev.end_time,
          capacity: ev.capacity ?? null,
          isFull: ev.capacity !== null && volunteersCount >= ev.capacity,
          remaining,
        };
      }),
    };
  }

  public async signupVolunteerPublic(
    tenantId: string,
    slug: string,
    body: unknown,
    clientIp: string,
    opts?: { skipIpRateLimit?: boolean },
  ) {
    // 1. Rate limiting check. Keyed (workspace-API-key) submissions skip the per-IP window —
    // they come from one integration server and are rate-limited per tenant by the route.
    if (!opts?.skipIpRateLimit) {
      if (isRateLimited(`volunteer-signup:${clientIp}`, SIGNUP_RATE_LIMIT_MAX, SIGNUP_RATE_LIMIT_WINDOW_MS)) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many tries. Try again in a minute.',
        });
      }
    }
    const payload = parsePublicSubmission(body);

    // 2. Fetch the event — tenant-scoped by slug
    const event = await this.getEventPublic(tenantId, slug);
    if (!event) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'We couldn’t find that shift. It may have been deleted.',
      });
    }

    if (!(await this.planHasShifts(tenantId))) {
      throw new PublicPageClosedError('Sign-up is closed', 'Your sign-up was not saved.');
    }

    if (!opts?.skipIpRateLimit) await checkSignupLimit('volunteer-signup', tenantId, clientIp);

    // 3. Honeypot check
    if (payload['_hp'] && payload['_hp'].trim().length > 0) {
      logger.warn(`Spam bot detected from IP ${clientIp} for volunteer event ${slug}`);
      return { success: true }; // Silent mock success
    }

    // 4. Validate email
    const email = requireSubmissionEmail(payload);

    if (new Date(event.end_time) < new Date()) {
      throw new BadRequestError('This shift has ended and sign-up is closed.');
    }

    const answers = readPublicEventAnswers(payload, event.fields);
    const { firstName, lastName, mobile, notes, address } = answers;

    // 5. Transaction to find/create person, tags, and shift
    const saveSignup = () =>
      this.getRepo()
        .transaction()
        .execute(async (trx: Transaction<Models>) => {
          const tenantRow = await this.signupRepo.findTenantSignupDefaults(trx, tenantId);

          const householdId = tenantRow?.placeholder_household_id;
          const creatorId = tenantRow?.admin_id;

          if (!householdId) {
            throw new Error('Tenant placeholder household is not configured.');
          }
          if (!creatorId) {
            throw new Error('Tenant admin_id is not configured.');
          }

          // Before anything is written, so that people going for the last place take turns.
          const lockedEvent = await this.getRepo().lockEvent(trx, { tenant_id: tenantId, event_id: String(event.id) });

          const campaignId = await this.getCampaignId(tenantId, trx);

          // Find or create person
          const byEmail = { tenant_id: tenantId, lowercase_email: email.toLowerCase() };
          let existing = await this.signupRepo.findPersonByEmail(trx, byEmail);
          let personId: string | undefined;

          if (!existing) {
            const insertRow = {
              tenant_id: tenantId,
              campaign_id: campaignId,
              household_id: householdId,
              createdby_id: creatorId,
              updatedby_id: creatorId,
              first_name: firstName,
              last_name: lastName,
              email: email,
              mobile: mobile,
              notes: notes,
              volunteer_status: SIGNUP_VOLUNTEER_STATUS,
            };
            const insertRes = await this.signupRepo.insertPerson(trx, insertRow);
            if (insertRes) {
              personId = String(insertRes.id);
              if (address) {
                const given = { tenantId, personId, campaignId, userId: String(creatorId), address };
                await emitDomainEvent({ type: 'person.address_submitted', ...given }, trx);
              }

              // Trigger contact created workflow
              try {
                await emitDomainEvent({ type: 'person.created', tenantId, personId, origin: 'volunteer_signup' }, trx);
              } catch (err) {
                logger.error({ err }, 'Failed to trigger contact_created workflow in signupVolunteerPublic');
              }
            } else {
              // Another submission of this visitor added them a moment ago.
              existing = await this.signupRepo.findPersonByEmail(trx, byEmail);
            }
          }

          if (existing) {
            personId = String(existing.id);
            const updateRow: UpdateObject<Models, 'persons'> = {
              updatedby_id: creatorId,
              updated_at: sql`now()`,
            };
            if (!existing.first_name && firstName) updateRow.first_name = firstName;
            if (!existing.last_name && lastName) updateRow.last_name = lastName;
            Object.assign(updateRow, slugAfterRename(updateRow, existing));
            if (!existing.mobile && mobile) updateRow.mobile = mobile;
            if (existing.volunteer_status == null) updateRow.volunteer_status = SIGNUP_VOLUNTEER_STATUS;
            // Notes stay on the shift: anyone can type this person's address, so a visitor must not be
            // able to write in their record.

            if (Object.keys(updateRow).length > 2) {
              await this.signupRepo.updatePerson(trx, { tenant_id: tenantId, id: existing.id, row: updateRow });
            }
          }
          // Only possible when that person was deleted in the instant between the two statements.
          if (personId === undefined) throw new Error('The volunteer was neither found nor added.');

          // Refuses a second sign-up and a full event; brings back a shift they cancelled.
          await this.takePlace(trx, lockedEvent, {
            tenant_id: tenantId,
            person_id: personId,
            status: 'signed_up',
            hours_worked: null,
            notes: existing ? notesWithAddress(answers) : notes,
            user_id: String(creatorId),
            alreadySignedUp: () => new BadRequestError('You are already signed up for this shift.'),
          });

          // Add tag "volunteer" and "event: <event name>"
          const allTagsToApply = ['volunteer', `event: ${event.name}`];
          for (const tagName of allTagsToApply) {
            const normalizedTagName = tagName.trim().toLowerCase();
            if (!normalizedTagName) continue;

            const tag = await this.signupRepo.findOrCreateTag(trx, {
              tenant_id: tenantId,
              name: normalizedTagName,
              user_id: creatorId,
            });
            const mapExists = await this.signupRepo.findPersonTag(trx, {
              tenant_id: tenantId,
              person_id: personId,
              tag_id: tag.id,
            });

            if (!mapExists) {
              await this.signupRepo.insertPersonTag(trx, {
                tenant_id: tenantId,
                person_id: personId,
                tag_id: tag.id,
                user_id: creatorId,
              });

              // Trigger tag_added and specialized subscriber workflows
              try {
                await emitDomainEvent(
                  {
                    type: 'person.tag_added',
                    tenantId,
                    personId,
                    tagId: String(tag.id),
                    tagName: normalizedTagName,
                    origin: 'volunteer_signup',
                  },
                  trx,
                );
              } catch (err) {
                logger.error({ err }, 'Failed to trigger tag_added workflow in signupVolunteerPublic');
              }
            }
          }

          // Log user activity
          await this.signupRepo.insertSignupActivity(trx, {
            tenant_id: tenantId,
            user_id: creatorId,
            event_id: String(event.id),
            person_id: personId,
            email,
          });

          // Queue email notification job in background
          await this.reminderJobs.queueSignupNotification(trx, {
            tenant_id: tenantId,
            event_id: String(event.id),
            email,
            first_name: firstName,
            last_name: lastName,
            mobile,
            notes,
          });

          // Trigger volunteer signup workflows
          try {
            await emitDomainEvent({ type: 'volunteer.signed_up', tenantId, personId, eventId: String(event.id) }, trx);
          } catch (err) {
            logger.error({ err }, 'Failed to trigger volunteer signup workflows in public form');
          }
        });
    // Staff can merge this person away between the lookup and the shift. A new run finds the kept one.
    await runAgainAfterCollision(saveSignup, { also: [MISSING_REFERENCE] });

    return { success: true };
  }

  private async getCampaignId(tenantId: string, trx: Transaction<Models>): Promise<string> {
    const row = await this.signupRepo.findCurrentCampaignSetting(trx, tenantId);

    if (row) {
      const value = row.value;
      if (typeof value === 'number' || typeof value === 'string') {
        return String(value);
      }
      if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
        const id = (value as Record<string, unknown>)['id'];
        if (typeof id === 'number' || typeof id === 'string') {
          return String(id);
        }
      }
    }

    const campaignRow = await this.signupRepo.findAnyCampaignId(trx, tenantId);

    if (campaignRow) {
      return String(campaignRow.id);
    }

    throw new Error('No campaign found for this tenant.');
  }
}
