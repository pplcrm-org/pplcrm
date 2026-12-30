import { z } from 'zod';

/**
 * How dates are written in a QuickBooks file. QuickBooks asks for the format during the import. The
 * values are also valid patterns of Postgres `to_char`, which writes them.
 */
export const QUICKBOOKS_DATE_FORMATS = ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'] as const;

const ACCOUNT_NAME_MAX_LENGTH = 200;

const accountName = z.string().trim().min(1, 'Enter an account name').max(ACCOUNT_NAME_MAX_LENGTH);
const calendarDay = z.iso.date('Choose a date');

/** The accounts and dates of a QuickBooks journal of donations. Accounts are named as in QuickBooks. */
export const quickBooksExportSettings = z
  .object({
    /** First and last day of the journal, both included. */
    from: calendarDay,
    to: calendarDay,
    dateFormat: z.enum(QUICKBOOKS_DATE_FORMATS),
    /** Where card gifts arrive before Stripe pays them out. */
    cardAccount: accountName,
    /** Where cash, checks and bank transfers arrive. */
    otherAccount: accountName,
    incomeAccount: accountName,
    /** Set to include Stripe's fees and payouts. They show the bank side, so only admins may ask. */
    stripe: z.object({ feeAccount: accountName, bankAccount: accountName }).optional(),
  })
  .refine((settings) => settings.from <= settings.to, {
    message: 'The first day must not be after the last day',
    path: ['to'],
  });

export type QuickBooksExportSettings = z.infer<typeof quickBooksExportSettings>;
export type QuickBooksDateFormat = QuickBooksExportSettings['dateFormat'];
