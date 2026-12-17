import type { KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_BULK_IDS, MAX_SELECT_ALL_IDS } from '../../../../../libs/common/src';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { PersonsController } from '../modules/persons/controller';
import { PersonsRepo } from '../modules/persons/repositories/persons.repo';
import { PersonsService } from '../modules/persons/services/persons.service';
import { PersonsRouter } from '../modules/persons/trpc.router';
import { BaseRepository } from './base.repo';
import { useTestTransaction } from './test-utils/db-test-isolation';

/**
 * Untrusted clients must not be able to send unbounded id lists. The Zod schemas are private to
 * each router, so they are exercised through `PersonsRouter.createCaller`: input validation runs
 * before any handler, so an over-cap list is rejected without touching the database, and an
 * at-cap list reaches the (stubbed) controller.
 */

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => String(i + 1));

function authContext() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- partial context is enough for authProcedure here
  return { auth: { tenant_id: '1', user_id: '1', session_id: 's1' } } as any;
}

/** authProcedure looks the caller up in the database; answer that lookup without one. */
function stubAuthLookup(): void {
  const query = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ role: 'owner', verified: true }),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal query-builder stand-in
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({ selectFrom: vi.fn().mockReturnValue(query) } as any);
}

describe('bulk id lists are capped', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    stubAuthLookup();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes the documented caps', () => {
    expect(MAX_BULK_IDS).toBe(2000);
    expect(MAX_SELECT_ALL_IDS).toBe(50_000);
  });

  it('persons.deleteMany accepts exactly MAX_BULK_IDS ids and rejects one more', async () => {
    const spy = vi.spyOn(PersonsController.prototype, 'deleteMany').mockResolvedValue(true as never);
    const caller = PersonsRouter.createCaller(authContext());

    await caller.deleteMany(ids(MAX_BULK_IDS));
    expect(spy).toHaveBeenCalledTimes(1);

    await expect(caller.deleteMany(ids(MAX_BULK_IDS + 1))).rejects.toThrow(/Too many items selected/);
    await expect(caller.deleteMany({ ids: ids(MAX_BULK_IDS + 1) })).rejects.toThrow(/Too many items selected/);
    await expect(caller.deleteMany([])).rejects.toThrow(/At least one ID/);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('persons.attachTagToMany accepts exactly MAX_BULK_IDS ids and rejects one more', async () => {
    const spy = vi.spyOn(PersonsService.prototype, 'attachTagToMany').mockResolvedValue({ tagged: 0 });
    const caller = PersonsRouter.createCaller(authContext());

    await caller.attachTagToMany({ ids: ids(MAX_BULK_IDS), tag_name: 'vip' });
    expect(spy).toHaveBeenCalledTimes(1);

    await expect(caller.attachTagToMany({ ids: ids(MAX_BULK_IDS + 1), tag_name: 'vip' })).rejects.toThrow(
      /Too many items selected/,
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

/** Records the LIMIT of every SELECT sent through the wrapped transaction. */
class LimitSpy implements KyselyPlugin {
  public readonly limits: number[] = [];

  public transformQuery(args: PluginTransformQueryArgs): PluginTransformQueryArgs['node'] {
    const node = args.node as { kind?: string; limit?: { limit?: { kind?: string; value?: unknown } } };
    const value = node.limit?.limit?.value;
    if (node.kind === 'SelectQueryNode' && typeof value === 'number') this.limits.push(value);
    return args.node;
  }

  public transformResult(args: PluginTransformResultArgs): Promise<PluginTransformResultArgs['result']> {
    return Promise.resolve(args.result);
  }
}

describe('select-all-matching ids are capped by a SQL LIMIT', () => {
  const ctx = useTestTransaction();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persons.getMatchingIds emits LIMIT MAX_SELECT_ALL_IDS (no rows are inserted: the LIMIT is read from the SQL)', async () => {
    const spy = new LimitSpy();
    const trx: Transaction<Models> = ctx.trx.withPlugin(spy);
    // The controller calls the repo without a transaction; route that one call through the spied one.
    const original = PersonsRepo.prototype.getAllWithAddress;
    vi.spyOn(PersonsRepo.prototype, 'getAllWithAddress').mockImplementation(function (
      this: PersonsRepo,
      input: Parameters<PersonsRepo['getAllWithAddress']>[0],
    ) {
      return original.call(this, input, trx);
    });

    const auth = { tenant_id: '999000111222', user_id: '1', session_id: 's' };
    const result = await new PersonsController().getMatchingIds(auth);

    expect(result).toEqual({ ids: [], count: 0, capped: false });
    expect(spy.limits.at(-1)).toBe(MAX_SELECT_ALL_IDS);
  });
});
