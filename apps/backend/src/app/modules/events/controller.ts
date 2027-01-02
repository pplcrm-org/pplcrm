import type {
  AddEventType,
  AddRegistrationType,
  AddTicketTypeType,
  getAllOptionsType,
  UpdateEventType,
  UpdateTicketTypeType,
} from '../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';
import type { Transaction } from 'kysely';
import { sql } from 'kysely';
import { slugAfterRename } from '@common';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { NotFoundError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import {
  checkSignupLimit,
  parsePublicSubmission,
  PublicPageClosedError,
  requireSubmissionEmail,
} from '../../lib/public-submission';
import { notesWithAddress, readPublicEventAnswers } from '../../lib/public-event-answers';
import { hasPlanFeature } from '../../lib/plan-gate';
import { newPreviewToken, samePreviewToken } from '../../lib/preview-link';
import { isRateLimited } from '../../lib/rate-limiter';
import { MISSING_REFERENCE, runAgainAfterCollision } from '../../lib/run-again';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { publicOrgName, publicWorkspaceCurrency, publicWorkspaceTimeZone } from '../../lib/public-tenant';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import { REMINDER_LEAD_MS, rescheduleReminders, wasReminded } from '../../lib/jobs/reminder-jobs';
import { EventsRepo, type PreviousRegistration, type RegistrationStatus } from './repositories/events.repo';
import { RegistrationJobsRepo } from './repositories/registration-jobs.repo';
import { PublicRsvpRepo } from './repositories/public-rsvp.repo';

const DEFAULT_FIELDS = ['first_name', 'last_name', 'email', 'mobile', 'notes'];

/** How many upcoming events a public listing shows. */
const PUBLIC_LISTING_MAX = 12;

// Counters live in the shared swept limiter (lib/rate-limiter) so distinct visitor IPs on this
// public endpoint don't accumulate in-process for the life of the server.
const RSVP_RATE_LIMIT_MAX = 5;
const RSVP_RATE_LIMIT_WINDOW_MS = 60 * 1000;

/** The emails queued for one registration. */
const REGISTRATION_JOBS = ['send-event-registration-confirmation', 'send-event-reminder'] as const;
type RegistrationJob = (typeof REGISTRATION_JOBS)[number];

type LockedEvent = Awaited<ReturnType<EventsRepo['lockEvent']>>;

interface RegistrationUpdate {
  ticket_type_id?: string | null;
  status?: RegistrationStatus;
  checked_in_at?: Date | null;
  notes?: string | null;
  /** The door volunteer who checked the guest in from the companion app. Staff changes leave these out. */
  checked_in_by_name?: string | null;
  checked_in_by_volunteer_id?: string | null;
}

/** Whose account a change to a registration is recorded under. */
interface RegistrationActor {
  tenant_id: string;
  user_id: string;
}

export class EventsController extends BaseController<'events', EventsRepo> {
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly registrationJobs = new RegistrationJobsRepo();
  private readonly rsvpRepo = new PublicRsvpRepo();
  constructor() {
    super(new EventsRepo());
  }

  public async getAllEvents(auth: IAuthKeyPayload, options?: getAllOptionsType) {
    return this.getRepo().getAllEventsWithCount({ tenant_id: auth.tenant_id, options });
  }

  public async addEvent(payload: AddEventType, auth: IAuthKeyPayload) {
    const existing = await this.getRepo().findEventIdBySlug({ tenant_id: auth.tenant_id, slug: payload.slug });

    if (existing) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'That page address is already in use. Try adding the date.',
      });
    }

    const row = {
      tenant_id: auth.tenant_id,
      // The context this event belongs to (§15).
      campaign_id: await this.campaignsRepo.resolveForWrite({
        tenant_id: auth.tenant_id,
        campaign_id: payload.campaign_id,
      }),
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
      slug: payload.slug,
      is_published: payload.is_published ?? false,
      send_reminder: payload.send_reminder ?? true,
      send_registration_confirmation: payload.send_registration_confirmation ?? true,
      // `fields` is a jsonb column but the generated Kysely model types it as `string[]`.
      // node-postgres serializes a raw JS array parameter as a Postgres ARRAY literal
      // (e.g. `{a,b,c}`), which Postgres then rejects as invalid JSON for a jsonb column.
      // Stringifying it first makes node-postgres send plain text, which Postgres casts
      // to jsonb correctly.
      fields: JSON.stringify(payload.fields ?? DEFAULT_FIELDS) as unknown as string[],
    } as OperationDataType<'events', 'insert'>;

    try {
      return await this.add(row);
    } catch (err) {
      if (err instanceof Error && err.message.includes('events_end_after_start_check')) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'The end date and time must be after the start.' });
      }
      throw err;
    }
  }

  /**
   * Public registration-page lookup. Tenant-scoped: event slugs are only unique per tenant, and the
   * tenant is resolved from the subdomain (lib/public-tenant) before any event query runs.
   */
  public async getEventBySlug(tenantId: string, slug: string) {
    return this.getRepo().findPublishedEventBySlug(tenantId, slug);
  }

  /**
   * Everything the public /e/:slug SPA page renders, in one payload: the event, its ticket types,
   * live capacity, the org name, the currency the ticket prices are in, and the
   * time zone the event's times are in. Unpublished/unknown slugs throw NOT_FOUND.
   * An event that takes no registrations (`isClosedToVisitors`) answers `closed`, with only its name and the org name.
   */
  public async getPublicEventConfig(tenantId: string, slug: string, previewToken: string | null = null) {
    const published = await this.getEventBySlug(tenantId, slug);
    // An unpublished event is shown only to a request that carries the word of its private preview
    // link. The page marks it `preview` and sends nothing; `rsvpPublic` refuses it in any case.
    const event = published ?? (await this.findPreviewedEvent(tenantId, slug, previewToken));
    if (!event) {
      throw new NotFoundError('We couldn’t find that event. It may have been deleted.');
    }
    const preview = !published;

    if (await this.isClosedToVisitors(event)) {
      return { status: 'closed' as const, orgName: await publicOrgName(tenantId), name: String(event.name) };
    }

    const eventId = String(event.id);
    const [orgName, currency, timeZone, tickets, regCount] = await Promise.all([
      publicOrgName(tenantId),
      publicWorkspaceCurrency(tenantId),
      publicWorkspaceTimeZone(tenantId),
      this.getTicketTypesByEventId(eventId, tenantId),
      this.getRegistrationCountForEvent(eventId, tenantId),
    ]);

    const now = new Date();
    const isPast = new Date(event.end_time) < now;
    const isFull = event.capacity !== null && regCount >= event.capacity;
    const remaining = event.capacity !== null ? Math.max(0, event.capacity - regCount) : null;

    const fields: string[] = Array.isArray(event.fields)
      ? event.fields
      : typeof event.fields === 'string'
        ? JSON.parse(event.fields)
        : ['first_name', 'last_name', 'email', 'mobile', 'notes'];

    return {
      orgName,
      currency,
      timeZone,
      ...(preview ? { preview: true as const } : {}),
      event: {
        name: String(event.name),
        description: event.description ?? null,
        location_address: event.location_address ?? null,
        start_time: event.start_time,
        end_time: event.end_time,
        capacity: event.capacity ?? null,
        contact_email: event.contact_email ?? null,
        contact_phone: event.contact_phone ?? null,
        fields,
      },
      tickets: tickets.map((t) => ({
        name: String(t.name),
        description: t.description ?? null,
        price_cents: t.price_cents ?? null,
        capacity: t.capacity ?? null,
      })),
      isPast,
      isFull,
      remaining,
    };
  }

  private async findPreviewedEvent(tenantId: string, slug: string, previewToken: string | null) {
    if (previewToken === null) return undefined;
    const event = await this.getRepo().findEventBySlug(tenantId, slug);
    if (!event?.preview_token || !samePreviewToken(previewToken, event.preview_token)) return undefined;
    return event;
  }

  /**
   * The private preview link of an event: whoever has it sees the RSVP page before the event is
   * published. Asking again gives the same link, so one that was already sent keeps working.
   */
  public async sharePreview(id: string, auth: IAuthKeyPayload): Promise<{ preview_token: string }> {
    const existing = await this.getOneById({ tenant_id: auth.tenant_id, id });
    if (!existing) throw new NotFoundError('We couldn’t find that event. It may have been deleted.');
    if (existing.preview_token) return { preview_token: existing.preview_token };
    const token = newPreviewToken();
    await this.getRepo().setPreviewToken(auth.tenant_id, id, auth.user_id, token);
    return { preview_token: token };
  }

  /** Turns the private preview link off. The old link stops working at once. */
  public async stopPreview(id: string, auth: IAuthKeyPayload): Promise<{ preview_token: null }> {
    if (!(await this.getRepo().setPreviewToken(auth.tenant_id, id, auth.user_id, null))) {
      throw new NotFoundError('We couldn’t find that event. It may have been deleted.');
    }
    return { preview_token: null };
  }

  /**
   * The upcoming published events of a workspace, for a public listing such as its one-page site. Each
   * links to its own /e/:slug page. Empty on a plan without events, where those pages are closed.
   */
  public async getPublicEventListing(tenantId: string) {
    const [orgName, timeZone, open] = await Promise.all([
      publicOrgName(tenantId),
      publicWorkspaceTimeZone(tenantId),
      hasPlanFeature(this.getRepo().db, tenantId, 'volunteers'),
    ]);
    const events = open ? await this.getRepo().findUpcomingPublishedEvents(tenantId, PUBLIC_LISTING_MAX) : [];
    return {
      orgName,
      timeZone,
      events: events.map((event) => ({
        slug: String(event.slug),
        name: String(event.name),
        description: event.description ?? null,
        location_address: event.location_address ?? null,
        start_time: event.start_time,
        end_time: event.end_time,
      })),
    };
  }

  /** Whether an event takes no registrations: its campaign is archived, or the plan has no events. */
  private async isClosedToVisitors(event: { tenant_id: string; campaign_id: string }): Promise<boolean> {
    if (await this.isCampaignArchived(event)) return true;
    return !(await hasPlanFeature(this.getRepo().db, String(event.tenant_id), 'volunteers'));
  }

  /** Whether an event takes no registrations because its campaign is archived. In `trx` the answer holds until it ends. */
  private isCampaignArchived(
    event: { tenant_id: string; campaign_id: string },
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    return this.campaignsRepo.isArchived(
      { tenant_id: String(event.tenant_id), campaign_id: String(event.campaign_id) },
      trx,
    );
  }

  private closedError(): PublicPageClosedError {
    return new PublicPageClosedError('Registration is closed', 'Your registration was not saved.');
  }

  public async getRegistrationCountForEvent(eventId: string, tenantId: string): Promise<number> {
    const row = await this.getRepo().countActiveRegistrations(eventId, tenantId);
    return Number(row?.cnt ?? 0);
  }

  public async getTicketTypesByEventId(eventId: string, tenantId: string) {
    return this.getRepo().findTicketTypesByEventId(eventId, tenantId);
  }

  public async checkSlugUnique(slug: string, excludeId: string | null, auth: IAuthKeyPayload) {
    if (!slug) return { unique: true };
    const existing = await this.getRepo().findEventIdBySlug({
      tenant_id: auth.tenant_id,
      slug,
      ...(excludeId ? { exclude_id: excludeId } : {}),
    });
    return { unique: !existing };
  }

  public async updateEvent(id: string, payload: UpdateEventType, auth: IAuthKeyPayload) {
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

    const row = {
      ...payload,
      // See addEvent() above: `fields` is jsonb but modeled as `string[]`; stringify so
      // node-postgres sends valid JSON text instead of a Postgres ARRAY literal.
      ...(payload.fields !== undefined ? { fields: JSON.stringify(payload.fields) as unknown as string[] } : {}),
      updatedby_id: auth.user_id,
    } as OperationDataType<'events', 'update'>;
    const before = await this.getRepo().findReminderSettings({ tenant_id: auth.tenant_id, id });
    let result;
    try {
      result = await this.update({ tenant_id: auth.tenant_id, id, row });
    } catch (err) {
      if (err instanceof Error && err.message.includes('events_end_after_start_check')) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'The end date and time must be after the start.' });
      }
      throw err;
    }

    // Only when this save moved the start or switched reminders on or off. The form sends every field
    // on every save, so doing this each time emailed everyone again in the last 24 hours.
    try {
      await this.syncReminders(id, before, auth);
    } catch (err) {
      logger.error({ err }, 'Failed to re-schedule event reminders');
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
          ? await this.getRepo().findRegisteredRegistrations({ tenant_id: auth.tenant_id, event_id: event.id }, trx)
          : [];
        await rescheduleReminders(trx, {
          tenant_id: auth.tenant_id,
          event_id: event.id,
          type: 'send-event-reminder',
          start_time: startTime,
          start_changed: startChanged,
          targets: people.map((p) => ({ id: String(p.id), person_id: String(p.person_id) })),
        });
      });
  }

  // Ticket types and registrations. They carry no campaign of their own, so each staff method below
  // first checks the event they belong to (§15).

  private assertEventWithinPin(event_id: string, auth: IAuthKeyPayload): Promise<void> {
    return this.getRepo().assertWithinPin({ tenant_id: auth.tenant_id, ids: [event_id] });
  }

  public async getTicketTypesForEvent(event_id: string, auth: IAuthKeyPayload) {
    await this.assertEventWithinPin(event_id, auth);
    return this.getRepo().getTicketTypesForEvent({ tenant_id: auth.tenant_id, event_id });
  }

  public async addTicketType(payload: AddTicketTypeType, auth: IAuthKeyPayload) {
    await this.assertEventWithinPin(String(payload.event_id), auth);
    return this.getRepo().addTicketType({
      tenant_id: auth.tenant_id,
      event_id: payload.event_id,
      name: payload.name,
      description: payload.description ?? null,
      price_cents: payload.price_cents ?? 0,
      capacity: payload.capacity ?? null,
      sort_order: payload.sort_order,
      user_id: auth.user_id,
    });
  }

  public async updateTicketType(id: string, payload: UpdateTicketTypeType, auth: IAuthKeyPayload) {
    await this.getRepo().assertChildWithinPin('event_ticket_types', { tenant_id: auth.tenant_id, id });
    return this.getRepo().updateTicketType({ tenant_id: auth.tenant_id, id, row: payload, user_id: auth.user_id });
  }

  public async deleteTicketType(id: string, auth: IAuthKeyPayload) {
    await this.getRepo().assertChildWithinPin('event_ticket_types', { tenant_id: auth.tenant_id, id });
    return this.getRepo().deleteTicketType({ tenant_id: auth.tenant_id, id });
  }

  /**
   * Persist the drag-to-reorder of an event's ticket types. `ordered_ids` must be exactly the set of
   * this event's ticket type ids (any foreign or missing id is rejected); each id's sort_order is
   * written to its index so the public /e/:slug page shows tickets in the same order as the form.
   */
  public async reorderTicketTypes(payload: { event_id: string; ordered_ids: string[] }, auth: IAuthKeyPayload) {
    await this.assertEventWithinPin(payload.event_id, auth);
    const existing = await this.getRepo().getTicketTypesForEvent({
      tenant_id: auth.tenant_id,
      event_id: payload.event_id,
    });
    const existingIds = new Set(existing.map((t) => String(t.id)));
    const requested = payload.ordered_ids;
    const sameMembers =
      requested.length === existingIds.size &&
      new Set(requested).size === requested.length &&
      requested.every((id) => existingIds.has(id));
    if (!sameMembers) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'The new order must list exactly this event’s ticket types.',
      });
    }
    await this.getRepo().reorderTicketTypes({
      tenant_id: auth.tenant_id,
      event_id: payload.event_id,
      ordered_ids: requested,
      user_id: auth.user_id,
    });
    return { reordered: requested.length };
  }

  // Registrations

  public async getRegistrationsForEvent(event_id: string, auth: IAuthKeyPayload) {
    await this.assertEventWithinPin(event_id, auth);
    return this.getRepo().getRegistrationsForEvent({ tenant_id: auth.tenant_id, event_id });
  }

  public async addRegistration(payload: AddRegistrationType, auth: IAuthKeyPayload) {
    await this.assertEventWithinPin(String(payload.event_id), auth);
    if (payload.ticket_type_id) {
      await this.getRepo().assertChildWithinPin('event_ticket_types', {
        tenant_id: auth.tenant_id,
        id: String(payload.ticket_type_id),
      });
    }
    const status: RegistrationStatus = payload.status ?? 'registered';
    const result = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const event = await this.getRepo().lockEvent(trx, {
          tenant_id: auth.tenant_id,
          event_id: String(payload.event_id),
        });
        return this.register(trx, event, {
          tenant_id: auth.tenant_id,
          person_id: String(payload.person_id),
          ticket_type_id: payload.ticket_type_id ? String(payload.ticket_type_id) : null,
          status,
          notes: payload.notes ?? null,
          user_id: auth.user_id,
          already_registered_message: 'This person is already registered for this event.',
        });
      });

    // Staff-recorded registrations fire the same trigger as public RSVPs. A row created
    // straight into 'cancelled' is not a registration, so it fires nothing.
    if (status !== 'cancelled') {
      try {
        await emitDomainEvent({
          type: 'event.registered',
          tenantId: auth.tenant_id,
          personId: String(payload.person_id),
          eventId: String(payload.event_id),
        });
      } catch (err) {
        logger.error({ err }, 'Failed to trigger event_registered workflow in addRegistration');
      }
    }

    try {
      await this.logRegistration(auth, 'assign', {
        id: String(result.id),
        event_id: String(payload.event_id),
        person_id: String(payload.person_id),
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log registration activity');
    }

    return result;
  }

  /**
   * Give one person a seat at an event that `lockEvent` has locked in this transaction, and queue
   * their emails with it. The public form, the staff screen and a walk-in at the door all come
   * through here.
   */
  public async register(
    trx: Transaction<Models>,
    event: LockedEvent,
    input: {
      tenant_id: string;
      person_id: string;
      ticket_type_id: string | null;
      status: RegistrationStatus;
      notes: string | null;
      user_id: string;
      already_registered_message: string;
    },
  ) {
    const { registration, previous } = await this.getRepo().addRegistration(
      { ...input, event_id: event.id, capacity: event.capacity },
      trx,
    );
    const target = {
      tenant_id: input.tenant_id,
      event_id: event.id,
      person_id: input.person_id,
      registration_id: String(registration.id),
    };
    if (previous) await this.logRegisteredAgain(trx, target, previous, registration.status, input.user_id);
    if (registration.status === 'cancelled') return registration;

    // Emails left over from before the cancellation would go out a second time beside the new ones.
    if (previous) await this.clearRegistrationJobs(trx, target, REGISTRATION_JOBS);
    if (event.send_registration_confirmation !== false) {
      await this.queueRegistrationJob(trx, target, 'send-event-registration-confirmation', new Date());
    }
    await this.queueReminder(trx, event, target);
    return registration;
  }

  /**
   * One activity-log entry about a guest, with the names of the guest and the event. With `trx` it
   * is written in that transaction, so it is kept or undone with the change it describes.
   */
  public async logRegistration(
    auth: RegistrationActor,
    activity: 'assign' | 'update' | 'delete',
    registration: { id: string; event_id: string; person_id: string },
    details: Record<string, unknown> = {},
    trx?: Transaction<Models>,
  ): Promise<void> {
    const { id, event_id, person_id } = registration;
    const names = await this.getRepo().findRegistrationNames({ tenant_id: auth.tenant_id, event_id, person_id }, trx);
    await this.userActivity.log(
      {
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity,
        entity: 'event_registrations',
        entity_id: id,
        quantity: 1,
        metadata: { id, event_id, person_id, ...names, ...details },
      },
      trx,
    );
  }

  /** Keep what the cancelled registration said; its row now holds the new one. */
  private async logRegisteredAgain(
    trx: Transaction<Models>,
    target: { tenant_id: string; event_id: string; person_id: string; registration_id: string },
    previous: PreviousRegistration,
    status: string,
    user_id: string,
  ): Promise<void> {
    await this.userActivity.log(
      {
        tenant_id: target.tenant_id,
        user_id,
        activity: 'update',
        entity: 'event_registrations',
        entity_id: target.registration_id,
        quantity: 1,
        metadata: {
          id: target.registration_id,
          event_id: target.event_id,
          person_id: target.person_id,
          ...(await this.getRepo().findRegistrationNames(target, trx)),
          registered_again: true,
          changes: { status: { from: previous.status, to: status } },
          previous,
        },
      },
      trx,
    );
  }

  private async queueReminder(
    trx: Transaction<Models>,
    event: LockedEvent,
    target: { tenant_id: string; event_id: string; person_id: string; registration_id: string },
  ): Promise<void> {
    const startMs = new Date(event.start_time).getTime();
    const nowMs = Date.now();
    if (event.send_reminder === false || startMs <= nowMs) return;
    const runAt = new Date(Math.max(nowMs, startMs - REMINDER_LEAD_MS));
    await this.queueRegistrationJob(trx, target, 'send-event-reminder', runAt, new Date(event.start_time));
  }

  private async queueRegistrationJob(
    trx: Transaction<Models>,
    target: { tenant_id: string; event_id: string; person_id: string; registration_id: string },
    type: RegistrationJob,
    run_at: Date,
    start_time?: Date,
  ): Promise<void> {
    await this.registrationJobs.queueRegistrationJob(
      {
        tenant_id: target.tenant_id,
        type,
        registration_id: target.registration_id,
        event_id: target.event_id,
        person_id: target.person_id,
        run_at,
        start_time,
      },
      trx,
    );
  }

  private async clearRegistrationJobs(
    trx: Transaction<Models>,
    target: { tenant_id: string; registration_id: string },
    types: readonly RegistrationJob[],
  ): Promise<void> {
    await this.registrationJobs.deletePendingJobsForRegistration(trx, {
      tenant_id: target.tenant_id,
      registration_id: target.registration_id,
      types,
    });
  }

  /**
   * Mark someone as here. `over_capacity` is staff saying yes to "the event is full, check them in
   * anyway?": without it, someone who had cancelled is refused when there is no seat.
   */
  public async checkIn(id: string, auth: IAuthKeyPayload, opts: { over_capacity?: boolean } = {}) {
    await this.getRepo().assertChildWithinPin('event_registrations', { tenant_id: auth.tenant_id, id });
    const checked_in_at = new Date();
    const result = await this.changeRegistration(id, { status: 'attended', checked_in_at }, auth, opts);

    try {
      if (result) {
        await this.logRegistration(auth, 'update', result, {
          status: 'attended',
          checked_in_at: checked_in_at.toISOString(),
          ...(opts.over_capacity ? { over_capacity: true } : {}),
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to log check-in activity');
    }

    return result;
  }

  public async updateRegistration(id: string, payload: RegistrationUpdate, auth: IAuthKeyPayload) {
    await this.getRepo().assertChildWithinPin('event_registrations', { tenant_id: auth.tenant_id, id });
    if (payload.ticket_type_id) {
      await this.getRepo().assertChildWithinPin('event_ticket_types', {
        tenant_id: auth.tenant_id,
        id: String(payload.ticket_type_id),
      });
    }
    const result = await this.changeRegistration(id, payload, auth);

    try {
      if (result) await this.logRegistration(auth, 'update', result, { status: payload.status });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log registration update activity');
    }

    return result;
  }

  /**
   * Change a registration. Moving a cancelled one to any other status takes a seat, and so does moving
   * to another ticket type, so both are refused when there is none, unless staff chose to check the
   * person in anyway (`over_capacity`). The reminder follows the status:
   * removed when the person is no longer due to come, queued again when they are back.
   */
  private async changeRegistration(
    id: string,
    payload: RegistrationUpdate,
    auth: IAuthKeyPayload,
    opts: { over_capacity?: boolean } = {},
  ) {
    return this.getRepo()
      .transaction()
      .execute((trx) => this.changeRegistrationIn(trx, id, payload, auth, opts));
  }

  /**
   * `changeRegistration` inside a transaction the caller opened. The door volunteer's check-in runs
   * here, so it applies the seat rule and the reminder handling of the staff check-in.
   */
  public async changeRegistrationIn(
    trx: Transaction<Models>,
    id: string,
    payload: RegistrationUpdate,
    auth: RegistrationActor,
    opts: { over_capacity?: boolean } = {},
  ) {
    const repo = this.getRepo();
    const read = () => repo.findRegistrationForChange(trx, { tenant_id: auth.tenant_id, id });
    const found = await read();
    if (!found) return undefined;
    const event = await repo.lockEvent(trx, { tenant_id: auth.tenant_id, event_id: String(found.event_id) });
    // Read again now that nobody else can change who is coming.
    const before = await read();
    if (!before) return undefined;

    const status = payload.status ?? before.status;
    const ticketBefore = before.ticket_type_id == null ? null : String(before.ticket_type_id);
    const ticket = payload.ticket_type_id === undefined ? ticketBefore : payload.ticket_type_id || null;
    const comingBack = before.status === 'cancelled' && status !== 'cancelled';
    const returning = before.status !== 'registered' && status === 'registered';
    const seat = { tenant_id: auth.tenant_id, event_id: event.id };
    if (comingBack && !opts.over_capacity) {
      await repo.assertSeatFree(trx, { ...seat, capacity: event.capacity, ticket_type_id: ticket });
    } else if (status !== 'cancelled' && ticket !== null && ticket !== ticketBefore) {
      await repo.assertTicketFree(trx, { ...seat, ticket_type_id: ticket });
    }

    const result = await repo.updateRegistration(
      {
        tenant_id: auth.tenant_id,
        id,
        row: {
          ...(payload.status && payload.status !== 'attended' ? { checked_in_at: null } : {}),
          // A change of status ends what the door volunteer recorded, unless it is theirs.
          ...(payload.status ? { checked_in_by_name: null, checked_in_by_volunteer_id: null } : {}),
          ...payload,
        },
        user_id: auth.user_id,
      },
      trx,
    );

    const target = { ...seat, person_id: String(before.person_id), registration_id: String(id) };
    if (payload.status && payload.status !== 'registered') {
      await this.clearRegistrationJobs(trx, target, ['send-event-reminder']);
    } else if (returning) {
      await this.clearRegistrationJobs(trx, target, ['send-event-reminder']);
      // Undoing a wrong 'attended' or 'no_show': the reminder may have gone out before it.
      const reminded = await wasReminded(trx, {
        tenant_id: auth.tenant_id,
        type: 'send-event-reminder',
        target_id: target.registration_id,
        start_time: new Date(event.start_time),
      });
      if (comingBack || !reminded) await this.queueReminder(trx, event, target);
    }
    return result;
  }

  public async deleteRegistration(id: string, auth: IAuthKeyPayload) {
    await this.getRepo().assertChildWithinPin('event_registrations', { tenant_id: auth.tenant_id, id });
    const deleted = await this.getRepo().deleteRegistration({ tenant_id: auth.tenant_id, id });

    if (deleted) {
      try {
        await this.registrationJobs.deletePendingReminderForRegistration({
          tenant_id: auth.tenant_id,
          registration_id: String(id),
        });
      } catch (err) {
        logger.error({ err }, 'Failed to cancel event reminder on registration delete');
      }

      try {
        await this.logRegistration(auth, 'delete', { id, ...deleted });
      } catch (e) {
        logger.error({ err: e }, 'Failed to log registration delete activity');
      }
    }

    return deleted !== undefined;
  }

  public async getHistoryForPerson(person_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getHistoryForPerson({ tenant_id: auth.tenant_id, person_id });
  }

  public async getEventStats(person_id: string, auth: IAuthKeyPayload) {
    return this.getRepo().getEventStats({ tenant_id: auth.tenant_id, person_id });
  }

  public async rsvpPublic(
    tenantId: string,
    slug: string,
    body: unknown,
    clientIp: string,
    opts?: { skipIpRateLimit?: boolean },
  ) {
    // Rate limiting. Keyed (workspace-API-key) submissions skip the per-IP window — they come
    // from one integration server and are rate-limited per tenant by the route.
    if (!opts?.skipIpRateLimit) {
      if (isRateLimited(`event-rsvp:${clientIp}`, RSVP_RATE_LIMIT_MAX, RSVP_RATE_LIMIT_WINDOW_MS)) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many tries. Try again in a minute.',
        });
      }
    }
    const payload = parsePublicSubmission(body);

    const event = await this.getEventBySlug(tenantId, slug);
    if (!event) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that event. It may have been deleted.' });
    }
    if (await this.isClosedToVisitors(event)) throw this.closedError();
    if (!opts?.skipIpRateLimit) await checkSignupLimit('event-rsvp', tenantId, clientIp);

    // Honeypot
    if (payload['_hp'] && payload['_hp'].trim().length > 0) {
      return { success: true };
    }

    const email = requireSubmissionEmail(payload);

    if (new Date(event.end_time) < new Date()) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'This event has ended and registration is closed.' });
    }

    const answers = readPublicEventAnswers(payload, event.fields);
    const { firstName, lastName, mobile, notes, address } = answers;

    const saveRegistration = () =>
      this.getRepo()
        .transaction()
        .execute(async (trx: Transaction<Models>) => {
          // Asked again, because the campaign may have been archived since the event was loaded.
          if (await this.isCampaignArchived(event, trx)) throw this.closedError();
          const tenantRow = await this.rsvpRepo.findTenantSignupDefaults(trx, tenantId);

          const householdId = tenantRow?.placeholder_household_id;
          const creatorId = tenantRow?.admin_id;

          if (!householdId || !creatorId) {
            throw new Error('Tenant configuration is incomplete.');
          }

          // Before anything else, so that people going for the last seat take turns.
          const lockedEvent = await this.getRepo().lockEvent(trx, { tenant_id: tenantId, event_id: String(event.id) });

          // Find or create person
          const byEmail = { tenant_id: tenantId, lowercase_email: email.toLowerCase() };
          let existing = await this.rsvpRepo.findPersonByEmail(trx, byEmail);
          let personId: string | undefined;

          if (!existing) {
            // `persons.campaign_id` is NOT NULL, so a campaign must be resolved before insert
            // (there is no "campaign-less" person).
            const campaignRow = await this.rsvpRepo.findOldestCampaignId(trx, tenantId);

            if (!campaignRow) {
              throw new Error('Tenant configuration is incomplete.');
            }
            const campaignId = String(campaignRow.id);

            const insertRow = {
              tenant_id: tenantId,
              campaign_id: campaignId,
              household_id: householdId,
              createdby_id: creatorId,
              updatedby_id: creatorId,
              first_name: firstName,
              last_name: lastName,
              email,
              mobile,
              notes,
            };

            const insertRes = await this.rsvpRepo.insertPerson(trx, insertRow);
            if (insertRes) {
              personId = String(insertRes.id);
              if (address) {
                const given = { tenantId, personId, campaignId, userId: String(creatorId), address };
                await emitDomainEvent({ type: 'person.address_submitted', ...given }, trx);
              }

              try {
                await emitDomainEvent(
                  { type: 'person.created', tenantId, personId, origin: 'event_registration' },
                  trx,
                );
              } catch (err) {
                logger.error({ err }, 'Failed to trigger contact_created workflow in rsvpPublic');
              }
            } else {
              // Another submission of this visitor added them a moment ago.
              existing = await this.rsvpRepo.findPersonByEmail(trx, byEmail);
            }
          }

          if (existing) {
            personId = String(existing.id);
            const changes: Pick<
              OperationDataType<'persons', 'update'>,
              'first_name' | 'last_name' | 'mobile' | 'slug'
            > = {};
            if (!existing.first_name && firstName) changes.first_name = firstName;
            if (!existing.last_name && lastName) changes.last_name = lastName;
            Object.assign(changes, slugAfterRename(changes, existing));
            if (!existing.mobile && mobile) changes.mobile = mobile;
            // Notes stay on the registration: anyone can type this person's address, so a visitor must
            // not be able to write in their record.
            if (Object.keys(changes).length > 0) {
              await this.rsvpRepo.updatePerson(trx, {
                tenant_id: tenantId,
                id: existing.id,
                row: { ...changes, updatedby_id: creatorId, updated_at: sql`now()` },
              });
            }
          }
          // Only possible when that person was deleted in the instant between the two statements.
          if (personId === undefined) throw new Error('The registering person was neither found nor added.');

          // Refuses a second registration and a full event; brings back one they cancelled.
          await this.register(trx, lockedEvent, {
            tenant_id: tenantId,
            person_id: personId,
            ticket_type_id: null,
            status: 'registered',
            notes: existing ? notesWithAddress(answers) : notes,
            user_id: String(creatorId),
            already_registered_message: 'You are already registered for this event.',
          });

          // Unlike contact_created above (new people only), this fires for EVERY registrant —
          // an existing supporter registering is exactly the moment an event follow-up
          // automation exists for.
          try {
            await emitDomainEvent({ type: 'event.registered', tenantId, personId, eventId: String(event.id) }, trx);
          } catch (err) {
            logger.error({ err }, 'Failed to trigger event_registered workflow in rsvpPublic');
          }
        });
    // Staff can merge this person away between the lookup and the registration. A new run finds the kept one.
    await runAgainAfterCollision(saveRegistration, { also: [MISSING_REFERENCE] });

    return { success: true };
  }
}
