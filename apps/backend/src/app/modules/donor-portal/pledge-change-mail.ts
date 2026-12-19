import { formatMoney, toWorkspaceCurrency } from '@common';

import { html, type TrustedHtml } from '../../lib/html-escape';

/** What the donor changed on their own monthly gift. */
export type PledgeChange =
  | { kind: 'amount'; oldAmountCents: number; newAmountCents: number }
  | { kind: 'card'; amountCents: number }
  | { kind: 'cancelled'; amountCents: number };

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
        sentence: `The card for your monthly gift of ${money(change.amountCents)} to ${orgName} was changed. Your next payment will use the new card.`,
      };
    case 'cancelled':
      return {
        subject: `Your monthly gift to ${orgName} was cancelled`,
        sentence: `Your monthly gift of ${money(change.amountCents)} to ${orgName} was cancelled. You will not be charged again.`,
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
}): { subject: string; text: string; html: TrustedHtml } {
  const { subject, sentence } = describe(input.change, input.orgName, input.currency);
  const greeting = `Hi ${input.firstName || 'there'},`;
  const where = input.contacts.length > 0 ? ` at ${input.contacts.join(' or ')}` : '';
  const notYou = `This change was made from your private giving page. If you did not make it, contact ${input.orgName}${where}.`;
  return {
    subject,
    text: `${greeting}\n\n${sentence}\n\n${notYou}`,
    html: html`<p>${greeting}</p>
      <p>${sentence}</p>
      <p>${notYou}</p>`,
  };
}
