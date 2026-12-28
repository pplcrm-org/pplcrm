import type { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { DonationsService } from '../../modules/donations/services/donations.service';
import { DonationsRouter } from '../../modules/donations/trpc.router';
import { ExportsRouter } from '../../modules/exports/trpc.router';
import { handleExportCsv } from './export.handlers';

/**
 * UX-25: treasurers export the gift list. Each test asks for the export through the API as one member,
 * runs the job that was queued, and reads the file. The list the member sees comes from the same API.
 */
const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type Row = Record<string, string>;
type Role = 'owner' | 'admin' | 'user' | 'viewer';

describe('an export of donations', () => {
  let tenantId: string;
  let otherTenantId: string;
  let officeId: string;
  let electionId: string;
  let otherCampaignId: string;
  let users: Record<Role, string>;
  let gifts: Record<string, string>;
  let uploaded: string;

  const caller = (role: Role): any => {
    const auth = { tenant_id: tenantId, user_id: users[role], session_id: `s-${users[role]}` };
    return {
      exports: ExportsRouter.createCaller({ auth } as any),
      donations: DonationsRouter.createCaller({ auth } as any),
    };
  };

  async function exportAs(
    role: Role,
    options: Record<string, unknown> = {},
    selectedIds?: string[],
    quickbooks?: Record<string, string>,
  ): Promise<Row[]> {
    const { id } = await caller(role).exports.queue({
      entity: quickbooks ? 'donations_quickbooks' : 'donations',
      ...(quickbooks ? { quickbooks } : {}),
      options,
      ...(selectedIds ? { selectedIds } : {}),
    });
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    const payload = jobs.map((job: any) => job.payload).find((p: any) => p.export_id === id);
    uploaded = '';
    await handleExportCsv(payload, db);
    const [header = '', ...lines] = uploaded
      .replace(/^\uFEFF/, '')
      .split('\n')
      .filter(Boolean);
    const names = header.split(',');
    return lines.map((line) => Object.fromEntries(line.split(',').map((cell, i) => [names[i] ?? '', cell])));
  }

  async function listedIds(role: Role, options: Record<string, unknown> = {}): Promise<string[]> {
    const { rows } = await caller(role).donations.getAll({ ...options, startRow: 0, endRow: 100 });
    return rows.map((row: { id: unknown }) => String(row.id));
  }

  async function addGift(name: string, values: Record<string, unknown>): Promise<void> {
    const row = await db
      .insertInto('donations')
      .values({
        tenant_id: tenantId,
        campaign_id: officeId,
        first_name: name,
        last_name: 'Donor',
        email: `${name.toLowerCase()}@example.com`,
        amount: 5000,
        currency: 'CAD',
        status: 'succeeded',
        method: 'card',
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    gifts[name] = String(row.id);
  }

  beforeEach(async () => {
    [tenantId, otherTenantId, officeId, electionId, otherCampaignId] = [rand(), rand(), rand(), rand(), rand()];
    users = { owner: rand(), admin: rand(), user: rand(), viewer: rand() };
    gifts = {};
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        for await (const chunk of stream) uploaded += String(chunk);
      },
    );
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    const audit = { createdby_id: users.owner, updatedby_id: users.owner };
    for (const id of [tenantId, otherTenantId]) {
      await db.insertInto('tenants').values({ id, name: 'Donation exports' }).execute();
    }
    for (const [role, id] of Object.entries(users)) {
      await db
        .insertInto('authusers')
        .values({
          id,
          tenant_id: tenantId,
          email: `${role}-${id}@example.com`,
          password: 'x',
          first_name: role,
          last_name: 'Member',
          verified: true,
          role,
          ...audit,
        })
        .execute();
      await db
        .insertInto('sessions')
        .values({
          id: rand(),
          session_id: hashToken(`s-${id}`),
          user_id: id,
          tenant_id: tenantId,
          ip_address: '127.0.0.1',
          status: 'active',
          expires_at: new Date(Date.now() + 60 * 60 * 1000),
        })
        .execute();
    }
    for (const [id, tenant_id, name] of [
      [officeId, tenantId, 'Office'],
      [electionId, tenantId, 'Election'],
      [otherCampaignId, otherTenantId, 'Other'],
    ]) {
      await db
        .insertInto('campaigns')
        .values({
          id,
          tenant_id,
          name,
          kind: name === 'Election' ? 'election' : 'office',
          admin_id: users.owner,
          ...audit,
        })
        .execute();
    }
    const pledge = await db
      .insertInto('donation_pledges')
      .values({ tenant_id: tenantId, campaign_id: officeId, monthly_amount: 1000, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();

    await addGift('Ada', {
      // 31 December in Toronto, 1 January in UTC.
      created_at: new Date('2026-01-01T03:00:00Z'),
      amount: 12345,
      refunded_amount: 2345,
      method: 'check',
      street: '1 Main St',
      apt: '2',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'CA',
    });
    await addGift('Bea', { created_at: new Date('2026-02-01T15:00:00Z'), amount: 700, pledge_id: pledge.id });
    await addGift('Cal', { created_at: new Date('2026-03-01T15:00:00Z'), amount: 90000, campaign_id: electionId });
    await addGift('Refunded', { status: 'refunded' });
    await addGift('Foreign', { tenant_id: otherTenantId, campaign_id: otherCampaignId });

    const receipt = await db
      .insertInto('donation_receipts')
      .values({
        tenant_id: tenantId,
        kind: 'acknowledgement',
        year: 2025,
        serial: 7,
        receipt_number: 'A-2025-00007',
        donor_name: 'Ada Donor',
        amount_cents: 10000,
        eligible_cents: 10000,
        issuer_snapshot: '{}',
        ...audit,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('donation_receipt_items')
      .values({
        tenant_id: tenantId,
        receipt_id: receipt.id,
        donation_id: gifts['Ada'],
        amount_cents: 10000,
        gift_date: '2025-12-31',
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('rate_limits').where('key', '=', `queueExport:${tenantId}`).execute();
    // The other workspace first: its campaign names a user of this one.
    for (const id of [otherTenantId, tenantId]) {
      for (const table of [
        'sessions',
        'donation_receipt_items',
        'donation_receipts',
        'donations',
        'donation_pledges',
        'background_jobs',
        'data_exports',
        'notifications',
        'user_activity',
        'campaigns',
        'authusers',
      ]) {
        await db.deleteFrom(table).where('tenant_id', '=', id).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', id).execute();
    }
  });

  it('writes the stored details of a gift, with plain amounts and the day in Toronto', async () => {
    const [row] = await exportAs('user', { searchStr: 'ada' });
    expect(row).toEqual({
      id: gifts['Ada'],
      date_received: '2025-12-31',
      donor_name: 'Ada Donor',
      email: 'ada@example.com',
      amount_given: '123.45',
      amount_refunded: '23.45',
      amount_kept: '100.00',
      currency: 'CAD',
      method: 'check',
      status: 'succeeded',
      frequency: 'one-time',
      campaign: 'Office',
      receipt_status: 'acknowledged',
      receipt_number: 'A-2025-00007',
      street: '1 Main St',
      apt: '2',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'CA',
    });
  });

  it.each([
    ['nothing filtered', {}, ['Cal', 'Bea', 'Ada']],
    ['the One-time tab', { filterModel: { donation_scope: { value: 'one-time' } } }, ['Cal', 'Ada']],
    ['a search', { searchStr: 'bea@' }, ['Bea']],
    ['a method', { filterModel: { method: { op: 'equals', value: 'check' } } }, ['Ada']],
    ['an amount', { filterModel: { amount: { op: 'equals', value: '$900' } } }, ['Cal']],
    ['a receipt status', { filterModel: { receipt_status: { op: 'equals', value: 'none' } } }, ['Cal', 'Bea']],
    ['a sort', { sortModel: [{ colId: 'amount', sort: 'asc' }] }, ['Bea', 'Ada', 'Cal']],
  ])('holds the rows of the list, in its order, with %s', async (_what, options, names) => {
    const ids = (await exportAs('admin', options)).map((row) => row['id']);
    expect(ids).toEqual(names.map((name) => gifts[name]));
    expect(ids).toEqual(await listedIds('admin', options));
  });

  it('holds only the ticked gifts, and none that the list does not show', async () => {
    const ticked = ['Bea', 'Refunded', 'Foreign'].map((name) => String(gifts[name]));
    expect((await exportAs('admin', {}, ticked)).map((row) => row['id'])).toEqual([gifts['Bea']]);
  });

  it('holds only the gifts of the campaign a member is limited to', async () => {
    await db.updateTable('authusers').set({ campaign_id: electionId }).where('id', '=', users.user).execute();
    expect((await exportAs('user')).map((row) => row['id'])).toEqual([gifts['Cal']]);
    expect(await listedIds('user')).toEqual([gifts['Cal']]);
    const ticked = [String(gifts['Ada']), String(gifts['Cal'])];
    expect((await exportAs('user', {}, ticked)).map((row) => row['id'])).toEqual([gifts['Cal']]);
  });

  it.each(['owner', 'admin', 'user'] as const)('is allowed for the role %s', async (role) => {
    expect((await exportAs(role)).map((row) => row['id'])).toContain(gifts['Ada']);
  });

  it('is refused for a viewer, and queues nothing', async () => {
    await expect(caller('viewer').exports.queue({ entity: 'donations', options: {} })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await db.selectFrom('data_exports').select('id').where('tenant_id', '=', tenantId).execute()).toEqual([]);
  });

  it('writes a donor name that starts like a formula as text', async () => {
    await addGift('=1+1', {});
    const [row] = await exportAs('admin', { searchStr: '=1+1' });
    expect(row?.['donor_name']).toBe("'=1+1 Donor");
  });

  describe('for QuickBooks', () => {
    const settings = {
      from: '2026-02-01',
      to: '2026-02-28',
      dateFormat: 'DD/MM/YYYY',
      cardAccount: 'Stripe Clearing',
      otherAccount: 'Undeposited Funds',
      incomeAccount: 'Income:Donations',
    };

    async function journal(role: Role = 'admin', changes: Partial<typeof settings> = {}): Promise<Row[]> {
      return exportAs(role, {}, undefined, { ...settings, ...changes });
    }
    /** Lines as "number account debit credit". */
    const brief = (rows: Row[]): string[] =>
      rows.map((r) => [r['Journal No'], r['Account Name'], r['Debits'] || '-', r['Credits'] || '-'].join(' '));

    const addReturn = async (name: string, amount: number, day: string, kind = 'refund'): Promise<string> => {
      const row = await db
        .insertInto('donation_returns')
        .values({ tenant_id: tenantId, donation_id: gifts[name], amount, kind, created_at: new Date(day) })
        .returning('id')
        .executeTakeFirstOrThrow();
      return `R-${row.id}`;
    };

    it('debits the account the money arrived in and credits income, by the day in Toronto', async () => {
      expect(await journal('admin', { from: '2025-12-31', to: '2025-12-31' })).toEqual([
        {
          'Journal No': `G-${gifts['Ada']}`,
          'Journal Date': '31/12/2025',
          'Account Name': 'Undeposited Funds',
          Debits: '123.45',
          Credits: '',
          Description: `Donation ${gifts['Ada']} - Ada Donor`,
          Currency: 'CAD',
        },
        {
          'Journal No': `G-${gifts['Ada']}`,
          'Journal Date': '31/12/2025',
          'Account Name': 'Income:Donations',
          Debits: '',
          Credits: '123.45',
          Description: `Donation ${gifts['Ada']} - Ada Donor`,
          Currency: 'CAD',
        },
      ]);
    });

    it('enters a refund on its own day, also when the gift is from an earlier month', async () => {
      const refund = await addReturn('Ada', 2345, '2026-02-10T15:00:00Z');
      expect(brief(await journal())).toEqual([
        `G-${gifts['Bea']} Stripe Clearing 7.00 -`,
        `G-${gifts['Bea']} Income:Donations - 7.00`,
        `${refund} Undeposited Funds - 23.45`,
        `${refund} Income:Donations 23.45 -`,
      ]);
    });

    it('holds a gift that was refunded in full, and its refund', async () => {
      await addGift('Gone', { created_at: new Date('2026-04-02T15:00:00Z'), status: 'refunded' });
      const refund = await addReturn('Gone', 5000, '2026-04-09T15:00:00Z');
      const lines = await journal('admin', { from: '2026-04-01', to: '2026-04-30' });
      expect(brief(lines)).toEqual([
        `G-${gifts['Gone']} Stripe Clearing 50.00 -`,
        `G-${gifts['Gone']} Income:Donations - 50.00`,
        `${refund} Stripe Clearing - 50.00`,
        `${refund} Income:Donations 50.00 -`,
      ]);
    });

    it('leaves out money that has not arrived and the gifts of another workspace', async () => {
      const created_at = new Date('2026-05-02T15:00:00Z');
      await addGift('Pending', { created_at, status: 'pending' });
      await addGift('Theirs', { created_at, tenant_id: otherTenantId, campaign_id: otherCampaignId });
      expect(await journal('admin', { from: '2026-05-01', to: '2026-05-31' })).toEqual([]);
    });

    it('holds only the gifts and refunds of the campaign a member is limited to', async () => {
      await db.updateTable('authusers').set({ campaign_id: electionId }).where('id', '=', users.user).execute();
      await addReturn('Bea', 100, '2026-02-10T15:00:00Z');
      const numbers = (await journal('user', { from: '2025-01-01', to: '2026-12-31' })).map((r) => r['Journal No']);
      expect(new Set(numbers)).toEqual(new Set([`G-${gifts['Cal']}`]));
    });

    it('is refused without its settings, or with the days the wrong way round', async () => {
      const queue = caller('admin').exports.queue;
      await expect(queue({ entity: 'donations_quickbooks', options: {} })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      await expect(journal('admin', { from: '2026-03-01' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    // The history of returns that the journal reads, as the Stripe events write it.
    describe('history of returns', () => {
      const service = new DonationsService();
      const gift = { paymentIntentId: '', invoiceId: null };
      const dispute = { id: 'dp_1', amountCents: 3000, currency: 'cad' };

      beforeEach(async () => {
        gift.paymentIntentId = `pi_${rand()}`;
        await addGift('Stripe', { amount: 10000, stripe_payment_intent_id: gift.paymentIntentId });
      });

      const returns = async (): Promise<Array<[string, number]>> =>
        (
          await db
            .selectFrom('donation_returns')
            .select(['kind', 'amount'])
            .where('tenant_id', '=', tenantId)
            .orderBy('id')
            .execute()
        ).map((row: { kind: string; amount: number }) => [row.kind, row.amount]);

      it('holds each partial refund, and the rest when the gift is refunded in full', async () => {
        await service.recordPartialRefund(tenantId, users.owner, { ...gift, refundedCents: 2000 });
        await service.recordPartialRefund(tenantId, users.owner, { ...gift, refundedCents: 2000 });
        await service.recordPartialRefund(tenantId, users.owner, { ...gift, refundedCents: 5000 });
        await service.reverseDonation(tenantId, users.owner, { ...gift, status: 'refunded' });
        expect(await returns()).toEqual([
          ['refund', 2000],
          ['refund', 3000],
          ['refund', 5000],
        ]);
      });

      it('enters a failed refund back', async () => {
        await service.reverseDonation(tenantId, users.owner, { ...gift, status: 'refunded' });
        await service.undoFailedRefund(tenantId, users.owner, { ...gift, refundedCents: 0 });
        expect(await returns()).toEqual([
          ['refund', 10000],
          ['refund', -10000],
        ]);
      });

      it('enters a chargeback at its opening, and back when it is won', async () => {
        await service.reverseDonation(tenantId, users.owner, { ...gift, status: 'disputed', dispute });
        await service.restoreDisputedDonation(tenantId, users.owner, gift);
        expect(await returns()).toEqual([
          ['chargeback', 3000],
          ['chargeback', -3000],
        ]);
      });

      it('enters a lost chargeback once, beside a refund made while it was open', async () => {
        await service.reverseDonation(tenantId, users.owner, { ...gift, status: 'disputed', dispute });
        await service.recordPartialRefund(tenantId, users.owner, { ...gift, refundedCents: 1000 });
        await service.recordLostDispute(tenantId, users.owner, { ...gift, dispute });
        expect(await returns()).toEqual([
          ['chargeback', 3000],
          ['refund', 1000],
        ]);
      });
    });
  });
});
