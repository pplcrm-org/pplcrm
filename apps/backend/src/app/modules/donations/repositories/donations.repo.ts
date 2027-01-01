import type { Insertable, Kysely, RawBuilder, Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import type {
  DonationReceiptStatus,
  GridColumnFilter,
  QuickBooksExportSettings,
} from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { AnyQB, JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import { workspaceCurrencySql } from '../../../lib/workspace-currency';
import { DONATION_TIME_ZONE, torontoDateRange, torontoMonthStart, torontoYearRange } from '../donation-time';

/**
 * What document covers a gift, derived from donation_receipt_items ⋈ donation_receipts. Year-end
 * summaries never count — they are not per-gift documents.
 *
 * The five states, in the order they win when several documents cover one gift:
 *
 * - `receipted` — a live official TAX receipt. The strongest thing a gift can have.
 * - `reissue_required` — part of the gift was refunded, or a gift on a shared receipt was reversed. The
 *   document was cancelled and staff must issue one for the amount that remains.
 * - `cancelled` — only cancelled tax receipts cover it, so it needs attention or a reissue.
 * - `acknowledged` — the plain acknowledgement every gift gets, and no tax receipt.
 * - `none` — nothing at all. After acknowledgements this should be rare: it means the gift was
 *   recorded before this feature existed, or its acknowledgement job has not run yet.
 */
export interface DonationReceiptState {
  receipt_status: DonationReceiptStatus;
  receipt_id: string | null;
  receipt_number: string | null;
}

/**
 * The state one document gives the gift it covers, or NULL when it gives none: a year-end summary,
 * or a cancelled acknowledgement that needs no replacement (the whole gift was reversed). The Receipt column and its filter both read this.
 */
const RECEIPT_DOCUMENT_STATE = sql<DonationReceiptStatus | null>`CASE
  WHEN dr.kind = 'statement' THEN NULL
  WHEN dr.status = 'cancelled' AND dr.reissue_required THEN 'reissue_required'
  WHEN dr.kind = 'acknowledgement' THEN CASE WHEN dr.status = 'issued' THEN 'acknowledged' END
  WHEN dr.status = 'issued' THEN 'receipted'
  ELSE 'cancelled'
END`;

/** Sorts the documents of one gift strongest first. */
const RECEIPT_STATE_RANK = sql`array_position(ARRAY['receipted', 'reissue_required', 'cancelled', 'acknowledged'], ${RECEIPT_DOCUMENT_STATE})`;

/** Donor identity as the ledger shows it: the live person record when the gift is still linked,
 * else the snapshot recorded on the donation row. Plain SQL strings because the advanced-filter
 * builder interpolates them via sql.raw() — server-side constants only, never client input (S-8). */
const DONOR_NAME_SQL = `TRIM(COALESCE(persons.first_name, donations.first_name, '') || ' ' || COALESCE(persons.last_name, donations.last_name, ''))`;
const DONOR_EMAIL_SQL = `COALESCE(persons.email, donations.email, '')`;

/** Allow-list mapping the grid's filterable fields (column chips, "+ Add filter", the query
 * builder) to real SQL. A field missing here is silently unfiltered rather than an error —
 * same contract as every other grid. `created_at::text` makes "date contains 2026-07" work.
 * `receipt_status` is not here: it needs the tenant, see `receiptStatusOfGift`. */
const DONATION_FILTER_COLUMNS: Record<string, { col: string; isCast?: boolean }> = {
  donor_name: { col: DONOR_NAME_SQL, isCast: true },
  person_email: { col: DONOR_EMAIL_SQL, isCast: true },
  method: { col: 'donations.method' },
  created_at: { col: 'donations.created_at::text', isCast: true },
  // The amount kept, in two decimals, as the page shows it: "50.00".
  amount: { col: "to_char(donations.kept_amount / 100.0, 'FM999999990.00')", isCast: true },
};

/** "50", "$50" and "1,250.5" typed for the Amount column, written the way the column is: "50.00". */
function wholeAmountFilter(filter: GridColumnFilter): GridColumnFilter {
  if (filter.op !== 'equals' && filter.op !== 'notEquals') return filter;
  const typed = String(filter.value ?? '').replace(/[$,\s]/g, '');
  return /^\d+(\.\d{1,2})?$/.test(typed) ? { ...filter, value: Number(typed).toFixed(2) } : filter;
}

/** Plain donations columns the client may sort by; joined/derived columns are mapped explicitly. */
const DONATION_SORTABLE_COLUMNS = ['method', 'created_at', 'country', 'state'];

type DonationSortTerm = { target: string | RawBuilder<unknown>; direction: 'asc' | 'desc' };

/** What one sort of the grid orders by. Empty for a column that cannot be sorted, such as the receipt state. */
function donationSortTerm({ colId, sort }: { colId: string; sort: string }): DonationSortTerm[] {
  const direction = sort === 'desc' ? 'desc' : 'asc';
  if (colId === 'donor_name') return [{ target: sql.raw(DONOR_NAME_SQL), direction }];
  if (colId === 'person_email') return [{ target: sql.raw(DONOR_EMAIL_SQL), direction }];
  if (colId === 'amount') return [{ target: 'donations.kept_amount', direction }];
  return DONATION_SORTABLE_COLUMNS.includes(colId) ? [{ target: `donations.${colId}`, direction }] : [];
}

/** Bounded window for a getAll with no explicit page — the grid's "capture every matching id"
 * call (record prev/next navigation) sends no startRow/endRow. Past this many gifts the detail
 * pager just doesn't appear; the alternative is an unbounded fetch on every row click. */
const DONATION_UNPAGED_WINDOW = 1000;

/** One gift as the donation detail page reads it: the row, the donor's name and email, the campaign name. */
export type DonationDetailRow = Selectable<Models['donations']> & {
  person_first_name: string | null;
  person_last_name: string | null;
  person_email: string | null;
  campaign_name: string | null;
};

/** The ledger totals of the gifts in one currency. */
export interface LedgerCurrencyTotals {
  currency: string;
  totalCents: number;
  totalCount: number;
  thisMonthCents: number;
  thisMonthCount: number;
  lastMonthCents: number;
}

/** What the gifts made through one donation page add up to. */
export interface DonationPageTotals {
  webFormId: string;
  giftCount: number;
  /** A gift keeps the currency it was charged in, so each currency is added up by itself. */
  byCurrency: { currency: string; totalCents: number }[];
}

export class DonationsRepo extends BaseRepository<'donations'> {
  constructor() {
    super('donations');
  }

  /** The documents that give a gift a receipt state, each joined to the gifts it covers. */
  private receiptDocuments(tenantId: string) {
    return this.db
      .selectFrom('donation_receipt_items as dri')
      .innerJoin('donation_receipts as dr', 'dr.id', 'dri.receipt_id')
      .where('dri.tenant_id', '=', tenantId)
      .where('dr.tenant_id', '=', tenantId)
      .where(sql<boolean>`${RECEIPT_DOCUMENT_STATE} IS NOT NULL`);
  }

  /** The Receipt column of one `donations` row as SQL, to filter by. Same rule as the column. */
  private receiptStatusOfGift(tenantId: string): RawBuilder<DonationReceiptStatus> {
    const strongest = this.receiptDocuments(tenantId)
      .select(RECEIPT_DOCUMENT_STATE.as('receipt_status'))
      .where('dri.donation_id', '=', sql<string>`donations.id`)
      .orderBy(RECEIPT_STATE_RANK)
      .limit(1);
    return sql<DonationReceiptStatus>`COALESCE((${strongest}), 'none')`;
  }

  /**
   * Receipt state for a batch of donations in one query, strongest document per gift.
   *
   * A gift normally carries both an acknowledgement and, once the year-end run or the manual button
   * has issued one, a tax receipt. The ranking picks the tax receipt in that case, so the ledger
   * shows the document that matters most to the donor rather than whichever row sorted last.
   */
  public async getReceiptStateForDonations(
    tenantId: string,
    donationIds: string[],
  ): Promise<Map<string, DonationReceiptState>> {
    const state = new Map<string, DonationReceiptState>();
    if (donationIds.length === 0) return state;

    const rows = await this.receiptDocuments(tenantId)
      .distinctOn('dri.donation_id')
      .select([
        'dri.donation_id',
        'dr.id as receipt_id',
        'dr.receipt_number',
        RECEIPT_DOCUMENT_STATE.as('receipt_status'),
      ])
      .where('dri.donation_id', 'in', donationIds)
      .orderBy('dri.donation_id')
      .orderBy(RECEIPT_STATE_RANK)
      .orderBy('dr.issued_at', 'asc')
      .orderBy('dr.id', 'asc')
      .execute();

    for (const { donation_id, receipt_status, receipt_id, receipt_number } of rows) {
      if (receipt_status) state.set(donation_id, { receipt_status, receipt_id, receipt_number });
    }
    return state;
  }

  /** Merge receipt state onto donation rows (default 'none' when no document covers the gift). */
  public async withReceiptState<T extends { id: string }>(
    tenantId: string,
    donations: T[],
  ): Promise<(T & DonationReceiptState)[]> {
    const state = await this.getReceiptStateForDonations(
      tenantId,
      donations.map((d) => d.id),
    );
    return donations.map((d) => ({
      ...d,
      ...(state.get(d.id) ?? { receipt_status: 'none' as const, receipt_id: null, receipt_number: null }),
    }));
  }

  /**
   * Get the cumulative sum of successful donations for a person in a given year, less any part
   * refunded. Amounts are represented in cents of the workspace currency; gifts in another are left out.
   *
   * The year is the calendar year in Toronto (see donation-time.ts), the same zone the receipt
   * prints the gift date in — not the server's zone, which is UTC in production.
   */
  public async getPersonCumulativeDonations(
    tenantId: string,
    personId: string,
    year: number,
    /** Counts only gifts to this campaign. Omitted: gifts to every campaign. */
    campaignId?: string,
  ): Promise<number> {
    const { start, endExclusive } = torontoYearRange(year);

    const result = await this.getSelect()
      .select(({ fn }) => [fn.sum<string>('kept_amount').as('total')])
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .where('status', '=', 'succeeded')
      .where('currency', '=', workspaceCurrencySql(tenantId))
      .where('created_at', '>=', start)
      .where('created_at', '<', endExclusive)
      .$if(campaignId !== undefined, (qb) => qb.where('campaign_id', '=', campaignId ?? ''))
      .executeTakeFirst();

    return Number(result?.total || 0);
  }

  /**
   * Get the cumulative sum of a person's successful donations to one campaign within an explicit date range.
   * Used when a donation_period has been configured. Only gifts in the workspace currency are counted.
   *
   * `firstDay` and `lastDay` are calendar dates, "YYYY-MM-DD" — the period's `start_date` and
   * `end_date` columns. Both days are whole days in Toronto: a gift counts from 00:00 Toronto time
   * on `firstDay` until just before 00:00 Toronto time on the day after `lastDay`. A null `lastDay`
   * is an open-ended period.
   */
  public async getPersonCumulativeDonationsForPeriod(
    tenantId: string,
    personId: string,
    campaignId: string,
    firstDay: string,
    lastDay: string | null,
  ): Promise<number> {
    const { start, endExclusive } = torontoDateRange(firstDay, lastDay);
    let query = this.getSelect()
      .select(({ fn }) => [fn.sum<string>('kept_amount').as('total')])
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .where('campaign_id', '=', campaignId)
      .where('status', '=', 'succeeded')
      .where('currency', '=', workspaceCurrencySql(tenantId))
      .where('created_at', '>=', start);

    if (endExclusive) {
      query = query.where('created_at', '<', endExclusive);
    }

    const result = await query.executeTakeFirst();
    return Number(result?.total || 0);
  }

  /**
   * Whether the workspace has a gift in its own currency, besides `exceptIds`. In any status: a refund
   * can fail and a chargeback can be won, and then the gift counts again.
   */
  public async hasAnyInWorkspaceCurrency(tenantId: string, exceptIds: string[]): Promise<boolean> {
    const row = await this.getSelect()
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('currency', '=', workspaceCurrencySql(tenantId))
      .$if(exceptIds.length > 0, (qb) => qb.where('id', 'not in', exceptIds))
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Retrieve the list of donations for a given person, ordered by date descending.
   */
  public async getPersonDonationsList(
    tenantId: string,
    personId: string,
  ): Promise<(Selectable<Models['donations']> & DonationReceiptState)[]> {
    // Campaigns §15 — same pin as the ledger: a campaign-pinned Editor or Viewer opening a donor's
    // person page sees only their own campaign's gifts. Null for admins/owners and background
    // callers. (The cumulative-total queries above take the campaign as an argument: each
    // campaign has its own contribution limit.)
    const campaignId = this.campaignPin();
    const rows = await this.getSelect()
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .$if(campaignId != null, (b) => b.where('campaign_id', '=', String(campaignId)))
      .orderBy('created_at', 'desc')
      .execute();
    return this.withReceiptState(tenantId, rows);
  }

  /**
   * One page of the donations ledger for the grid: succeeded gifts only, joined with live donor
   * details (snapshot fallback for deleted contacts), searched/filtered/sorted server-side.
   *
   * The `donation_scope` filter-model key is how the One-time tab excludes monthly-pledge
   * installments (`pledge_id` non-null) without a second endpoint. Receipt state is merged after
   * the page is cut, because it spans two more tables. A filter on it looks it up per gift, only
   * when that filter is set; a sort by it is ignored, and the page offers none.
   */
  public override async getAllWithCounts(
    input: { tenant_id: string; options?: QueryParams<'donations' | 'persons'> },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as Record<string, GridColumnFilter | undefined>;
    const oneTimeOnly =
      String((filterModel['donation_scope'] as { value?: unknown } | undefined)?.value) === 'one-time';

    const page = resolvePageWindow(options, DONATION_UNPAGED_WINDOW);
    const startRow = page.offset;
    const limit = page.limit;

    // Campaigns §15 — this override does not go through the base getAll, so the campaign filter the
    // base applies has to be repeated here; without it a pinned Editor or Viewer read every
    // campaign's gifts. Null for admins/owners and background callers, who see the whole tenant.
    // Office-fund gifts carry the office campaign's id, so they are visible to callers pinned to
    // the office context and not to callers pinned to a real campaign.
    const campaignId = this.campaignPin();
    const sortTerms = (options.sortModel ?? []).flatMap((term) => donationSortTerm(term));

    const applyFilters = (qb: AnyQB): AnyQB => {
      let q: AnyQB = qb
        .leftJoin('persons', 'persons.id', 'donations.person_id')
        .where('donations.tenant_id', '=', tenantId)
        .$if(campaignId != null, (b: AnyQB) => b.where('donations.campaign_id', '=', String(campaignId)))
        // The ledger is money actually received; refunded/disputed gifts drop out of it.
        .where('donations.status', '=', 'succeeded')
        .$if(oneTimeOnly, (b: AnyQB) => b.where('donations.pledge_id', 'is', null))
        .$if(!!searchStr, (b: AnyQB) =>
          b.where(
            sql<boolean>`(
              LOWER(${sql.raw(DONOR_NAME_SQL)}) LIKE ${searchStr} OR
              LOWER(${sql.raw(DONOR_EMAIL_SQL)}) LIKE ${searchStr} OR
              LOWER(donations.method) LIKE ${searchStr}
            )`,
          ),
        );
      for (const [field, mapping] of Object.entries(DONATION_FILTER_COLUMNS)) {
        const requested = filterModel[field];
        if (!requested) continue;
        const filter = field === 'amount' ? wholeAmountFilter(requested) : requested;
        q = mapping.isCast
          ? this.applyCastColumnFilter(q, sql.raw(mapping.col), filter)
          : this.applyColumnFilter(q, mapping.col, filter);
      }
      const receiptFilter = filterModel['receipt_status'];
      if (receiptFilter) q = this.applyCastColumnFilter(q, this.receiptStatusOfGift(tenantId), receiptFilter);
      return this.applyAdvancedFilters(q, options.advancedFilterModel, DONATION_FILTER_COLUMNS);
    };

    const countRow = await applyFilters(this.getSelect(trx) as AnyQB)
      .select([sql<string>`COUNT(donations.id)`.as('total')])
      .executeTakeFirst();
    const count = Number((countRow as { total?: unknown } | undefined)?.total ?? 0);

    const rows = (await applyFilters(this.getSelect(trx) as AnyQB)
      .select([
        'donations.id',
        'donations.tenant_id',
        'donations.person_id',
        'donations.pledge_id',
        // The amount kept, so the rows add up to the totals above them.
        'donations.kept_amount as amount',
        'donations.refunded_amount',
        'donations.currency',
        'donations.status',
        'donations.method',
        'donations.state',
        'donations.country',
        'donations.created_at',
        sql`${sql.raw(DONOR_NAME_SQL)}`.as('donor_name'),
        this.db.fn.coalesce('persons.first_name', 'donations.first_name').as('person_first_name'),
        this.db.fn.coalesce('persons.last_name', 'donations.last_name').as('person_last_name'),
        this.db.fn.coalesce('persons.email', 'donations.email').as('person_email'),
      ])
      .$if(sortTerms.length > 0, (builder: AnyQB) =>
        sortTerms.reduce((acc: AnyQB, { target, direction }) => acc.orderBy(target, direction), builder),
      )
      .$if(sortTerms.length === 0, (builder: AnyQB) => builder.orderBy('donations.created_at', 'desc'))
      .orderBy('donations.id', 'desc')
      .offset(startRow)
      .limit(limit)
      .execute()) as ({ id: string } & Record<string, unknown>)[];

    const withState = await this.withReceiptState(tenantId, rows);
    return { rows: withState, count };
  }

  /**
   * The columns of a donations export, one row per gift in the ledger. The export job adds which gifts
   * to read, by `id`. It runs outside a request, so it passes the campaign the requester is limited to.
   *
   * The day a gift was received is the day in Toronto, as on its receipt. The receipt is the one the
   * ledger shows (`getReceiptStateForDonations`).
   */
  public exportRows(db: Kysely<Models>, tenantId: string, pinnedCampaignId: string | null): AnyQB {
    const strongestReceipt = this.receiptDocuments(tenantId)
      .where('dri.donation_id', '=', sql<string>`donations.id`)
      .orderBy(RECEIPT_STATE_RANK)
      .orderBy('dr.issued_at', 'asc')
      .orderBy('dr.id', 'asc')
      .limit(1);
    const inCurrencyUnits = (cents: string): RawBuilder<string> =>
      sql<string>`to_char(${sql.ref(cents)} / 100.0, 'FM999999990.00')`;

    const gifts = db
      .selectFrom('donations')
      .leftJoin('persons', (join) =>
        join.onRef('persons.id', '=', 'donations.person_id').onRef('persons.tenant_id', '=', 'donations.tenant_id'),
      )
      .leftJoin('campaigns', (join) =>
        join
          .onRef('campaigns.id', '=', 'donations.campaign_id')
          .onRef('campaigns.tenant_id', '=', 'donations.tenant_id'),
      )
      .select([
        'donations.id',
        'donations.tenant_id',
        sql<string>`to_char(donations.created_at AT TIME ZONE ${DONATION_TIME_ZONE}, 'YYYY-MM-DD')`.as('date_received'),
        sql<string>`${sql.raw(DONOR_NAME_SQL)}`.as('donor_name'),
        sql<string>`${sql.raw(DONOR_EMAIL_SQL)}`.as('email'),
        inCurrencyUnits('donations.amount').as('amount_given'),
        inCurrencyUnits('donations.refunded_amount').as('amount_refunded'),
        inCurrencyUnits('donations.kept_amount').as('amount_kept'),
        'donations.currency',
        'donations.method',
        'donations.status',
        sql<string>`CASE WHEN donations.pledge_id IS NULL THEN 'one-time' ELSE 'monthly' END`.as('frequency'),
        'campaigns.name as campaign',
        this.receiptStatusOfGift(tenantId).as('receipt_status'),
        strongestReceipt.select('dr.receipt_number').as('receipt_number'),
        'donations.street',
        'donations.apt',
        'donations.city',
        'donations.state',
        'donations.zip',
        'donations.country',
      ])
      .where('donations.tenant_id', '=', tenantId)
      .where('donations.status', '=', 'succeeded')
      .$if(pinnedCampaignId != null, (b) => b.where('donations.campaign_id', '=', String(pinnedCampaignId)));

    return db.selectFrom(gifts.as('gifts')).where('gifts.tenant_id', '=', tenantId);
  }

  /**
   * The gifts and refunds of a period as journal entries for QuickBooks, two lines each: a gift debits
   * the account the money arrived in and credits income, and a refund does the opposite. Refunds are
   * listed on their own day, so a gift of an earlier period appears here only with its refund.
   *
   * An entry keeps its number in every export, so QuickBooks can recognize one that it already has.
   * Days are days in Toronto, as on a receipt. Like `exportRows`, this runs outside a request.
   */
  public quickBooksJournal(
    db: Kysely<Models>,
    tenantId: string,
    pinnedCampaignId: string | null,
    settings: QuickBooksExportSettings,
  ): AnyQB {
    const { start, endExclusive } = torontoDateRange(settings.from, settings.to);
    const inPeriod = (column: string): RawBuilder<boolean> =>
      sql<boolean>`${sql.ref(column)} >= ${start} AND ${sql.ref(column)} < ${endExclusive}`;

    const gifts = db
      .selectFrom('donations as gift')
      .select([
        sql<string>`'G-' || gift.id`.as('number'),
        'gift.id as donation_id',
        'gift.created_at as happened_at',
        'gift.amount as cents',
        sql<string>`'Donation'`.as('what'),
      ])
      .where('gift.tenant_id', '=', tenantId)
      .where(inPeriod('gift.created_at'));
    const returns = db
      .selectFrom('donation_returns as dret')
      .select([
        sql<string>`'R-' || dret.id`.as('number'),
        'dret.donation_id',
        'dret.created_at as happened_at',
        sql<number>`-dret.amount`.as('cents'),
        sql<string>`CASE
          WHEN dret.kind = 'chargeback' AND dret.amount > 0 THEN 'Chargeback of donation'
          WHEN dret.kind = 'chargeback' THEN 'Chargeback won for donation'
          WHEN dret.amount > 0 THEN 'Refund of donation'
          ELSE 'Failed refund of donation'
        END`.as('what'),
      ])
      .where('dret.tenant_id', '=', tenantId)
      .where(inPeriod('dret.created_at'));

    const depositAccount = sql`CASE WHEN donations.method = 'card'
      THEN ${settings.cardAccount}::text ELSE ${settings.otherAccount}::text END`;
    // One line of an entry. `debitedBy` is 1 for the account a gift debits and -1 for the one it credits.
    const amountWhen = (sign: 1 | -1): RawBuilder<string | null> =>
      sql<string | null>`CASE WHEN entry.cents * line.debited_by * ${sql.lit(sign)} > 0
        THEN to_char(abs(entry.cents) / 100.0, 'FM999999990.00') END`;

    return (
      db
        .selectFrom(gifts.unionAll(returns).as('entry'))
        .innerJoin('donations', 'donations.id', 'entry.donation_id')
        .leftJoin('persons', (join) =>
          join.onRef('persons.id', '=', 'donations.person_id').onRef('persons.tenant_id', '=', 'donations.tenant_id'),
        )
        .innerJoin(
          sql<{ position: number; debited_by: number }>`(VALUES (1, 1), (2, -1))`.as<'line'>(
            sql`line(position, debited_by)`,
          ),
          (join) => join.onTrue(),
        )
        .select([
          'entry.number as Journal No',
          sql<string>`to_char(entry.happened_at AT TIME ZONE ${DONATION_TIME_ZONE}, ${settings.dateFormat}::text)`.as(
            'Journal Date',
          ),
          sql<string>`CASE WHEN line.position = 1 THEN ${depositAccount} ELSE ${settings.incomeAccount}::text END`.as(
            'Account Name',
          ),
          amountWhen(1).as('Debits'),
          amountWhen(-1).as('Credits'),
          sql<string>`entry.what || ' ' || donations.id || COALESCE(' - ' || NULLIF(${sql.raw(DONOR_NAME_SQL)}, ''), '')`.as(
            'Description',
          ),
          'donations.currency as Currency',
        ])
        .where('donations.tenant_id', '=', tenantId)
        // 'pending' is money that has not arrived.
        .where('donations.status', 'in', ['succeeded', 'refunded', 'disputed'])
        .where('entry.cents', '<>', 0)
        .$if(pinnedCampaignId != null, (b) => b.where('donations.campaign_id', '=', String(pinnedCampaignId)))
        .orderBy('entry.happened_at')
        .orderBy('entry.number')
        .orderBy('line.position')
    );
  }

  /**
   * What the people of one household or one company gave together, in each currency, and how many of
   * them give monthly. A campaign member sees the gifts of their campaign only, as in the ledger.
   */
  public async getGroupGiving(
    tenantId: string,
    group: { household_id: string } | { company_id: string },
  ): Promise<{
    totals: { currency: string; cents: number }[];
    giftCount: number;
    donorCount: number;
    monthlyDonorCount: number;
    lastGiftAt: Date | null;
  }> {
    const campaignId = this.campaignPin();
    const [column, groupId] =
      'household_id' in group
        ? (['persons.household_id', group.household_id] as const)
        : (['persons.company_id', group.company_id] as const);
    const rows = await this.db
      .selectFrom('donations')
      .innerJoin('persons', (join) =>
        join.onRef('persons.id', '=', 'donations.person_id').onRef('persons.tenant_id', '=', 'donations.tenant_id'),
      )
      .select([
        'donations.currency',
        'donations.person_id',
        sql<string>`COALESCE(SUM(donations.kept_amount), 0)`.as('cents'),
        sql<string>`COUNT(*)`.as('gifts'),
        sql<Date>`MAX(donations.created_at)`.as('last_at'),
      ])
      .where('donations.tenant_id', '=', tenantId)
      .where(column, '=', groupId)
      .where('donations.status', '=', 'succeeded')
      .$if(campaignId != null, (b) => b.where('donations.campaign_id', '=', String(campaignId)))
      .groupBy(['donations.currency', 'donations.person_id'])
      .execute();
    const monthly = await this.db
      .selectFrom('donation_pledges')
      .innerJoin('persons', (join) =>
        join
          .onRef('persons.id', '=', 'donation_pledges.person_id')
          .onRef('persons.tenant_id', '=', 'donation_pledges.tenant_id'),
      )
      .select(sql<string>`COUNT(DISTINCT donation_pledges.person_id)`.as('donors'))
      .where('donation_pledges.tenant_id', '=', tenantId)
      .where(column, '=', groupId)
      .where('donation_pledges.status', '=', 'active')
      .$if(campaignId != null, (b) => b.where('donation_pledges.campaign_id', '=', String(campaignId)))
      .executeTakeFirst();

    const totals = new Map<string, number>();
    for (const row of rows) totals.set(row.currency, (totals.get(row.currency) ?? 0) + Number(row.cents));
    const last = rows.map((row) => new Date(row.last_at).getTime());
    return {
      totals: [...totals].map(([currency, cents]) => ({ currency, cents })),
      giftCount: rows.reduce((sum, row) => sum + Number(row.gifts), 0),
      donorCount: new Set(rows.map((row) => String(row.person_id))).size,
      monthlyDonorCount: Number(monthly?.donors ?? 0),
      lastGiftAt: last.length > 0 ? new Date(Math.max(...last)) : null,
    };
  }

  /**
   * The header tiles of the donations page in one place, computed in SQL so the page no longer
   * needs every donation row client-side. Months are calendar months in Toronto, the zone
   * every donation date is read in (donation-time.ts).
   *
   * `byCurrency` holds the money: a gift keeps the currency it was charged in, and amounts in
   * different currencies cannot be added up. The other amounts are those of the workspace currency; the
   * counts are of all gifts.
   */
  public async getLedgerSummary(
    tenantId: string,
    scope: 'all' | 'one-time',
  ): Promise<{
    totalCents: number;
    totalCount: number;
    thisMonthCents: number;
    thisMonthCount: number;
    lastMonthCents: number;
    acknowledgedThisMonth: number;
    activePledgeCount: number;
    byCurrency: LedgerCurrencyTotals[];
  }> {
    const now = new Date();
    const monthStart = sql`${torontoMonthStart(now, 0)}::timestamptz`;
    const prevMonthStart = sql`${torontoMonthStart(now, -1)}::timestamptz`;

    // Campaigns §15 — the tiles must add up to the rows the same caller can see in the ledger, so
    // they take the caller's campaign pin too (null for admins/owners, who see the whole tenant).
    // `donation_pledges` is campaign-scoped on the same pin.
    const campaignId = this.campaignPin();

    const totalsQuery = this.getSelect()
      .select([
        'donations.currency',
        sql<boolean>`donations.currency = ${workspaceCurrencySql(tenantId)}`.as('is_workspace_currency'),
        sql<string>`COALESCE(SUM(donations.kept_amount), 0)`.as('total_cents'),
        sql<string>`COUNT(*)`.as('total_count'),
        sql<string>`COALESCE(SUM(donations.kept_amount) FILTER (WHERE donations.created_at >= ${monthStart}), 0)`.as(
          'this_month_cents',
        ),
        sql<string>`COUNT(*) FILTER (WHERE donations.created_at >= ${monthStart})`.as('this_month_count'),
        sql<string>`COALESCE(SUM(donations.kept_amount) FILTER (WHERE donations.created_at >= ${prevMonthStart} AND donations.created_at < ${monthStart}), 0)`.as(
          'last_month_cents',
        ),
      ])
      .where('donations.tenant_id', '=', tenantId)
      .where('donations.status', '=', 'succeeded')
      .$if(campaignId != null, (b) => b.where('donations.campaign_id', '=', String(campaignId)))
      .$if(scope === 'one-time', (b) => b.where('donations.pledge_id', 'is', null))
      .groupBy('donations.currency')
      .orderBy('donations.currency');

    // "Thanked" = an issued acknowledgement or an issued tax receipt covers the gift. Year-end
    // statements never count, and a receipt that was cancelled (and not replaced) doesn't either —
    // same definition the ledger's receipt column uses.
    const acknowledgedQuery = this.getSelect()
      .select(({ fn }) => [fn.count<string>('donations.id').as('total')])
      .where('donations.tenant_id', '=', tenantId)
      .where('donations.status', '=', 'succeeded')
      .$if(campaignId != null, (b) => b.where('donations.campaign_id', '=', String(campaignId)))
      .$if(scope === 'one-time', (b) => b.where('donations.pledge_id', 'is', null))
      .where(sql<boolean>`donations.created_at >= ${monthStart}`)
      .where(
        sql<boolean>`EXISTS (
          SELECT 1
          FROM donation_receipt_items dri
          JOIN donation_receipts dr ON dr.id = dri.receipt_id
          WHERE dri.donation_id = donations.id
            AND dri.tenant_id = ${tenantId}
            AND dr.tenant_id = ${tenantId}
            AND dr.status = 'issued'
            AND dr.kind != 'statement'
        )`,
      );

    const activePledgesQuery = this.db
      .selectFrom('donation_pledges')
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'active')
      .$if(campaignId != null, (b) => b.where('campaign_id', '=', String(campaignId)));

    const [totals, acknowledged, pledges] = await Promise.all([
      totalsQuery.execute(),
      acknowledgedQuery.executeTakeFirst(),
      activePledgesQuery.executeTakeFirst(),
    ]);

    const byCurrency = totals.map((row) => ({
      currency: row.currency,
      totalCents: Number(row.total_cents),
      totalCount: Number(row.total_count),
      thisMonthCents: Number(row.this_month_cents),
      thisMonthCount: Number(row.this_month_count),
      lastMonthCents: Number(row.last_month_cents),
    }));
    const own = byCurrency[totals.findIndex((row) => row.is_workspace_currency)];
    const count = (key: 'totalCount' | 'thisMonthCount'): number =>
      byCurrency.reduce((total, row) => total + row[key], 0);

    return {
      byCurrency,
      totalCents: own?.totalCents ?? 0,
      totalCount: count('totalCount'),
      thisMonthCents: own?.thisMonthCents ?? 0,
      thisMonthCount: count('thisMonthCount'),
      lastMonthCents: own?.lastMonthCents ?? 0,
      acknowledgedThisMonth: Number(acknowledged?.total ?? 0),
      activePledgeCount: Number(pledges?.total ?? 0),
    };
  }

  /**
   * Gifts and money raised for each donation page, counted as the ledger counts them: gifts that
   * succeeded, at the amount kept, within the caller's campaign pin. A page with no such gift has no
   * entry.
   */
  public async getPageTotals(tenantId: string): Promise<DonationPageTotals[]> {
    const campaignId = this.campaignPin();
    const rows = await this.getSelect()
      .select([
        'donations.web_form_id',
        'donations.currency',
        sql<string>`COALESCE(SUM(donations.kept_amount), 0)`.as('total_cents'),
        sql<string>`COUNT(*)`.as('total_count'),
      ])
      .where('donations.tenant_id', '=', tenantId)
      .where('donations.status', '=', 'succeeded')
      .where('donations.web_form_id', 'is not', null)
      .$if(campaignId != null, (b) => b.where('donations.campaign_id', '=', String(campaignId)))
      .groupBy(['donations.web_form_id', 'donations.currency'])
      .orderBy('donations.web_form_id')
      .orderBy('donations.currency')
      .execute();

    const pages = new Map<string, DonationPageTotals>();
    for (const row of rows) {
      const webFormId = String(row.web_form_id);
      const page = pages.get(webFormId) ?? { webFormId, giftCount: 0, byCurrency: [] };
      page.giftCount += Number(row.total_count);
      page.byCurrency.push({ currency: row.currency, totalCents: Number(row.total_cents) });
      pages.set(webFormId, page);
    }
    return [...pages.values()];
  }

  /**
   * Find the donation a refund/dispute webhook refers to. A Stripe Charge carries the payment
   * intent (matched against `stripe_payment_intent_id`), and a subscription-installment charge
   * also carries the invoice id (which we store as `stripe_session_id`) — so we try both.
   * Tenant-scoped: the caller passes the tenant that owns the webhook token.
   */
  public async findByPaymentIntentOrInvoice(
    tenantId: string,
    paymentIntentId: string | null,
    invoiceId: string | null,
  ): Promise<Selectable<Models['donations']> | undefined> {
    if (!paymentIntentId && !invoiceId) return undefined;
    let query = this.getSelect().selectAll().where('tenant_id', '=', tenantId);
    if (paymentIntentId && invoiceId) {
      query = query.where((eb) =>
        eb.or([eb('stripe_payment_intent_id', '=', paymentIntentId), eb('stripe_session_id', '=', invoiceId)]),
      );
    } else if (paymentIntentId) {
      query = query.where('stripe_payment_intent_id', '=', paymentIntentId);
    } else if (invoiceId) {
      query = query.where('stripe_session_id', '=', invoiceId);
    }
    return query.orderBy('created_at', 'desc').executeTakeFirst();
  }

  // ── Single-gift reads and writes used by the donations and receipts controllers ─────────────

  /**
   * One gift with the donor's name and email (the person's, else the gift's own copy) and its
   * campaign name. `pinnedCampaignId` limits the read to that campaign when it is not null.
   */
  public findDetailRow(
    tenantId: string,
    donationId: string,
    pinnedCampaignId: string | null,
  ): Promise<DonationDetailRow | undefined> {
    return this.db
      .selectFrom('donations')
      .leftJoin('persons', 'persons.id', 'donations.person_id')
      .leftJoin('campaigns', 'campaigns.id', 'donations.campaign_id')
      .selectAll('donations')
      .select((eb) => [
        eb.fn.coalesce('persons.first_name', 'donations.first_name').as('person_first_name'),
        eb.fn.coalesce('persons.last_name', 'donations.last_name').as('person_last_name'),
        eb.fn.coalesce('persons.email', 'donations.email').as('person_email'),
        'campaigns.name as campaign_name',
      ])
      .where('donations.tenant_id', '=', tenantId)
      .where('donations.id', '=', donationId)
      .$if(pinnedCampaignId != null, (b) => b.where('donations.campaign_id', '=', String(pinnedCampaignId)))
      .executeTakeFirst();
  }

  /** One gift by id, without the campaign pin that `getOneById` applies. */
  public findDonationById(tenantId: string, donationId: string): Promise<Selectable<Models['donations']> | undefined> {
    return this.db
      .selectFrom('donations')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', donationId)
      .executeTakeFirst();
  }

  public listDonationsByIds(tenantId: string, donationIds: string[]): Promise<Selectable<Models['donations']>[]> {
    return this.db
      .selectFrom('donations')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', donationIds)
      .execute();
  }

  /** The gift recorded for a Stripe checkout session (or invoice) id, if any. */
  public findByStripeSessionId(
    tenantId: string,
    sessionId: string,
  ): Promise<Selectable<Models['donations']> | undefined> {
    return this.db
      .selectFrom('donations')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('stripe_session_id', '=', sessionId)
      .executeTakeFirst();
  }

  /**
   * The same lookup inside a transaction, throwing when no row matches. Tenant-scoped, so an id
   * already held by ANOTHER workspace throws here and is never mistaken for success.
   */
  public getByStripeSessionIdOrThrow(
    trx: Transaction<Models>,
    tenantId: string,
    sessionId: string | null,
  ): Promise<Selectable<Models['donations']>> {
    return trx
      .selectFrom('donations')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('stripe_session_id', '=', sessionId)
      .executeTakeFirstOrThrow();
  }

  /**
   * One earlier payment of a pledge, if there is any. A payment that was refunded or charged back
   * since still counts: the plan's next payment is not its first.
   */
  public findEarlierGiftOfPledge(
    trx: Transaction<Models>,
    tenantId: string,
    pledgeId: string,
  ): Promise<Pick<Selectable<Models['donations']>, 'id'> | undefined> {
    return trx
      .selectFrom('donations')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('pledge_id', '=', pledgeId)
      .where('status', '!=', 'pending')
      .limit(1)
      .executeTakeFirst();
  }

  /**
   * Insert a gift. Returns undefined when a row with the same `stripe_session_id` already exists.
   * Waits for a concurrent insert of the same id to commit or roll back before deciding.
   */
  public async insertUnlessSessionRecorded(
    trx: Transaction<Models>,
    row: Insertable<Models['donations']>,
  ): Promise<Selectable<Models['donations']> | undefined> {
    return (await trx
      .insertInto('donations')
      .values(row)
      .onConflict((oc) => oc.column('stripe_session_id').doNothing())
      .returningAll()
      .executeTakeFirst()) as Selectable<Models['donations']> | undefined;
  }

  /** Set a gift's status and its `refunded_at` (a time for a reversal, null to clear it). */
  public async setStatusAndRefundedAt(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string; status: string; refunded_at: Date | null },
  ): Promise<void> {
    await trx
      .updateTable('donations')
      .set({ status: input.status, refunded_at: input.refunded_at, updated_at: new Date() })
      .where('id', '=', input.id)
      .where('tenant_id', '=', input.tenant_id)
      .execute();
  }

  /** Read one gift and lock its row until the transaction ends. Throws if absent. */
  public lockDonationById(
    trx: Transaction<Models>,
    tenantId: string,
    donationId: string,
  ): Promise<Selectable<Models['donations']>> {
    return trx
      .selectFrom('donations')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', donationId)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  /** Read the status and kept amount of these gifts and lock their rows until the transaction ends. */
  public lockStatusAndKeptAmount(
    trx: Transaction<Models>,
    tenantId: string,
    donationIds: string[],
  ): Promise<Pick<Selectable<Models['donations']>, 'id' | 'status' | 'kept_amount'>[]> {
    return trx
      .selectFrom('donations')
      .select(['id', 'status', 'kept_amount'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', donationIds)
      .forUpdate()
      .execute();
  }

  /**
   * Store what the donor has back of a gift that is kept in part or in full. A gift that stands
   * again ('succeeded') loses the time of its reversal; an open chargeback keeps it.
   */
  public async setReturnedAmount(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string; status: 'succeeded' | 'disputed'; refunded_amount: number },
  ): Promise<void> {
    await trx
      .updateTable('donations')
      .set({
        status: input.status,
        refunded_amount: input.refunded_amount,
        ...(input.status === 'succeeded' ? { refunded_at: null } : {}),
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** What the donor has back of a gift now, by the history of its returns. */
  public async sumReturns(trx: Transaction<Models>, tenantId: string, donationId: string): Promise<number> {
    const row = await trx
      .selectFrom('donation_returns')
      .select(({ fn }) => fn.sum<string>('amount').as('total'))
      .where('tenant_id', '=', tenantId)
      .where('donation_id', '=', donationId)
      .executeTakeFirst();
    return Number(row?.total ?? 0);
  }

  /**
   * Add what changed to the history of returns, so that it ends at `totalCents`. Nothing is added when it
   * already does, such as when a chargeback that was entered at its opening is lost. Call it with the
   * gift's row locked.
   *
   * `at` is when the money moved: the time of the Stripe event, which can be handled hours or days
   * later (a retry, an operator's re-queue). The accounting journal files the return by this date.
   * Without it the return is dated now.
   */
  public async recordReturnsUpTo(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      donation_id: string;
      totalCents: number;
      kind: 'refund' | 'chargeback';
      at?: Date;
    },
  ): Promise<void> {
    const { totalCents, at, ...row } = input;
    const amount = totalCents - (await this.sumReturns(trx, input.tenant_id, input.donation_id));
    if (amount === 0) return;
    await trx
      .insertInto('donation_returns')
      .values({ ...row, amount, ...(at ? { created_at: at } : {}) })
      .execute();
  }

  public async setLostDisputes(
    trx: Transaction<Models>,
    tenantId: string,
    donationId: string,
    lostDisputes: Record<string, number>,
  ): Promise<void> {
    await trx
      .updateTable('donations')
      .set({ lost_disputes: JSON.stringify(lostDisputes), updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', donationId)
      .execute();
  }
}
