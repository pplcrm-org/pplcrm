import type { WorkflowTriggerType } from '../../../../../libs/common/src';
import type { Transaction } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import type { DomainEvent, DomainEventDb } from '../lib/domain-events';
import { onDomainEvent } from '../lib/domain-events';
import { providePersonRulesMatcher } from '../lib/person-rules';

/**
 * Who reacts to the events modules announce (see `lib/domain-events.ts`). This file and
 * `modules/trpc.ts` are the two places where modules are wired together; a module that announces
 * an event imports neither workflows nor Zapier.
 *
 * The reacting modules, and the database pool, are imported on first use and never at the top of
 * this file. `installDomainEventSubscribers()` runs in every backend process and before every
 * spec file, most of which never announce an event, and some specs replace the pool before
 * `base.repo` is first loaded.
 */

let installed = false;

const DEFAULT_TAG_TYPE = 'tag';

async function defaultDb(): Promise<DomainEventDb> {
  const { BaseRepository } = await import('../lib/base.repo');
  return BaseRepository.dbInstance;
}

/** Start an automation's matching workflows for this person. */
async function triggerWorkflow(
  event: Extract<DomainEvent, { personId: string }>,
  triggerType: WorkflowTriggerType,
  triggerEventId: string | null,
  db?: DomainEventDb,
  /** See WorkflowsController.enrollPerson. */
  triggerKey?: string,
): Promise<void> {
  const { WorkflowsController } = await import('./workflows/controller');
  const workflows = new WorkflowsController();
  // The transaction and the key are passed only when there is one, so the call reads as it did at the
  // call site.
  const source: [db?: DomainEventDb, triggerKey?: string] = triggerKey ? [db, triggerKey] : db ? [db] : [];
  await workflows.triggerWorkflow(event.tenantId, event.personId, triggerType, triggerEventId, ...source);
}

function installWorkflowSubscribers(): void {
  onDomainEvent('person.created', (event, db) => triggerWorkflow(event, 'contact_created', null, db));
  onDomainEvent('person.tag_added', async (event, db) => {
    const { WorkflowsController } = await import('./workflows/controller');
    const workflows = new WorkflowsController();
    await (db
      ? workflows.triggerTagAdded(event.tenantId, event.personId, event.tagId, event.tagName, db)
      : workflows.triggerTagAdded(event.tenantId, event.personId, event.tagId, event.tagName));
  });
  onDomainEvent('people.tag_added', async (event, db) => {
    const { WorkflowsController } = await import('./workflows/controller');
    await new WorkflowsController().queueTagAddedTriggers(
      {
        tenantId: event.tenantId,
        tagId: event.tagId,
        tagName: event.tagName,
        personIds: event.personIds,
        byWorkflowId: event.byWorkflowId,
      },
      db ?? (await defaultDb()),
    );
  });
  onDomainEvent('person.subscription_changed', async (event, db) => {
    const { WorkflowsController } = await import('./workflows/controller');
    const workflows = new WorkflowsController();
    await (db
      ? workflows.triggerSubscriptionChanged(event.tenantId, event.personId, event.status, db)
      : workflows.triggerSubscriptionChanged(event.tenantId, event.personId, event.status));
  });
  onDomainEvent('person.joined_list', (event, db) => triggerWorkflow(event, 'list_joined', event.listId, db));
  onDomainEvent('volunteer.signed_up', (event, db) => triggerWorkflow(event, 'volunteer_signup', event.eventId, db));
  onDomainEvent('volunteer.shift_status_changed', (event, db) =>
    triggerWorkflow(event, 'volunteer_shift_status', event.status, db),
  );
  onDomainEvent('event.registered', (event, db) => triggerWorkflow(event, 'event_registered', event.eventId, db));
  onDomainEvent('donation.first_gift_recorded', (event, db) =>
    triggerWorkflow(event, 'donation_recorded', null, db, event.triggerKey),
  );
  onDomainEvent('payment.event', (event, db) => triggerWorkflow(event, 'payment_event', event.stripeEventType, db));
  onDomainEvent('web_form.submitted', (event, db) => triggerWorkflow(event, 'web_form_submitted', event.formId, db));
  onDomainEvent('event.attendance_changed', (event, db) =>
    triggerWorkflow(event, 'event_attendance', event.status, db, event.triggerKey),
  );
  onDomainEvent('door.result_recorded', (event, db) =>
    triggerWorkflow(event, 'door_result', event.result, db, event.triggerKey),
  );
  onDomainEvent('donation.monthly_gift_failed', (event, db) =>
    triggerWorkflow(event, 'monthly_gift_failed', null, db, event.triggerKey),
  );
  onDomainEvent('sign.delivered', (event, db) => triggerWorkflow(event, 'sign_delivered', null, db));
}

/** The People module answers which people meet the conditions of an automation. */
function installPersonRules(): void {
  providePersonRulesMatcher(async ({ tenantId, personIds, rules, campaignId }, db) => {
    const { PersonsGridQueryRepo } = await import('./persons/repositories/persons-grid-query.repo');
    const options: Record<string, unknown> = { advancedFilterModel: rules, campaignId: campaignId ?? undefined };
    const { rows } = await new PersonsGridQueryRepo().getAllWithAddress(
      {
        tenant_id: tenantId,
        options,
        personIds,
        idsOnly: { limit: personIds.length },
      },
      isTransaction(db) ? db : undefined,
    );
    return new Set(rows.map((row) => String(row['id'])));
  });
}

/**
 * The subscriber count sets the price and the allowance, so new subscribers may move the workspace up.
 * Fewer can wait for the daily check.
 */
function installBillingSubscribers(): void {
  const recount = async (tenantId: string, db?: DomainEventDb): Promise<void> => {
    const { queueUsageLimitCheck } = await import('./billing/usage-limits');
    await queueUsageLimitCheck(tenantId, db ?? (await defaultDb()));
  };
  onDomainEvent('person.subscription_changed', async (event, db) => {
    if (event.status === 'subscribed') await recount(event.tenantId, db);
  });
  onDomainEvent('people.subscribed', (event, db) => recount(event.tenantId, db));
}

function isTransaction(db: DomainEventDb | undefined): db is Transaction<Models> {
  return db?.isTransaction === true;
}

/** Put a new person in the household of the address they gave. */
function installHouseholdSubscribers(): void {
  onDomainEvent('person.address_submitted', async (event, db) => {
    if (!isTransaction(db)) throw new Error('person.address_submitted must be announced inside a transaction.');
    const { findOrCreateSubmittedAddressHousehold, readSubmittedAddress } =
      await import('./households/submitted-address');
    const address = readSubmittedAddress(event.address);
    if (!address) return;
    const household_id = await findOrCreateSubmittedAddressHousehold(db, {
      tenant_id: event.tenantId,
      campaign_id: event.campaignId,
      user_id: event.userId,
      address,
    });
    await db
      .updateTable('persons')
      .set({ household_id })
      .where('tenant_id', '=', event.tenantId)
      .where('id', '=', event.personId)
      .execute();
  });
}

function findNameAndEmail(
  db: DomainEventDb,
  tenantId: string,
  personId: string,
): Promise<{ email: string | null; first_name: string | null; last_name: string | null } | undefined> {
  return db
    .selectFrom('persons')
    .select(['first_name', 'last_name', 'email'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', personId)
    .executeTakeFirst();
}

/**
 * Zapier hears about every created person and every added tag that is announced, wherever it came
 * from: the CRM and the API, a public form, an event registration, a volunteer signup, a door, a
 * volunteer link and the "Add tag" step of an automation. Bulk imports announce no event here, so an
 * imported person does not notify Zapier.
 *
 * The public pages announce inside their transaction and without the stored row, so the row is
 * read here through that same transaction, and the Zapier job is queued in it: a submission that
 * rolls back leaves no job behind.
 */
function installZapierSubscribers(): void {
  onDomainEvent('person.created', async (event, db) => {
    const { pickPersonFields, queueZapierTrigger } = await import('./zapier/zapier.service');
    const conn = db ?? (await defaultDb());
    const person =
      event.person ??
      (await conn
        .selectFrom('persons')
        .selectAll()
        .where('tenant_id', '=', event.tenantId)
        .where('id', '=', event.personId)
        .executeTakeFirst());
    if (!person) return;
    await queueZapierTrigger(conn, event.tenantId, 'person_created', pickPersonFields(person));
  });
  onDomainEvent('person.updated', async (event, db) => {
    const { pickPersonFields, queueZapierTrigger } = await import('./zapier/zapier.service');
    await queueZapierTrigger(
      db ?? (await defaultDb()),
      event.tenantId,
      'person_updated',
      pickPersonFields(event.person),
    );
  });
  onDomainEvent('donation.received', async (event, db) => {
    const { queueZapierTrigger } = await import('./zapier/zapier.service');
    const conn = db ?? (await defaultDb());
    const gift = await conn
      .selectFrom('donations')
      .innerJoin('persons', (join) =>
        join.onRef('persons.id', '=', 'donations.person_id').onRef('persons.tenant_id', '=', 'donations.tenant_id'),
      )
      .select([
        'donations.amount',
        'donations.currency',
        'donations.pledge_id',
        'donations.created_at',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
      ])
      .where('donations.tenant_id', '=', event.tenantId)
      .where('donations.id', '=', event.donationId)
      .executeTakeFirst();
    if (!gift) return;
    await queueZapierTrigger(conn, event.tenantId, 'donation_received', {
      donation_id: event.donationId,
      person_id: event.personId,
      first_name: gift.first_name,
      last_name: gift.last_name,
      email: gift.email,
      amount: (Number(gift.amount) / 100).toFixed(2),
      currency: String(gift.currency).toUpperCase(),
      is_monthly: gift.pledge_id != null,
      donated_at: gift.created_at,
    });
  });
  onDomainEvent('web_form.submitted', async (event, db) => {
    const { queueZapierTrigger } = await import('./zapier/zapier.service');
    const conn = db ?? (await defaultDb());
    const [form, person] = [
      await conn
        .selectFrom('web_forms')
        .select('name')
        .where('tenant_id', '=', event.tenantId)
        .where('id', '=', event.formId)
        .executeTakeFirst(),
      await findNameAndEmail(conn, event.tenantId, event.personId),
    ];
    if (!form || !person) return;
    await queueZapierTrigger(conn, event.tenantId, 'form_submitted', {
      form_id: event.formId,
      form_name: form.name,
      person_id: event.personId,
      ...person,
    });
  });
  onDomainEvent('event.registered', async (event, db) => {
    const { queueZapierTrigger } = await import('./zapier/zapier.service');
    const conn = db ?? (await defaultDb());
    const [registeredFor, person] = [
      await conn
        .selectFrom('events')
        .select(['name', 'start_time'])
        .where('tenant_id', '=', event.tenantId)
        .where('id', '=', event.eventId)
        .executeTakeFirst(),
      await findNameAndEmail(conn, event.tenantId, event.personId),
    ];
    if (!registeredFor || !person) return;
    await queueZapierTrigger(conn, event.tenantId, 'event_registered', {
      event_id: event.eventId,
      event_name: registeredFor.name,
      event_start: registeredFor.start_time,
      person_id: event.personId,
      ...person,
    });
  });
  onDomainEvent('people.deleted', async (event, db) => {
    const { queueZapierTriggers } = await import('./zapier/zapier.service');
    await queueZapierTriggers(
      db ?? (await defaultDb()),
      event.tenantId,
      'person_deleted',
      event.people.map(({ id, email, first_name, last_name }) => ({ id, email, first_name, last_name })),
    );
  });
  onDomainEvent('people.tag_added', async (event, db) => {
    const { queueZapierTriggers } = await import('./zapier/zapier.service');
    await queueZapierTriggers(
      db ?? (await defaultDb()),
      event.tenantId,
      'person_tag_added',
      event.personIds.map((person_id) => ({ person_id, tag_name: event.tagName, tag_type: event.tagType })),
    );
  });
  onDomainEvent('person.tag_added', async (event, db) => {
    const { queueZapierTrigger } = await import('./zapier/zapier.service');
    const conn = db ?? (await defaultDb());
    // 'tag' or 'issue'. The public pages do not say which, so it is read from the tag.
    const tagType =
      event.tagType ??
      (
        await conn
          .selectFrom('tags')
          .select('type')
          .where('tenant_id', '=', event.tenantId)
          .where('id', '=', event.tagId)
          .executeTakeFirst()
      )?.type ??
      DEFAULT_TAG_TYPE;
    await queueZapierTrigger(conn, event.tenantId, 'person_tag_added', {
      person_id: event.personId,
      tag_name: event.tagName,
      tag_type: tagType,
    });
  });
  onDomainEvent('people.tag_removed', async (event, db) => {
    const { queueZapierTriggers } = await import('./zapier/zapier.service');
    await queueZapierTriggers(
      db ?? (await defaultDb()),
      event.tenantId,
      'person_tag_removed',
      event.personIds.map((person_id) => ({ person_id, tag_name: event.tagName, tag_type: event.tagType })),
    );
  });
  onDomainEvent('person.tag_removed', async (event, db) => {
    const { queueZapierTrigger } = await import('./zapier/zapier.service');
    await queueZapierTrigger(db ?? (await defaultDb()), event.tenantId, 'person_tag_removed', {
      person_id: event.personId,
      tag_name: event.tagName,
      tag_type: event.tagType,
    });
  });
}

/**
 * Register every reaction. Called once per process, before any request or job runs: `main.ts` for
 * the server and worker, `src/test-setup/domain-events.ts` for specs. Safe to call again.
 */
export function installDomainEventSubscribers(): void {
  if (installed) return;
  installed = true;
  installHouseholdSubscribers();
  installWorkflowSubscribers();
  installPersonRules();
  installBillingSubscribers();
  installZapierSubscribers();
}
