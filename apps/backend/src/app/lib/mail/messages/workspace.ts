import { env } from '../../../../env';
import { amounts, button, composeEmail, details, list, note, type EmailContent } from '../email-content';

/** Email to the owners and admins about the workspace itself: its plan, its payments, and closing it. */

const billingUrl = (): string => `${env.appUrl}/workspace/billing`;

const count = (n: number): string => n.toLocaleString('en-US');

const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

const upTo = (n: number): string => (Number.isFinite(n) ? `Up to ${count(n)}` : 'Unlimited');

// ── Closing, pausing ──────────────────────────────────────────────────────────

export function workspaceDeletionScheduledEmail(input: {
  firstName: string | null;
  when: string;
  graceDays: number;
  cancelUrl: string;
}): EmailContent {
  return composeEmail({
    subject: `Your pplCRM workspace will be deleted in ${input.graceDays} days`,
    heading: 'Your workspace will be deleted',
    greet: input.firstName,
    body: [
      `As you asked, we'll delete your workspace and everything in it on ${input.when}. That includes your contacts, emails, newsletters and donations.`,
      'Changed your mind? You can stop this until then.',
      button('Keep my workspace', input.cancelUrl),
      "Nobody can use the workspace while it's waiting to be deleted. If you have a paid plan, we've stopped its invoices. They start again if you keep the workspace.",
      note("Once it's deleted, we can't get any of it back."),
    ],
  });
}

export function workspaceKeptEmail(input: { firstName: string | null }): EmailContent {
  return composeEmail({
    subject: "Your pplCRM workspace won't be deleted",
    heading: 'Your workspace is staying',
    greet: input.firstName,
    body: [
      'The deletion of your workspace was cancelled, and all your data is still there. If you have a paid plan, its invoices start again.',
      button('Sign in', `${env.appUrl}/signin`),
    ],
  });
}

export function workspaceDeletedEmail(input: { firstName: string | null }): EmailContent {
  return composeEmail({
    subject: 'Your pplCRM workspace has been deleted',
    heading: 'Your workspace has been deleted',
    greet: input.firstName,
    body: [
      "As you asked, we've deleted your workspace and everything in it. You won't be billed again.",
      "Thank you for giving pplCRM a try. If something about it didn't work for you, reply and tell us. We read every answer.",
    ],
  });
}

export function workspacePausedEmail(input: { firstName: string | null }): EmailContent {
  return composeEmail({
    subject: 'Your pplCRM workspace is paused',
    heading: 'Your workspace is paused',
    greet: input.firstName,
    body: [
      "As you asked, we've paused your workspace. Your data is safe and you won't be billed while it's paused.",
      'To start again, sign in and choose to resume.',
      button('Sign in', `${env.appUrl}/signin`),
    ],
  });
}

export function workspaceResumedEmail(input: { firstName: string | null }): EmailContent {
  return composeEmail({
    subject: 'Your pplCRM workspace is open again',
    heading: 'Your workspace is open again',
    greet: input.firstName,
    body: [
      'Your workspace is no longer paused, and your team can sign in again. If you have a paid plan, its invoices start again too.',
      button('Open pplCRM', env.appUrl),
    ],
  });
}

// ── Payments and plans ────────────────────────────────────────────────────────

const dollars = (cents: number): string =>
  `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function receiptEmail(input: {
  firstName: string | null;
  lines: { description: string; amountCents: number }[];
  taxCents: number;
  totalCents: number;
  invoiceUrl: string | null;
}): EmailContent {
  const total = dollars(input.totalCents);
  return composeEmail({
    subject: `Your pplCRM receipt for ${total}`,
    heading: 'Thanks for your payment',
    greet: input.firstName,
    body: [
      `We received your payment of ${total} for pplCRM.`,
      amounts([
        ...input.lines.map((line) => [line.description, dollars(line.amountCents)] as const),
        ...(input.taxCents > 0 ? [['Tax', dollars(input.taxCents)] as const] : []),
        ['Total paid', total],
      ]),
      input.invoiceUrl ? button('View invoice', input.invoiceUrl) : null,
    ],
  });
}

export function paymentFailedEmail(input: { firstName: string | null; amountCents: number }): EmailContent {
  return composeEmail({
    subject: "Your pplCRM payment didn't go through",
    heading: "Your payment didn't go through",
    greet: input.firstName,
    body: [
      `We couldn't charge your card ${dollars(input.amountCents)} for your pplCRM plan. This often happens when a card has expired or been replaced.`,
      button('Update payment method', billingUrl()),
      "Newsletters and automation emails are on hold until the payment goes through. Everything else still works. If we can't collect it, your workspace will move to the Free plan.",
    ],
  });
}

/** The same words whichever plan the workspace moved down to. */
const inboxClosed = (deletedOn: string): string =>
  `The shared inbox is closed. We'll delete the email synced from your mailbox on ${deletedOn}, and it can't be recovered after that. Upgrade before then to keep it.`;

export function planChangedEmail(input: {
  firstName: string | null;
  planName: string;
  price: string;
  subscribers: number;
  seats: number;
  emails: number;
  /** The day synced mail is deleted, when the new plan has no shared inbox. */
  inboxDeletedOn: string | null;
  /** "[MOCK] " where Stripe is not connected. */
  prefix: string;
}): EmailContent {
  return composeEmail({
    subject: `${input.prefix}You're on the ${input.planName} plan`,
    heading: `You're on the ${input.planName} plan`,
    greet: input.firstName,
    body: [
      `Your workspace is now on the ${input.planName} plan. Here's what it includes.`,
      details([
        ['Price', input.price],
        ['Email subscribers', upTo(input.subscribers)],
        ['Team members', upTo(input.seats)],
        ['Emails a month', upTo(input.emails)],
      ]),
      input.inboxDeletedOn !== null && inboxClosed(input.inboxDeletedOn),
      button('View your plan', billingUrl()),
    ],
  });
}

export function campaignAddonEndedEmail(input: {
  firstName: string | null;
  /** The last payment failed, as opposed to an add-on that somebody removed. */
  unpaid: boolean;
  /** What the users beyond the plan's seats now cost, e.g. "3 users at $60 a month". */
  seatCharge: string | null;
  /** Staff seats of the plan without the add-on. */
  seats: number | null;
  /** The plan has no boundary maps of its own, so they stop with the add-on. */
  boundaryMapsEnd: boolean;
}): EmailContent {
  return composeEmail({
    subject: 'Your Campaign add-on has ended',
    heading: 'Your Campaign add-on has ended',
    greet: input.firstName,
    body: [
      input.unpaid
        ? "We couldn't collect the payment for your Campaign add-on, so it has ended. Your plan hasn't changed."
        : "Your last month of the Campaign add-on is over, and we won't charge you for it again. Your plan hasn't changed.",
      'Canvassing, deliveries and the volunteer app are off. Everything your team collected is still there, and you can view and export it.',
      input.boundaryMapsEnd &&
        'New addresses are no longer matched to ridings, wards and districts. Your boundary maps, and the areas already found, stay.',
      input.seats !== null &&
        input.seatCharge !== null &&
        `Your plan includes ${plural(input.seats, 'user')}. You have more than that, so we now charge for ${input.seatCharge}. To pay less, deactivate users who no longer need access.`,
      'You can add it again at any time.',
      button('Open billing', billingUrl()),
    ],
  });
}

export function extraSeatsEmail(input: { firstName: string | null; users: number; price: string }): EmailContent {
  return composeEmail({
    subject: `Your plan now includes ${plural(input.users, 'extra user')}`,
    heading: `You're now paying for ${plural(input.users, 'extra user')}`,
    greet: input.firstName,
    body: [
      `You have more users than your plan includes. The extra ones cost ${input.price}, and we've charged you for the rest of this billing period.`,
      'If you deactivate users who no longer need access, your price goes down at your next renewal.',
      button('View your plan', billingUrl()),
    ],
  });
}

export interface MovedToFreeInput {
  firstName: string | null;
  /** Stripe gave up collecting the payment, as opposed to a subscription that was cancelled. */
  unpaid: boolean;
  /** Set when the list is too large for Free to send to. */
  overCap: { subscribers: number; cap: number } | null;
  /** Set when the workspace has more users than Free includes, so only owners can sign in. */
  tooManyUsers: { users: number; toRemove: number } | null;
  /** The day synced mail is deleted, or null when there is none. */
  inboxDeletedOn: string | null;
  publishedForms: number;
  /** Published events, and volunteer shifts, that have not ended. */
  openEvents: number;
  openShifts: number;
  apiKeys: number;
  activeAutomations: number;
  /** Maps of ridings, wards and districts that the workspace has. */
  boundaryMaps: number;
  /** The workspace had the Campaign add-on, which ended with its plan. */
  campaignAddonEnded: boolean;
  prefix: string;
}

/**
 * The Stripe portal gives no warning before a cancellation, so this email is where people learn what
 * stopped and what they will lose (decision 2026-08-01).
 */
export function movedToFreeEmail(input: MovedToFreeInput): EmailContent {
  const { overCap, inboxDeletedOn, tooManyUsers } = input;
  const changes = [
    tooManyUsers &&
      `Only owners can sign in. You have ${plural(tooManyUsers.users, 'user')}, including pending invitations, and the Free plan allows ${count(tooManyUsers.users - tooManyUsers.toRemove)}. To let everyone else sign in, restore your paid plan. Or deactivate or delete ${plural(tooManyUsers.toRemove, 'user')}, and those who remain can sign in.`,
    inboxDeletedOn && inboxClosed(inboxDeletedOn),
    overCap &&
      `You can't send newsletters yet. You have ${count(overCap.subscribers)} email subscribers and the Free plan allows ${count(overCap.cap)}. To send again, upgrade or shorten your list.`,
    input.campaignAddonEnded &&
      'The Campaign add-on ended with your plan. Canvassing, deliveries and the volunteer app are off, and what your team collected is still there.',
    input.publishedForms > 0 && `${plural(input.publishedForms, 'published form')} stopped accepting responses.`,
    input.openEvents > 0 && `${plural(input.openEvents, 'published event')} stopped taking registrations.`,
    input.openShifts > 0 && `${plural(input.openShifts, 'upcoming volunteer shift')} stopped taking sign-ups.`,
    input.activeAutomations > 0 && `${plural(input.activeAutomations, 'automation')} stopped running.`,
    input.apiKeys > 0 &&
      `${plural(input.apiKeys, 'API key')} stopped working, along with anything connected through ${input.apiKeys === 1 ? 'it' : 'them'}.`,
    input.boundaryMaps > 0 &&
      `New addresses are not matched to your ${plural(input.boundaryMaps, 'boundary map')}. The areas already found stay.`,
  ].filter((change): change is string => typeof change === 'string');

  return composeEmail({
    subject: `${input.prefix}Your workspace is now on the Free plan`,
    heading: 'Your workspace is now on the Free plan',
    greet: input.firstName,
    body: [
      input.unpaid
        ? "We tried several times and couldn't collect your last payment, so your workspace has moved to the Free plan."
        : 'Your paid plan has ended, so your workspace has moved to the Free plan.',
      changes.length > 0 && "Here's what changed:",
      changes.length > 0 && list(changes),
      'Your contacts, households, newsletters and reports are all still there.',
      input.unpaid
        ? 'To get your paid plan back, open Invoices & payment method on the billing page and pay the latest invoice.'
        : 'You can go back to a paid plan at any time.',
      button('Open billing', billingUrl()),
    ],
  });
}

// ── Limits ────────────────────────────────────────────────────────────────────

export type LimitedResource = 'contacts' | 'subscribers' | 'seats' | 'emails' | 'storage';

const amountOf = (resource: LimitedResource, n: number): string => {
  switch (resource) {
    case 'contacts':
      return plural(n, 'contact');
    case 'subscribers':
      return plural(n, 'email subscriber');
    case 'seats':
      return plural(n, 'team member');
    case 'emails':
      return `${plural(n, 'email')} this month`;
    case 'storage':
      return `${count(n)} GB of file storage`;
    default: {
      const _exhaustive: never = resource;
      return _exhaustive;
    }
  }
};

const usedSoFar = (resource: LimitedResource, n: number): string => {
  switch (resource) {
    case 'contacts':
    case 'subscribers':
    case 'seats':
      return `you have ${count(n)}`;
    case 'emails':
      return `you've sent ${count(n)}`;
    case 'storage':
      return `you're using ${count(n)} GB`;
    default: {
      const _exhaustive: never = resource;
      return _exhaustive;
    }
  }
};

/** What the reader will run into, in the terms of the page where it happens. */
function limitEffect(resource: LimitedResource, reached: boolean, paidPlan: boolean): string {
  switch (resource) {
    case 'contacts':
      return reached
        ? "To add more people, upgrade or delete some you no longer need. Everyone you've added stays on file."
        : "Once you reach it, you'll need to upgrade or delete some before you can add more people.";
    case 'subscribers':
      if (paidPlan)
        return 'The price of your plan depends on the size of your list, so growing past this can raise it.';
      return "If your list grows past that, you can't send newsletters until you upgrade or shorten it.";
    case 'seats':
      return reached
        ? "To invite someone else, upgrade or deactivate a user who's left."
        : "Once they're all taken, you'll need to upgrade before you can invite anyone else.";
    case 'emails':
      return reached
        ? "You can't send another newsletter until your allowance renews or you upgrade."
        : 'If you have a newsletter planned, check that it fits in what you have left.';
    case 'storage':
      return reached
        ? "You can't upload more files until you delete some or upgrade."
        : "Once it's full, you'll need to delete some files or upgrade before you can upload more.";
    default: {
      const _exhaustive: never = resource;
      return _exhaustive;
    }
  }
}

export function planLimitEmail(input: {
  firstName: string | null;
  resource: LimitedResource;
  current: number;
  limit: number;
  planName: string;
  paidPlan: boolean;
  reached: boolean;
}): EmailContent {
  const { resource, reached } = input;
  const limit = amountOf(resource, input.limit);
  return composeEmail({
    subject: reached ? `You've reached your limit of ${limit}` : `You're close to your limit of ${limit}`,
    heading: reached ? "You've reached a plan limit" : "You're close to a plan limit",
    greet: input.firstName,
    body: [
      `Your ${input.planName} plan includes ${limit}, and ${usedSoFar(resource, input.current)}.`,
      limitEffect(resource, reached, input.paidPlan),
      button('Compare plans', billingUrl()),
    ],
  });
}

export function priceStepEmail(input: {
  firstName: string | null;
  planName: string;
  price: string;
  subscriberCap: number;
  period: 'month' | 'year';
}): EmailContent {
  return composeEmail({
    subject: `Your list has grown, and your pplCRM price is now ${input.price}`,
    heading: `Your price is now ${input.price}`,
    greet: input.firstName,
    body: [
      `Your list has outgrown the size you were paying for, so your ${input.planName} plan has moved up to cover ${count(input.subscriberCap)} email subscribers.`,
      `We've charged you the difference for the rest of this ${input.period}. You can also send more emails each month, starting now.`,
      button('View your plan', billingUrl()),
      note('If your list gets smaller, your price goes down at your next renewal.'),
    ],
  });
}

export function outgrownPlanEmail(input: {
  firstName: string | null;
  planName: string;
  subscribers: number;
  cap: number;
}): EmailContent {
  return composeEmail({
    subject: `Your list has outgrown the ${input.planName} plan`,
    heading: `Your list has outgrown the ${input.planName} plan`,
    greet: input.firstName,
    body: [
      `You now have ${count(input.subscribers)} email subscribers. The largest size of the ${input.planName} plan covers ${count(input.cap)}.`,
      "You're paying for that largest size, and we won't charge you more for now. Reply to this email and we'll help you find a plan that fits, or choose a bigger one yourself.",
      button('Compare plans', billingUrl()),
    ],
  });
}
