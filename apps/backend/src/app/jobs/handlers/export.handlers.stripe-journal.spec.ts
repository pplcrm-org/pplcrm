import Stripe from 'stripe';
import type { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Never the real Stripe: the one call the export makes is replaced.
const list = vi.hoisted(() => vi.fn());
vi.mock('../../lib/stripe-platform-client', () => ({
  isMockMode: false,
  stripe: null,
  getStripe: () => ({ balanceTransactions: { list } }),
}));

import { BaseRepository } from '../../lib/base.repo';
import { OutsideServiceError } from '../../lib/jobs/job-errors';
import { hashToken } from '../../lib/token-hash';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { ExportsRouter } from '../../modules/exports/trpc.router';
import { handleExportCsv } from './export.handlers';

/** Stripe's fees and payouts in a QuickBooks journal, from the request to the lines of the file. */
const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const seconds = (iso: string): number => new Date(iso).getTime() / 1000;

type Role = 'admin' | 'user';

const settings = {
  from: '2026-02-01',
  to: '2026-02-28',
  dateFormat: 'MM/DD/YYYY',
  cardAccount: 'Stripe Clearing',
  otherAccount: 'Undeposited Funds',
  incomeAccount: 'Donations',
  stripe: { feeAccount: 'Stripe Fees', bankAccount: 'Checking' },
};

function transaction(id: string, type: string, amount: number, values: Record<string, unknown> = {}) {
  const fee = Number(values['fee'] ?? 0);
  return {
    id: `txn_${id}`,
    type,
    reporting_category: type,
    amount,
    fee,
    net: amount - fee,
    fee_details: [],
    currency: 'cad',
    created: seconds('2026-02-10T15:00:00Z'),
    description: null,
    source: `src_${id}`,
    ...values,
  };
}

/** A gift of 100.00 of which Stripe keeps 3.20 and pplCRM 1.00. */
const chargeOf100 = () =>
  transaction('charge', 'charge', 10000, {
    fee: 420,
    fee_details: [
      { type: 'application_fee', amount: 100 },
      { type: 'stripe_fee', amount: 320 },
    ],
  });

describe('Stripe fees and payouts in a QuickBooks export', () => {
  let tenantId: string;
  let users: Record<Role, string>;
  let uploaded: string;
  let history: Record<string, unknown[] | Error>;

  async function queue(role: Role, changes: Record<string, unknown> = {}): Promise<any> {
    const auth = { tenant_id: tenantId, user_id: users[role], session_id: `s-${users[role]}` };
    const { id } = await ExportsRouter.createCaller({ auth } as any).queue({
      entity: 'donations_quickbooks',
      options: {},
      quickbooks: { ...settings, ...changes },
    } as any);
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return jobs.map((job: any) => job.payload).find((payload: any) => payload.export_id === id);
  }

  /** Lines as "account debit credit description", with the entry's letter in front. */
  async function journal(changes: Record<string, unknown> = {}): Promise<string[]> {
    uploaded = '';
    await handleExportCsv(await queue('admin', changes), db);
    return uploaded
      .split('\n')
      .slice(1)
      .filter(Boolean)
      .map((line) => {
        const [number = '', , account, debit, credit, ...rest] = line.split(',');
        return [number.slice(0, 1), account, debit || '-', credit || '-', rest.slice(0, -1).join(',')].join(' ');
      });
  }

  const setSetting = (key: string, value: unknown) =>
    db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key, value: JSON.stringify(value) })
      .execute();

  beforeEach(async () => {
    tenantId = rand();
    history = { acct_now: [] };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Journal Tenant', subscription_plan: 'grassroots' })
      .execute();
    const users_ = {} as Record<Role, string>;
    for (const role of ['admin', 'user'] as const) {
      users_[role] = rand();
      await db
        .insertInto('authusers')
        .values({
          id: users_[role],
          tenant_id: tenantId,
          email: `${role}-${users_[role]}@test.com`,
          first_name: role,
          last_name: 'T',
          role,
          verified: true,
          password: 'x',
        })
        .execute();
      await db
        .insertInto('sessions')
        .values({
          id: rand(),
          session_id: hashToken(`s-${users_[role]}`),
          user_id: users_[role],
          tenant_id: tenantId,
          ip_address: '127.0.0.1',
          status: 'active',
          expires_at: new Date(Date.now() + 60 * 60 * 1000),
        })
        .execute();
    }
    users = users_;
    await db
      .insertInto('campaigns')
      .values({
        tenant_id: tenantId,
        name: 'Office',
        kind: 'office',
        admin_id: users.admin,
        createdby_id: users.admin,
        updatedby_id: users.admin,
      })
      .execute();
    await setSetting('donations.stripe_account_id', 'acct_now');

    list.mockReset().mockImplementation(async function* (_params: unknown, { stripeAccount }: any) {
      const found = history[stripeAccount] ?? [];
      if (found instanceof Error) throw found;
      yield* found;
    });
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(async (_key: string, stream: Readable) => {
      for await (const chunk of stream) uploaded += String(chunk);
      return undefined as any;
    });
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined as any);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as any);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('rate_limits').where('key', '=', `queueExport:${tenantId}`).execute();
    for (const table of [
      'notifications',
      'user_activity',
      'background_jobs',
      'data_exports',
      'settings',
      'campaigns',
      'sessions',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('takes the fees and the payout from the card account, so only what Stripe holds is left', async () => {
    history['acct_now'] = [transaction('po', 'payout', -9580), chargeOf100()];
    expect(await journal()).toEqual([
      'F Stripe Fees 4.20 - "Fees on src_charge (pplCRM 1.00, Stripe 3.20)"',
      'F Stripe Clearing - 4.20 "Fees on src_charge (pplCRM 1.00, Stripe 3.20)"',
      'P Checking 95.80 - Stripe payout src_po',
      'P Stripe Clearing - 95.80 Stripe payout src_po',
    ]);
    expect(list).toHaveBeenCalledWith(
      // Midnight in Toronto, both ends.
      { created: { gte: seconds('2026-02-01T05:00:00Z'), lt: seconds('2026-03-01T05:00:00Z') }, limit: 100 },
      { stripeAccount: 'acct_now' },
    );
  });

  it('enters back a payout that failed and a fee that was returned', async () => {
    history['acct_now'] = [
      transaction('back', 'payout_failure', 9580),
      transaction('fee', 'application_fee_refund', 100, { description: 'Platform fee refund' }),
    ];
    expect(await journal()).toEqual([
      'F Stripe Fees - 1.00 Platform fee refund (src_fee)',
      'F Stripe Clearing 1.00 - Platform fee refund (src_fee)',
      'P Checking - 95.80 Returned Stripe payout src_back',
      'P Stripe Clearing 95.80 - Returned Stripe payout src_back',
    ]);
  });

  it('enters separate Stripe charges, the fee of a chargeback and the fee of an instant payout', async () => {
    history['acct_now'] = [
      transaction('instant', 'payout', -5000, { fee: 50 }),
      transaction('dispute', 'adjustment', -10000, { fee: 1500, reporting_category: 'dispute' }),
      transaction('radar', 'stripe_fee', -200, { reporting_category: 'fee', description: 'Radar' }),
    ];
    expect((await journal()).filter((line) => !line.includes('Clearing'))).toEqual([
      'F Stripe Fees 2.00 - Radar (src_radar)',
      'F Stripe Fees 15.00 - Fees on src_dispute',
      'P Checking 50.00 - Stripe payout src_instant',
      'F Stripe Fees 0.50 - Fees on src_instant',
    ]);
  });

  it('leaves out the money of gifts and the movements it does not know', async () => {
    history['acct_now'] = [
      transaction('refund', 'refund', -10000),
      transaction('won', 'adjustment', 10000, { reporting_category: 'dispute_reversal' }),
      transaction('top', 'topup', 5000),
    ];
    expect(await journal()).toEqual([]);
  });

  it('gives an entry the same short number every time', async () => {
    history['acct_now'] = [chargeOf100()];
    await journal();
    const first = uploaded;
    await journal();
    expect(uploaded).toBe(first);
    expect(first.split('\n')[1]).toMatch(/^F-[0-9a-f]{12},02\/10\/2026,/);
    expect(first).toContain(',CAD\n');
  });

  it('reads a Stripe account the workspace left, and goes on when that one is closed', async () => {
    await setSetting('donations.stripe_previous_account_ids', ['acct_old', 'acct_closed']);
    history['acct_old'] = [chargeOf100()];
    history['acct_closed'] = Object.assign(new Error('no access'), { code: 'account_invalid' });
    expect(await journal()).toHaveLength(2);
  });

  it('does not ask Stripe when the option is off', async () => {
    history['acct_now'] = [chargeOf100()];
    expect(await journal({ stripe: undefined })).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it('writes no file when Stripe is down, and is tried again later', async () => {
    history['acct_now'] = new Stripe.errors.StripeConnectionError({ message: 'lost', type: 'api_error' } as any);
    await expect(journal()).rejects.toBeInstanceOf(OutsideServiceError);
    expect(StorageService.prototype.uploadStream).not.toHaveBeenCalled();
  });

  it('is refused to a member who is not an admin, also when they lose the role before it runs', async () => {
    await expect(queue('user')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(queue('user', { stripe: undefined })).resolves.toBeDefined();

    const payload = await queue('admin');
    await db.updateTable('authusers').set({ role: 'user' }).where('id', '=', users.admin).execute();
    await expect(handleExportCsv(payload, db)).rejects.toThrow('not an admin');
    expect(list).not.toHaveBeenCalled();
  });
});
