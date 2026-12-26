import { formatMoney, toWorkspaceCurrency } from '@common';

import type { EmailContent } from '../../lib/mail/email-content';
import { monthlyGiftChangedEmail } from '../../lib/mail/messages/supporter';

/** What the donor changed on their own monthly gift. */
export type PledgeChange =
  | { kind: 'amount'; oldAmountCents: number; newAmountCents: number }
  /** `paymentsStopped`: Stripe gave up charging this gift, and a new card does not make it start again. */
  | { kind: 'card'; amountCents: number; paymentsStopped: boolean }
  | { kind: 'cancelled'; amountCents: number };

const PAYMENTS_STOPPED =
  "Payments for this gift have stopped, and this change doesn't start them again. To keep giving, cancel this monthly gift on your giving page and start a new one.";

export function formatPledgeAmount(cents: number, currency: string): string {
  return formatMoney(cents, toWorkspaceCurrency(currency));
}

function describe(change: PledgeChange, orgName: string, currency: string): { subject: string; sentence: string } {
  const money = (cents: number): string => formatPledgeAmount(cents, currency);
  switch (change.kind) {
    case 'amount':
      return {
        subject: `Your monthly gift to ${orgName} was changed`,
        sentence: `Your monthly gift to ${orgName} was changed from ${money(change.oldAmountCents)} to ${money(change.newAmountCents)}. The new amount applies from your next payment.`,
      };
    case 'card':
      return {
        subject: `The card for your monthly gift to ${orgName} was changed`,
        sentence: `The card for your monthly gift of ${money(change.amountCents)} to ${orgName} was changed. ${change.paymentsStopped ? PAYMENTS_STOPPED : 'Your next payment will use the new card.'}`,
      };
    case 'cancelled':
      return {
        subject: `Your monthly gift to ${orgName} was cancelled`,
        sentence: `Your monthly gift of ${money(change.amountCents)} to ${orgName} was cancelled. You won't be charged again.`,
      };
    default: {
      const _exhaustive: never = change;
      return _exhaustive;
    }
  }
}

/** The email a donor gets after their monthly gift changed through their private giving page. */
export function pledgeChangeMail(input: {
  orgName: string;
  firstName: string | null;
  /** The organization's email address and phone number, whichever are on file. */
  contacts: string[];
  currency: string;
  change: PledgeChange;
}): EmailContent {
  const { subject, sentence } = describe(input.change, input.orgName, input.currency);
  const where = input.contacts.length > 0 ? ` at ${input.contacts.join(' or ')}` : '';
  return monthlyGiftChangedEmail({
    subject,
    firstName: input.firstName,
    paragraphs: [sentence],
    notYou: `The change was made on your private giving page. If it wasn't you, contact ${input.orgName}${where}.`,
  });
}
