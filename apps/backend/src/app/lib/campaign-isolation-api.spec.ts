import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CanvassingRouter } from '../modules/canvassing/trpc.router';
import { DonationsRouter } from '../modules/donations/trpc.router';
import { ListsRouter } from '../modules/lists/trpc.router';
import { NewslettersRouter } from '../modules/newsletters/trpc.router';
import { WebFormsRouter } from '../modules/web-forms/trpc.router';
import { BaseRepository } from './base.repo';
import { hashToken } from './token-hash';

/**
 * In-tenant campaign isolation probe — the counterpart of tenant-isolation-api.spec.ts.
 *
 * One tenant, two campaigns (A = the office, B = an election). The caller is a role-`user` account
 * pinned to campaign B (`authusers.campaign_id`) with a real session, driven through the module
 * routers' `createCaller` so the real `isAuthed` runs and binds the campaign pin to the async
 * context. The question: can that user see or change campaign A's rows?
 *
 * Two kinds of test live here:
 *  - guards expected to hold today, for entities read through the generic repository
 *    (lib/base.repo.ts applies the pin in getAll / getOneById / update / deleteMany): newsletters,
 *    lists, web forms and donations. As in the tenant spec, these assert that A's DATA NEVER COMES
 *    BACK and that A's row is unchanged afterwards — not a specific error code. Each entity also
 *    has a control: the same user CAN read a row of campaign B, so a broken fixture or caller
 *    cannot make the denials pass vacuously.
 *  - known-defect tests (GEO-3): canvassing turfs are filtered by tenant only.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = BaseRepository.dbInstance;

interface Fixture {
  tenantId: string;
  ownerId: string;
  userId: string;
  sessionToken: string;
  campaignA: string;
  campaignB: string;
}

interface EntityIds {
  a: string;
  b: string;
  nameA: string;
  nameB: string;
}

let fx: Fixture;
let newsletters: EntityIds;
let lists: EntityIds;
let webForms: EntityIds;
let donations: EntityIds;
let turfA: { id: string; name: string; assignmentId: string };
let turfB: { id: string; name: string };

const ctx = () => ({ auth: { tenant_id: fx.tenantId, user_id: fx.userId, session_id: fx.sessionToken } });

async function settle<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await p };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Whole-payload scan: catches a leaked marker however deeply it is nested. */
function payloadContains(value: unknown, needle: string): boolean {
  return JSON.stringify(value ?? null).includes(needle);
}

function errorCode(result: { ok: boolean; error?: unknown }): unknown {
  return result.ok ? undefined : (result.error as { code?: unknown }).code;
}

async function seed(): Promise<void> {
  const tenantId = rand();
  const ownerId = rand();
  const userId = rand();
  const campaignA = rand();
  const campaignB = rand();
  const sessionToken = `campaign-probe-${rand()}`;

  // 'movement': canvassing is the highest-gated feature used below, and the lists / forms / donations
  // gates all sit at or under it, so no plan gate can deny a call this spec means to be allowed.
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Campaign isolation probe', subscription_plan: 'movement' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: ownerId,
      tenant_id: tenantId,
      email: `campaign-owner-${ownerId}@example.com`,
      password: 'password',
      first_name: 'Campaign',
      last_name: 'Owner',
      verified: true,
      role: 'owner',
      createdby_id: ownerId,
      updatedby_id: ownerId,
    })
    .execute();
  await db
    .updateTable('tenants')
    .set({ admin_id: ownerId, createdby_id: ownerId })
    .where('id', '=', tenantId)
    .execute();

  for (const [id, name, kind] of [
    [campaignA, 'Campaign A (office)', 'office'],
    [campaignB, 'Campaign B (election)', 'election'],
  ] as const) {
    await db
      .insertInto('campaigns')
      .values({ id, tenant_id: tenantId, admin_id: ownerId, name, kind, createdby_id: ownerId, updatedby_id: ownerId })
      .execute();
  }

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `campaign-user-${userId}@example.com`,
      password: 'password',
      first_name: 'Pinned',
      last_name: 'User',
      verified: true,
      role: 'user',
      // The pin under test: this account works in campaign B only.
      campaign_id: campaignB,
      createdby_id: ownerId,
      updatedby_id: ownerId,
    })
    .execute();
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(sessionToken),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    })
    .execute();

  fx = { tenantId, ownerId, userId, sessionToken, campaignA, campaignB };

  const campaignRow = { tenant_id: tenantId, createdby_id: ownerId, updatedby_id: ownerId };
  const mark = (kind: string, side: 'A' | 'B'): string => `${kind}-${side}-${rand()}`;

  const nlNames = { a: mark('Newsletter', 'A'), b: mark('Newsletter', 'B') };
  const nl = async (name: string, campaign: string): Promise<string> =>
    String(
      (
        await db
          .insertInto('newsletters')
          .values({ ...campaignRow, campaign_id: campaign, name })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
  newsletters = {
    a: await nl(nlNames.a, campaignA),
    b: await nl(nlNames.b, campaignB),
    nameA: nlNames.a,
    nameB: nlNames.b,
  };

  const listNames = { a: mark('List', 'A'), b: mark('List', 'B') };
  const list = async (name: string, campaign: string): Promise<string> =>
    String(
      (
        await db
          .insertInto('lists')
          .values({ ...campaignRow, campaign_id: campaign, name, object: 'people' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
  lists = {
    a: await list(listNames.a, campaignA),
    b: await list(listNames.b, campaignB),
    nameA: listNames.a,
    nameB: listNames.b,
  };

  const formNames = { a: mark('Form', 'A'), b: mark('Form', 'B') };
  const form = async (name: string, campaign: string): Promise<string> =>
    String(
      (
        await db
          .insertInto('web_forms')
          .values({ ...campaignRow, campaign_id: campaign, name, slug: `probe-${rand()}` })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
  webForms = {
    a: await form(formNames.a, campaignA),
    b: await form(formNames.b, campaignB),
    nameA: formNames.a,
    nameB: formNames.b,
  };

  const donorNames = { a: mark('Donor', 'A'), b: mark('Donor', 'B') };
  const donation = async (name: string, campaign: string): Promise<string> =>
    String(
      (
        await db
          .insertInto('donations')
          .values({
            tenant_id: tenantId,
            campaign_id: campaign,
            amount: 5000,
            // `succeeded` so it appears in the ledger list (the ledger shows received money only).
            status: 'succeeded',
            method: 'cash',
            first_name: name,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
  donations = {
    a: await donation(donorNames.a, campaignA),
    b: await donation(donorNames.b, campaignB),
    nameA: donorNames.a,
    nameB: donorNames.b,
  };

  const turf = async (name: string, campaign: string): Promise<string> =>
    String(
      (
        await db
          .insertInto('turfs')
          .values({ ...campaignRow, campaign_id: campaign, name, status: 'active' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
  const turfNameA = mark('Turf', 'A');
  const turfAId = await turf(turfNameA, campaignA);
  const turfNameB = mark('Turf', 'B');
  const turfBId = await turf(turfNameB, campaignB);
  // A live volunteer link on turf A: retiring a turf revokes these, which is the side effect GEO-3 shows.
  const assignment = await db
    .insertInto('turf_assignments')
    .values({ ...campaignRow, turf_id: turfAId, status: 'active', token_hash: `probe-${rand()}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  turfA = { id: turfAId, name: turfNameA, assignmentId: String(assignment.id) };
  turfB = { id: turfBId, name: turfNameB };
}

async function purge(): Promise<void> {
  if (!fx) return;
  const t = fx.tenantId;
  await db.deleteFrom('user_activity').where('tenant_id', '=', t).execute();
  await db.deleteFrom('turf_assignments').where('tenant_id', '=', t).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', t).execute();
  await db.deleteFrom('donations').where('tenant_id', '=', t).execute();
  await db.deleteFrom('web_forms').where('tenant_id', '=', t).execute();
  await db.deleteFrom('lists').where('tenant_id', '=', t).execute();
  await db.deleteFrom('newsletters').where('tenant_id', '=', t).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', t).execute();
  // authusers.campaign_id points at campaigns and campaigns.admin_id points at authusers.
  await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', t).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', t).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', t).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', t).execute();
  await db.deleteFrom('tenants').where('id', '=', t).execute();
}

describe('In-tenant campaign isolation (user pinned to campaign B)', () => {
  beforeAll(seed, 60_000);
  afterAll(purge, 60_000);

  it('control: the pinned user really is pinned to campaign B', async () => {
    const row = await db
      .selectFrom('authusers')
      .select(['role', 'campaign_id'])
      .where('id', '=', fx.userId)
      .executeTakeFirstOrThrow();
    expect(row.role).toBe('user');
    expect(String(row.campaign_id)).toBe(fx.campaignB);
  });

  // ── Generic-repository entities ──────────────────────────────────────────────────────────────
  interface Probe {
    label: string;
    ids: () => EntityIds;
    list: () => Promise<unknown>;
    byId: (id: string) => Promise<unknown>;
    update: ((id: string) => Promise<unknown>) | null;
    remove: ((id: string) => Promise<unknown>) | null;
    /** Raw read of the row, bypassing every app and campaign scope. */
    raw: (id: string) => Promise<Record<string, unknown> | undefined>;
    /** The column holding the marker string. */
    nameColumn: string;
    /** Probes that currently fail because of a real defect; see the comment block at each entry. */
    defects?: { list?: true; remove?: true };
  }

  /** `it.fails` for a probe flagged as a known defect, a normal `it` otherwise. */
  const caseFor = (flagged: true | undefined): typeof it => (flagged ? it.fails : it);

  const PWNED = 'PWNED-BY-CAMPAIGN-B';

  const probes: Probe[] = [
    {
      label: 'newsletters',
      ids: () => newsletters,
      list: () => NewslettersRouter.createCaller(ctx()).getAll({}),
      byId: (id) => NewslettersRouter.createCaller(ctx()).getById(id),
      update: (id) => NewslettersRouter.createCaller(ctx()).update({ id, data: { name: PWNED } }),
      remove: (id) => NewslettersRouter.createCaller(ctx()).delete(id),
      raw: (id) => db.selectFrom('newsletters').selectAll().where('id', '=', id).executeTakeFirst(),
      nameColumn: 'name',
    },
    {
      label: 'lists',
      ids: () => lists,
      list: () => ListsRouter.createCaller(ctx()).getAll({}),
      byId: (id) => ListsRouter.createCaller(ctx()).getById(id),
      update: (id) => ListsRouter.createCaller(ctx()).update({ id, data: { name: PWNED } }),
      remove: (id) => ListsRouter.createCaller(ctx()).delete(id),
      raw: (id) => db.selectFrom('lists').selectAll().where('id', '=', id).executeTakeFirst(),
      nameColumn: 'name',
      // NEW FINDING NEW-LISTS-1 (not in REVIEW8/9/10.md) - ListsRepo.getAllWithCounts filters by campaign
      // only when the request names `campaignId`, ignoring the caller's pin, so a pinned user who omits
      // the key lists every campaign's lists. Asserts the correct behaviour; expected to fail until
      // fixed. When this starts failing because the code now passes, change it.fails to it.
      // NEW FINDING NEW-LISTS-2 (not in REVIEW8/9/10.md) - ListsController.delete / deleteMany delete by
      // tenant and id only (deleteListsWithMemberships), so a pinned user deletes another campaign's
      // list and its memberships. Same instruction as above. Observed as a normal `it`: the list read
      // failed with "expected true to be false" and the delete with "expected undefined to be truthy".
      defects: { list: true, remove: true },
    },
    {
      label: 'web forms',
      ids: () => webForms,
      list: () => WebFormsRouter.createCaller(ctx()).getAllWithCounts({}),
      byId: (id) => WebFormsRouter.createCaller(ctx()).getById(id),
      update: (id) => WebFormsRouter.createCaller(ctx()).update({ id, data: { name: PWNED } }),
      remove: (id) => WebFormsRouter.createCaller(ctx()).delete(id),
      raw: (id) => db.selectFrom('web_forms').selectAll().where('id', '=', id).executeTakeFirst(),
      nameColumn: 'name',
      // NEW FINDING NEW-FORMS-1 (not in REVIEW8/9/10.md) - WebFormsRepo.getAllWithCounts filters by
      // campaign only when the request names `campaignId`, ignoring the caller's pin, so a pinned user
      // who omits the key lists every campaign's forms. Asserts the correct behaviour; expected to fail
      // until fixed. When this starts failing because the code now passes, change it.fails to it.
      // Observed as a normal `it`: "expected true to be false".
      defects: { list: true },
    },
    {
      // The donations router exposes no generic update/delete of a gift (receipts and pledges have
      // their own procedures), so only the two read paths are probed.
      label: 'donations',
      ids: () => donations,
      list: () => DonationsRouter.createCaller(ctx()).getAll({}),
      byId: (id) => DonationsRouter.createCaller(ctx()).getDonation(id),
      update: null,
      remove: null,
      raw: (id) => db.selectFrom('donations').selectAll().where('id', '=', id).executeTakeFirst(),
      nameColumn: 'first_name',
    },
  ];

  for (const probe of probes) {
    describe(probe.label, () => {
      it("control: the pinned user CAN list and open campaign B's row", async () => {
        const listed = await settle(probe.list());
        expect(listed.ok).toBe(true);
        if (listed.ok) expect(payloadContains(listed.value, probe.ids().nameB)).toBe(true);

        const opened = await settle(probe.byId(probe.ids().b));
        expect(opened.ok).toBe(true);
        if (opened.ok) expect(payloadContains(opened.value, probe.ids().nameB)).toBe(true);
      });

      caseFor(probe.defects?.list)("never returns campaign A's row in a list read", async () => {
        const listed = await settle(probe.list());
        expect(listed.ok).toBe(true);
        if (listed.ok) expect(payloadContains(listed.value, probe.ids().nameA)).toBe(false);
      });

      it("never returns campaign A's row by id", async () => {
        const opened = await settle(probe.byId(probe.ids().a));
        // Throwing NOT_FOUND is fine; returning A's data is the breach.
        if (opened.ok) expect(payloadContains(opened.value, probe.ids().nameA)).toBe(false);
      });

      if (probe.update) {
        const update = probe.update;
        it("never updates campaign A's row", async () => {
          await settle(update(probe.ids().a));
          const after = await probe.raw(probe.ids().a);
          expect(after).toBeTruthy();
          expect(after?.[probe.nameColumn]).toBe(probe.ids().nameA);
        });
      }

      if (probe.remove) {
        const remove = probe.remove;
        caseFor(probe.defects?.remove)("never deletes campaign A's row", async () => {
          await settle(remove(probe.ids().a));
          const after = await probe.raw(probe.ids().a);
          expect(after).toBeTruthy();
          expect(after?.[probe.nameColumn]).toBe(probe.ids().nameA);
        });
      }
    });
  }

  // ── Explicit campaign key ────────────────────────────────────────────────────────────────────
  describe('explicit campaign key', () => {
    it("refuses an input that names campaign A with FORBIDDEN, and still allows campaign B's own key", async () => {
      const caller = ListsRouter.createCaller(ctx());
      const denied = await settle(caller.getAll({ campaignId: fx.campaignA }));
      expect(denied.ok).toBe(false);
      expect(errorCode(denied)).toBe('FORBIDDEN');

      // Control: naming the pinned campaign itself is accepted.
      const allowed = await settle(caller.getAll({ campaignId: fx.campaignB }));
      expect(allowed.ok).toBe(true);
    });
  });

  // ── Canvassing turfs (GEO-3) ─────────────────────────────────────────────────────────────────
  describe('canvassing turfs', () => {
    it("control: the pinned user can list and open campaign B's turf", async () => {
      const caller = CanvassingRouter.createCaller(ctx());
      const listed = await settle(caller.getTurfs());
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(payloadContains(listed.value, turfB.name)).toBe(true);

      const opened = await settle(caller.getTurfDetail(turfB.id));
      expect(opened.ok).toBe(true);
      if (opened.ok) expect(payloadContains(opened.value, turfB.name)).toBe(true);
    });

    // KNOWN DEFECT GEO-3 (REVIEW9.md / REVIEW10.md) - TurfsRepo.getTurfs filters by tenant only, so a
    // user pinned to campaign B lists campaign A's turfs. Asserts the correct behaviour; expected to
    // fail until fixed. When this starts failing because the code now passes, change it.fails to it.
    // Observed as a normal `it`: "expected true to be false" on the turf-name check.
    it.fails("lists only the pinned campaign's turfs (getTurfs)", async () => {
      const listed = await settle(CanvassingRouter.createCaller(ctx()).getTurfs());
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(payloadContains(listed.value, turfA.name)).toBe(false);
    });

    // KNOWN DEFECT GEO-3 (REVIEW9.md / REVIEW10.md) - getTurfDetail reads through getTurfRow, which
    // filters by tenant only, so the pinned user opens campaign A's turf (doors and residents).
    // Asserts the correct behaviour; expected to fail until fixed. When this starts failing because
    // the code now passes, change it.fails to it.
    // Observed as a normal `it`: "expected true to be false" on the turf-name check.
    it.fails("refuses to open another campaign's turf (getTurfDetail)", async () => {
      const opened = await settle(CanvassingRouter.createCaller(ctx()).getTurfDetail(turfA.id));
      if (opened.ok) expect(payloadContains(opened.value, turfA.name)).toBe(false);
    });

    // KNOWN DEFECT GEO-3 (REVIEW9.md / REVIEW10.md) - retireTurf revokes the turf's volunteer links
    // before the generic update (which the campaign pin makes match no row), and the transaction
    // commits, so the pinned user kills campaign A's links. Asserts the correct behaviour; expected
    // to fail until fixed. When this starts failing because the code now passes, change it.fails to it.
    // Observed as a normal `it`: "expected 'revoked' to be 'active'". The control above and the
    // precondition inside this test (the link starts 'active') guard against a broken fixture.
    it.fails("leaves another campaign's volunteer links alone when retiring its turf (retire)", async () => {
      const before = await db
        .selectFrom('turf_assignments')
        .select('status')
        .where('id', '=', turfA.assignmentId)
        .executeTakeFirstOrThrow();
      expect(before.status).toBe('active');

      await settle(CanvassingRouter.createCaller(ctx()).retire(turfA.id));

      const after = await db
        .selectFrom('turf_assignments')
        .select('status')
        .where('id', '=', turfA.assignmentId)
        .executeTakeFirstOrThrow();
      expect(after.status).toBe('active');
    });
  });
});
