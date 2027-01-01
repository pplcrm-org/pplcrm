import { createHash } from 'crypto';
import type Stripe from 'stripe';

import type { QuickBooksExportSettings } from '../../../../../../libs/common/src';
import { OutsideServiceError } from '../../lib/jobs/job-errors';
import { isTemporaryStripeFailure } from '../../lib/stripe-errors';
import { torontoDateString } from '../../lib/pdf/pdf-common';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { logger } from '../../logger';
import { torontoDateRange } from '../../lib/donation-time';
import { getStripeAccountIds, isAccountAccessLost } from './stripe-connect';

/**
 * The part of a QuickBooks journal that only Stripe knows: what it took in fees and what it paid out to
 * the bank. Read from the balance history of the workspace's own Stripe account when an export runs, so
 * past periods are complete too and nothing has to be stored.
 *
 * Gifts, refunds and disputed amounts are in the same history, and are left out here: the journal has
 * them from the donations (`DonationsRepo.quickBooksJournal`). pplCRM is the only one that charges cards
 * on these accounts, so every charge is a gift.
 */

/** One line of the file, by its headings (`QUICKBOOKS_JOURNAL_COLUMNS` of the exports). */
export type JournalRow = Record<
  'Journal No' | 'Journal Date' | 'Account Name' | 'Debits' | 'Credits' | 'Description' | 'Currency',
  string | null
>;
type StripeAccounts = NonNullable<QuickBooksExportSettings['stripe']>;
type DateFormat = QuickBooksExportSettings['dateFormat'];

const STRIPE_PAGE_SIZE = 100;
const CENTS = 100;
const MS_PER_SECOND = 1000;
/** QuickBooks takes at most 21 characters in a journal number, fewer than a Stripe id has. */
const NUMBER_HASH_LENGTH = 12;

const PAYOUT_TYPES: ReadonlySet<string> = new Set(['payout', 'payout_cancel', 'payout_failure']);
/** Transactions whose whole amount is a fee, or a fee that was returned. */
const FEE_TYPES: ReadonlySet<string> = new Set(['stripe_fee', 'stripe_fx_fee', 'tax_fee', 'application_fee_refund']);
const FEE_CATEGORIES: ReadonlySet<string> = new Set(['fee', 'platform_earning_refund']);
/** Money of gifts. The journal has it from the donations. */
const GIFT_TYPES: ReadonlySet<string> = new Set([
  'charge',
  'payment',
  'refund',
  'payment_refund',
  'refund_failure',
  'payment_failure_refund',
  'payment_reversal',
]);
const GIFT_CATEGORIES: ReadonlySet<string> = new Set(['charge', 'refund', 'dispute', 'dispute_reversal']);

const FEE_NAMES: Readonly<Record<string, string>> = {
  application_fee: 'pplCRM',
  stripe_fee: 'Stripe',
  payment_method_passthrough_fee: 'Stripe',
  tax: 'tax',
  withheld_tax: 'withheld tax',
};

interface JournalEntry {
  number: string;
  /** What leaves the card account. Negative when it comes back. */
  cents: number;
  /** The account on the other side. */
  account: string;
  description: string;
}

function money(cents: number): string {
  return (Math.abs(cents) / CENTS).toFixed(2);
}

function journalNumber(prefix: 'F' | 'P', transactionId: string): string {
  return `${prefix}-${createHash('sha256').update(transactionId).digest('hex').slice(0, NUMBER_HASH_LENGTH)}`;
}

function formatDay(date: Date, format: DateFormat): string {
  const [year = '', month = '', day = ''] = torontoDateString(date).split('-');
  return format.replace('YYYY', year).replace('MM', month).replace('DD', day);
}

function sourceId(transaction: Stripe.BalanceTransaction): string {
  const { source } = transaction;
  return (typeof source === 'string' ? source : source?.id) ?? transaction.id;
}

/** "Stripe 3.20, pplCRM 1.00" */
function feeParts(transaction: Stripe.BalanceTransaction): string {
  return transaction.fee_details
    .map(({ type, amount }) => `${FEE_NAMES[type] ?? type} ${amount < 0 ? '-' : ''}${money(amount)}`)
    .join(', ');
}

/** The entries of one transaction. A payout or a chargeback can carry a fee of its own. */
function entriesOf(transaction: Stripe.BalanceTransaction, accounts: StripeAccounts): JournalEntry[] {
  const { id, type, amount, fee, reporting_category: category } = transaction;
  const entries: JournalEntry[] = [];
  let fees = fee;
  let feeText = `Fees on ${sourceId(transaction)}`;
  const parts = feeParts(transaction);
  if (parts) feeText += ` (${parts})`;

  if (PAYOUT_TYPES.has(type)) {
    entries.push({
      number: journalNumber('P', id),
      cents: -amount,
      account: accounts.bankAccount,
      description: `${amount > 0 ? 'Returned Stripe payout' : 'Stripe payout'} ${sourceId(transaction)}`,
    });
  } else if (FEE_TYPES.has(type) || FEE_CATEGORIES.has(category)) {
    fees -= amount;
    feeText = `${transaction.description ?? (amount > 0 ? 'Fee returned' : 'Stripe fee')} (${sourceId(transaction)})`;
  }
  if (fees !== 0) {
    entries.push({ number: journalNumber('F', id), cents: fees, account: accounts.feeAccount, description: feeText });
  }
  return entries;
}

function isKnown({ type, reporting_category: category }: Stripe.BalanceTransaction): boolean {
  return (
    PAYOUT_TYPES.has(type) ||
    FEE_TYPES.has(type) ||
    FEE_CATEGORIES.has(category) ||
    GIFT_TYPES.has(type) ||
    GIFT_CATEGORIES.has(category)
  );
}

async function readTransactions(
  tenantId: string,
  account: { id: string; current: boolean },
  created: { gte: number; lt: number },
): Promise<Stripe.BalanceTransaction[]> {
  const transactions: Stripe.BalanceTransaction[] = [];
  try {
    const pages = getStripe().balanceTransactions.list(
      { created, limit: STRIPE_PAGE_SIZE },
      { stripeAccount: account.id },
    );
    for await (const transaction of pages) transactions.push(transaction);
  } catch (err) {
    // An account the workspace left can be closed for good. It must not stop every later export.
    if (!account.current && isAccountAccessLost(err)) {
      logger.warn({ err, tenantId, accountId: account.id }, 'A former Stripe account can no longer be read');
      return [];
    }
    if (isTemporaryStripeFailure(err)) {
      throw new OutsideServiceError(`Stripe did not return the balance history of tenant ${tenantId}`);
    }
    throw err;
  }
  // Stripe lists the newest first.
  return transactions.reverse();
}

/** Two journal lines for each fee and payout of the period, oldest first in each Stripe account. */
export async function stripeJournalRows(tenantId: string, settings: QuickBooksExportSettings): Promise<JournalRow[]> {
  const accounts = settings.stripe;
  if (!accounts || isMockMode) return [];
  const { start, endExclusive } = torontoDateRange(settings.from, settings.to);
  if (!endExclusive) return [];
  const created = { gte: start.getTime() / MS_PER_SECOND, lt: endExclusive.getTime() / MS_PER_SECOND };

  const rows: JournalRow[] = [];
  const leftOut = new Map<string, number>();
  for (const account of await getStripeAccountIds(tenantId)) {
    for (const transaction of await readTransactions(tenantId, account, created)) {
      if (!isKnown(transaction)) leftOut.set(transaction.type, (leftOut.get(transaction.type) ?? 0) + 1);
      for (const { number, cents, account: otherAccount, description } of entriesOf(transaction, accounts)) {
        const shared = {
          'Journal No': number,
          'Journal Date': formatDay(new Date(transaction.created * MS_PER_SECOND), settings.dateFormat),
          Description: description,
          Currency: transaction.currency.toUpperCase(),
        };
        const amount = money(cents);
        const [debits, credits] = cents > 0 ? [amount, null] : [null, amount];
        rows.push({ ...shared, 'Account Name': otherAccount, Debits: debits, Credits: credits });
        rows.push({ ...shared, 'Account Name': settings.cardAccount, Debits: credits, Credits: debits });
      }
    }
  }
  if (leftOut.size > 0) {
    logger.warn({ tenantId, leftOut: Object.fromEntries(leftOut) }, 'Stripe transactions left out of a journal');
  }
  return rows;
}
