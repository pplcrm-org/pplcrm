import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { emitDomainEvent } from '../lib/domain-events';
import { WorkflowsController } from './workflows/controller';

/**
 * What automations and Zapier do when a module announces an event. The subscribers are installed
 * for every spec file by `src/test-setup/domain-events.ts`, exactly as `main.ts` installs them.
 */

const mocks = vi.hoisted(() => ({
  queueZapierTrigger: vi.fn(() => Promise.resolve()),
  queueZapierTriggers: vi.fn(() => Promise.resolve()),
  queueUsageLimitCheck: vi.fn(() => Promise.resolve()),
}));

vi.mock('./zapier/zapier.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./zapier/zapier.service')>()),
  queueZapierTrigger: mocks.queueZapierTrigger,
  queueZapierTriggers: mocks.queueZapierTriggers,
}));

vi.mock('./billing/usage-limits', () => ({ queueUsageLimitCheck: mocks.queueUsageLimitCheck }));

describe('domain event subscribers', () => {
  let triggerWorkflow: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mocks.queueZapierTrigger.mockClear();
    mocks.queueZapierTriggers.mockClear();
    mocks.queueUsageLimitCheck.mockClear();
    triggerWorkflow = vi.spyOn(WorkflowsController.prototype, 'triggerWorkflow').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts the contact_created automations and tells Zapier when a person is created in the CRM', async () => {
    await emitDomainEvent({
      type: 'person.created',
      tenantId: '10',
      personId: '20',
      person: { id: '20', first_name: 'Ada', email: 'ada@example.com' },
      origin: 'crm',
    });

    expect(triggerWorkflow).toHaveBeenCalledWith('10', '20', 'contact_created', null);
    expect(mocks.queueZapierTrigger).toHaveBeenCalledWith(
      expect.anything(),
      '10',
      'person_created',
      expect.objectContaining({ id: '20', first_name: 'Ada', email: 'ada@example.com' }),
    );
  });

  it('counts the subscribers of the plan again when there are more of them, not when there are fewer', async () => {
    const one = { type: 'person.subscription_changed', tenantId: '10', personId: '20' } as const;
    await emitDomainEvent({ ...one, status: 'unsubscribed' });
    expect(mocks.queueUsageLimitCheck).not.toHaveBeenCalled();
    await emitDomainEvent({ ...one, status: 'subscribed' });
    await emitDomainEvent({ type: 'people.subscribed', tenantId: '11' });
    expect(mocks.queueUsageLimitCheck).toHaveBeenNthCalledWith(1, '10', expect.anything());
    expect(mocks.queueUsageLimitCheck).toHaveBeenNthCalledWith(2, '11', expect.anything());
  });

  /** A stand-in transaction whose every query returns `row`, recording which tables were read. */
  const fakeTrx = (row: unknown): { tables: string[]; trx: Kysely<Models> } => {
    const tables: string[] = [];
    const query = {
      selectAll: () => query,
      select: () => query,
      where: () => query,
      executeTakeFirst: () => Promise.resolve(row),
    };
    const trx = {
      selectFrom: (table: string) => {
        tables.push(table);
        return query;
      },
    } as unknown as Kysely<Models>;
    return { tables, trx };
  };

  it('for a person created by a public form: starts the automations and tells Zapier, both inside the caller transaction', async () => {
    const { tables, trx } = fakeTrx({ id: '20', first_name: 'Ada', email: 'ada@example.com' });

    await emitDomainEvent({ type: 'person.created', tenantId: '10', personId: '20', origin: 'web_form' }, trx);

    expect(triggerWorkflow).toHaveBeenCalledWith('10', '20', 'contact_created', null, trx);
    expect(tables).toEqual(['persons']);
    expect(mocks.queueZapierTrigger).toHaveBeenCalledWith(
      trx,
      '10',
      'person_created',
      expect.objectContaining({ id: '20', first_name: 'Ada', email: 'ada@example.com' }),
    );
  });

  it('does not tell Zapier about a created person whose row cannot be read', async () => {
    const { trx } = fakeTrx(undefined);

    await emitDomainEvent(
      { type: 'person.created', tenantId: '10', personId: '20', origin: 'event_registration' },
      trx,
    );

    expect(mocks.queueZapierTrigger).not.toHaveBeenCalled();
  });

  it('starts tag_added automations and tells Zapier, reading the tag type when the announcer did not give it', async () => {
    const tag = { tenantId: '10', personId: '20', tagId: '30', tagName: 'donor' };
    const { tables, trx } = fakeTrx({ type: 'issue' });

    await emitDomainEvent({ ...tag, type: 'person.tag_added', origin: 'volunteer_signup' }, trx);
    expect(triggerWorkflow).toHaveBeenLastCalledWith('10', '20', 'tag_added', '30', trx);
    expect(tables).toEqual(['tags']);
    expect(mocks.queueZapierTrigger).toHaveBeenLastCalledWith(trx, '10', 'person_tag_added', {
      person_id: '20',
      tag_name: 'donor',
      tag_type: 'issue',
    });

    await emitDomainEvent({ ...tag, type: 'person.tag_added', tagType: 'tag', origin: 'crm' });
    expect(mocks.queueZapierTrigger).toHaveBeenLastCalledWith(expect.anything(), '10', 'person_tag_added', {
      person_id: '20',
      tag_name: 'donor',
      tag_type: 'tag',
    });
  });

  it.each([
    [{ type: 'person.subscription_changed', status: 'subscribed' }, 'new_subscriber', null],
    [{ type: 'person.subscription_changed', status: 'unsubscribed' }, 'new_unsubscriber', null],
    [{ type: 'person.joined_list', listId: '7' }, 'list_joined', '7'],
    [{ type: 'volunteer.signed_up', eventId: '8' }, 'volunteer_signup', '8'],
    [{ type: 'volunteer.shift_status_changed', status: 'attended' }, 'volunteer_shift_status', 'attended'],
    [{ type: 'event.attendance_changed', eventId: '9', status: 'no_show' }, 'event_attendance', 'no_show'],
    [{ type: 'door.result_recorded', result: 'supporter' }, 'door_result', 'supporter'],
    [{ type: 'donation.monthly_gift_failed' }, 'monthly_gift_failed', null],
    [{ type: 'donation.first_gift_recorded' }, 'donation_recorded', null],
    [{ type: 'payment.event', stripeEventType: 'invoice.paid' }, 'payment_event', 'invoice.paid'],
    [{ type: 'sign.delivered' }, 'sign_delivered', null],
  ] as const)('%o starts the %s automations', async (event, triggerType, triggerEventId) => {
    await emitDomainEvent({ tenantId: '10', personId: '20', ...event });

    const call = triggerWorkflow.mock.calls.at(-1) ?? [];
    expect(call.slice(0, 4)).toEqual(['10', '20', triggerType, triggerEventId]);
    expect(mocks.queueZapierTrigger).not.toHaveBeenCalled();
  });

  it('tells Zapier about an updated and an untagged person, and about several deleted people at once', async () => {
    const person = { id: '20', email: 'ada@example.com', first_name: 'Ada', last_name: 'L' };

    await emitDomainEvent({ type: 'person.updated', tenantId: '10', personId: '20', person });
    await emitDomainEvent({ type: 'people.deleted', tenantId: '10', people: [person, { ...person, id: '21' }] });
    await emitDomainEvent({
      type: 'person.tag_removed',
      tenantId: '10',
      personId: '20',
      tagName: 'donor',
      tagType: 'tag',
    });

    expect(mocks.queueZapierTrigger.mock.calls.map((call: unknown[]) => call[2])).toEqual([
      'person_updated',
      'person_tag_removed',
    ]);
    expect(mocks.queueZapierTriggers).toHaveBeenCalledExactlyOnceWith(expect.anything(), '10', 'person_deleted', [
      person,
      { ...person, id: '21' },
    ]);
    expect(triggerWorkflow).not.toHaveBeenCalled();
  });
});
