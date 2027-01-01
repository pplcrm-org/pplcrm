import type { Kysely, Transaction } from 'kysely';

import type { DoorResultTrigger, EventAttendanceTriggerStatus } from '../../../../../libs/common/src';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Things that happened to a supporter, announced by the module where they happened.
 *
 * A module that creates a person, adds a tag or records a gift calls `emitDomainEvent` and knows
 * nothing about who reacts. Automations (workflows) and Zapier register their reactions in
 * `modules/event-subscribers.ts`. Before this, each of those modules imported the workflows
 * controller to call it directly, which is how ten modules came to depend on one.
 *
 * Delivery is in-process and awaited. The caller's transaction is handed to every subscriber, so
 * what a subscriber writes commits or rolls back with the write that caused the event. Nothing is
 * stored: work that must happen later is queued by the subscriber through `background_jobs`.
 */

export type DomainEventDb = Kysely<Models> | Transaction<Models>;

/**
 * Where a person or a tag came from: the app and the API (`crm`), the volunteer phone app at a door
 * (`canvassing`), a volunteer link (`volunteer_link`), or one of the public pages.
 */
export type DomainEventOrigin =
  'canvassing' | 'crm' | 'event_registration' | 'volunteer_link' | 'volunteer_signup' | 'web_form';

interface PersonEvent {
  personId: string;
  tenantId: string;
}

export type DomainEvent =
  /** `person` is the stored row, when the emitter has it. */
  | (PersonEvent & { origin: DomainEventOrigin; person?: Record<string, unknown>; type: 'person.created' })
  | (PersonEvent & { person: Record<string, unknown>; type: 'person.updated' })
  /**
   * A person who has just been created on a public event page or volunteer page gave an address
   * (`address` holds the parts they typed). Never announced for a contact who was there already: anyone
   * can type their email address, so their household must not change. Announce it in the transaction
   * that created the person, before `person.created`.
   */
  | (PersonEvent & {
      address: Readonly<Record<string, string>>;
      campaignId: string;
      type: 'person.address_submitted';
      userId: string;
    })
  /** One event for the whole action, so that deleting 2,000 people is not announced 2,000 times. */
  | {
      people: Array<{ email: string | null; first_name: string | null; id: string; last_name: string | null }>;
      tenantId: string;
      type: 'people.deleted';
    }
  | (PersonEvent & {
      origin: DomainEventOrigin;
      tagId: string;
      tagName: string;
      tagType?: string;
      type: 'person.tag_added';
    })
  /**
   * One tag added to many people at once, or by an automation step. `personIds` holds only those who
   * did not have it yet. Automations are started later by a background job.
   */
  | {
      /** The automation whose step added the tag. The tag does not start that same automation. */
      byWorkflowId?: string;
      personIds: string[];
      tagId: string;
      tagName: string;
      tagType: string;
      tenantId: string;
      type: 'people.tag_added';
    }
  | (PersonEvent & { tagName: string; tagType: string; type: 'person.tag_removed' })
  /** One tag removed from many people at once. `personIds` holds only those who had it. */
  | { personIds: string[]; tagName: string; tagType: string; tenantId: string; type: 'people.tag_removed' }
  | (PersonEvent & { status: 'subscribed' | 'unsubscribed'; type: 'person.subscription_changed' })
  /** Many people became subscribers at once. Starts no automation; only the plan's subscriber count reacts. */
  | { tenantId: string; type: 'people.subscribed' }
  | (PersonEvent & { listId: string; type: 'person.joined_list' })
  | (PersonEvent & { eventId: string; type: 'volunteer.signed_up' })
  | (PersonEvent & { status: string; type: 'volunteer.shift_status_changed' })
  | (PersonEvent & { eventId: string; type: 'event.registered' })
  /** A registration that became attended or no-show. A walk-in announces it too, after `event.registered`. */
  | (PersonEvent & {
      eventId: string;
      status: EventAttendanceTriggerStatus;
      triggerKey?: string;
      type: 'event.attendance_changed';
    })
  /** What a canvasser recorded about a resident. One survey can announce several results. */
  | (PersonEvent & { result: DoorResultTrigger; triggerKey?: string; type: 'door.result_recorded' })
  /** Any gift that was paid, also a later one of a monthly pledge. Announced in its transaction. */
  | (PersonEvent & { donationId: string; type: 'donation.received' })
  /**
   * A donor's first gift. Later gifts announce nothing. Announced by a background job, which can run
   * twice: `triggerKey` is the same both times.
   */
  | (PersonEvent & { triggerKey?: string; type: 'donation.first_gift_recorded' })
  /** A monthly gift that was paid until now could not be collected. Announced by a background job. */
  | (PersonEvent & { triggerKey?: string; type: 'donation.monthly_gift_failed' })
  | (PersonEvent & { stripeEventType: string; type: 'payment.event' })
  | (PersonEvent & { formId: string; type: 'web_form.submitted' })
  | (PersonEvent & { type: 'sign.delivered' });

export type DomainEventType = DomainEvent['type'];
export type DomainEventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }>;
export type DomainEventHandler<T extends DomainEventType> = (
  event: DomainEventOf<T>,
  db?: DomainEventDb,
) => Promise<void>;

type AnyHandler = (event: DomainEvent, db?: DomainEventDb) => Promise<void>;

const subscribers = new Map<DomainEventType, AnyHandler[]>();

function isEventOf<T extends DomainEventType>(event: DomainEvent, type: T): event is DomainEventOf<T> {
  return event.type === type;
}

/** Register a reaction to one kind of event. Several may be registered; they run in this order. */
export function onDomainEvent<T extends DomainEventType>(type: T, handler: DomainEventHandler<T>): void {
  const wrapped: AnyHandler = async (event, db) => {
    if (isEventOf(event, type)) await handler(event, db);
  };
  subscribers.set(type, [...(subscribers.get(type) ?? []), wrapped]);
}

/** For specs that register their own subscribers. */
export function clearDomainEventSubscribers(): void {
  subscribers.clear();
}

/**
 * Announce an event to every subscriber of its type, inside `db` when the caller has a
 * transaction open.
 *
 * Every subscriber runs even when an earlier one throws, as each reaction used to be attempted on
 * its own; the first error is then thrown, so a caller that treats the reactions as best-effort
 * keeps its own try/catch and a caller inside a transaction still rolls back.
 *
 * Throws when no subscriber is registered at all. That means the process never called
 * `installDomainEventSubscribers()`, and silently doing nothing would switch every automation off.
 */
export async function emitDomainEvent(event: DomainEvent, db?: DomainEventDb): Promise<void> {
  if (subscribers.size === 0) {
    throw new Error('emitDomainEvent: no subscribers are installed. Call installDomainEventSubscribers() at startup.');
  }

  let firstError: unknown;
  let failed = false;
  for (const handler of subscribers.get(event.type) ?? []) {
    try {
      await handler(event, db);
    } catch (err) {
      if (!failed) firstError = err;
      failed = true;
    }
  }
  if (failed) throw firstError;
}
