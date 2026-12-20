import type { Kysely } from 'kysely';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import type { DomainEvent } from './domain-events';
import { clearDomainEventSubscribers, emitDomainEvent, onDomainEvent } from './domain-events';

/**
 * The dispatcher that lets a module announce "a person was created" without importing the modules
 * that react to it. These specs pin the three rules callers rely on: every reaction is attempted,
 * the caller's transaction reaches each one, and announcing to nobody is an error.
 */

const created: DomainEvent = { type: 'person.created', tenantId: '1', personId: '2', origin: 'crm' };

describe('emitDomainEvent', () => {
  beforeEach(() => {
    clearDomainEventSubscribers();
  });

  it('throws when no subscriber is installed, instead of silently doing nothing', async () => {
    await expect(emitDomainEvent(created)).rejects.toThrow('no subscribers are installed');
  });

  it('runs the subscribers of that event type only, in the order they were registered', async () => {
    const calls: string[] = [];
    onDomainEvent('person.created', () => Promise.resolve(void calls.push('first')));
    onDomainEvent('person.created', () => Promise.resolve(void calls.push('second')));
    onDomainEvent('person.updated', () => Promise.resolve(void calls.push('other type')));

    await emitDomainEvent(created);

    expect(calls).toEqual(['first', 'second']);
  });

  it('hands the event and the caller transaction to the subscriber', async () => {
    const handler = vi.fn(() => Promise.resolve());
    onDomainEvent('person.created', handler);
    const trx = {} as Kysely<Models>;

    await emitDomainEvent(created, trx);

    expect(handler).toHaveBeenCalledWith(created, trx);
  });

  it('still runs the later subscribers when an earlier one throws, then throws the first error', async () => {
    const later = vi.fn(() => Promise.resolve());
    onDomainEvent('person.created', () => Promise.reject(new Error('first failed')));
    onDomainEvent('person.created', () => Promise.reject(new Error('second failed')));
    onDomainEvent('person.created', later);

    await expect(emitDomainEvent(created)).rejects.toThrow('first failed');

    expect(later).toHaveBeenCalledTimes(1);
  });

  it('does nothing for an event type nobody subscribed to, once any subscriber is installed', async () => {
    onDomainEvent('person.updated', () => Promise.resolve());

    await expect(emitDomainEvent(created)).resolves.toBeUndefined();
  });
});
