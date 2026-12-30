import { env } from '../../../../env';
import type { TrustedHtml } from '../../html-escape';
import { button, composeEmail, details, list, note, quote, type EmailContent } from '../email-content';

/** Email to the people who work in a workspace, about something that needs them. */

const count = (n: number): string => n.toLocaleString('en-US');

const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

/** A colleague's name, when we have one. */
type Author = string | null | undefined;

const colleague = (name: Author): string => name?.trim() || 'Someone on your team';

// ── Assignments and mentions ──────────────────────────────────────────────────

/** Names listed in an email about several tasks; the rest are only counted. */
const LISTED_TASKS = 10;

export function taskAssignedEmail(input: {
  firstName: string | null;
  assignedBy: Author;
  task: { id: string; name: string };
  /** The description, cleaned. Null when the task has none. */
  description: { text: string; html: TrustedHtml } | null;
}): EmailContent {
  return composeEmail({
    subject: `New task: ${input.task.name}`,
    heading: input.task.name,
    greet: input.firstName,
    body: [
      `${colleague(input.assignedBy)} assigned this task to you.`,
      input.description && quote(input.description.text, input.description.html),
      button('Open task', `${env.appUrl}/tasks/${input.task.id}`),
    ],
  });
}

export function tasksAssignedEmail(input: {
  firstName: string | null;
  assignedBy: Author;
  tasks: { id: string; name: string }[];
}): EmailContent {
  const { tasks } = input;
  const listed = tasks.slice(0, LISTED_TASKS);
  const more = tasks.length - listed.length;
  return composeEmail({
    subject: `${count(tasks.length)} new tasks for you`,
    heading: `${count(tasks.length)} new tasks for you`,
    greet: input.firstName,
    body: [
      `${colleague(input.assignedBy)} assigned these tasks to you:`,
      list([
        ...listed.map((task) => ({ label: task.name, url: `${env.appUrl}/tasks/${task.id}` })),
        ...(more > 0 ? [`and ${count(more)} more`] : []),
      ]),
      button('Open your tasks', `${env.appUrl}/tasks`),
    ],
  });
}

export function tasksDueEmail(input: {
  firstName: string | null;
  tasks: { id: string; name: string; due: string | null }[];
}): EmailContent {
  const { tasks } = input;
  const title = `You have ${plural(tasks.length, 'task')} due or overdue`;
  return composeEmail({
    subject: title,
    heading: title,
    preheader: tasks.map((task) => task.name).join(', '),
    greet: input.firstName,
    body: [
      tasks.length === 1 ? 'This one needs your attention:' : 'These need your attention, oldest first:',
      list(
        tasks.map((task) => ({
          label: task.name,
          url: `${env.appUrl}/tasks/${task.id}`,
          ...(task.due ? { detail: `due ${task.due}` } : {}),
        })),
      ),
      note("Finished with one? Mark it done and it won't be in tomorrow's email."),
    ],
  });
}

export function contactAssignedEmail(input: {
  firstName: string | null;
  assignedBy: Author;
  person: { id: string; name: string; email: string | null; phone: string | null };
}): EmailContent {
  const { person } = input;
  return composeEmail({
    subject: `${person.name} is now your contact`,
    heading: person.name,
    greet: input.firstName,
    body: [
      `${colleague(input.assignedBy)} assigned ${person.name} to you.`,
      details([
        ['Email', person.email],
        ['Phone', person.phone],
      ]),
      button('Open contact', `${env.appUrl}/people/${person.id}`),
    ],
  });
}

export function emailsAssignedEmail(input: {
  firstName: string | null;
  assignedBy: Author;
  /** The subject of the email, when there is only one. */
  emailSubject: string | null;
  count: number;
  url: string;
}): EmailContent {
  const by = colleague(input.assignedBy);
  const one = input.emailSubject;
  return composeEmail({
    subject: one ? `Assigned to you: ${one}` : `${count(input.count)} emails assigned to you`,
    heading: one ?? `${count(input.count)} emails for you`,
    greet: input.firstName,
    body: [
      one
        ? `${by} assigned you this email in the shared inbox.`
        : `${by} assigned you ${count(input.count)} emails in the shared inbox.`,
      button(one ? 'Read and reply' : 'Open inbox', input.url),
    ],
  });
}

export function mentionedEmail(input: {
  firstName: string | null;
  author: Author;
  comment: string;
  url: string;
}): EmailContent {
  const author = colleague(input.author);
  return composeEmail({
    subject: `${author} mentioned you in a comment`,
    heading: `${author} mentioned you`,
    preheader: input.comment,
    greet: input.firstName,
    body: [`${author} wrote:`, quote(input.comment), button('View comment', input.url)],
  });
}

// ── Jobs that finished ────────────────────────────────────────────────────────

export function exportReadyEmail(input: {
  firstName: string | null;
  what: string;
  rows: number;
  fileName: string;
}): EmailContent {
  return composeEmail({
    subject: `Your export is ready: ${input.fileName}`,
    heading: 'Your export is ready',
    greet: input.firstName,
    body: [
      `Your export of ${input.what} is ready to download. It has ${plural(input.rows, 'row')}.`,
      button('Download from Exports', `${env.appUrl}/exports`),
    ],
  });
}

/** How many likely typos the import email spells out. */
const LISTED_TYPOS = 10;

export function importFinishedEmail(input: {
  firstName: string | null;
  fileName: string;
  added: number;
  skipped: number;
  failed: number;
  addresses: {
    checked: number;
    /** Addresses that newsletters will leave out from now on. */
    unusable: number;
    typos: { email: string; suggestedDomain: string }[];
    quality: 'none' | 'warn' | 'pause';
  } | null;
}): EmailContent {
  const { addresses } = input;
  const typos = addresses?.typos ?? [];
  const moreTypos = typos.length - LISTED_TYPOS;
  return composeEmail({
    subject: `Your import is finished: ${input.fileName}`,
    heading: 'Your import is finished',
    preheader: `${count(input.added)} added, ${count(input.skipped)} skipped, ${count(input.failed)} with problems.`,
    greet: input.firstName,
    body: [
      `We've finished importing ${input.fileName}.`,
      details([
        ['Added', count(input.added)],
        ['Skipped', input.skipped > 0 ? count(input.skipped) : null],
        ['Not added because of a problem', input.failed > 0 ? count(input.failed) : null],
      ]),
      addresses?.quality === 'pause' &&
        "We've paused sending for your workspace, because many of the email addresses in this file can't receive mail. Reply to this email and we'll look at it with you.",
      addresses?.quality === 'warn' &&
        "Many of the email addresses in this file can't receive mail. That often means a list was bought or is very old. Please import only people who agreed to hear from you.",
      addresses != null &&
        addresses.unusable > 0 &&
        `We checked ${plural(addresses.checked, 'email address', 'email addresses')} and found ${count(addresses.unusable)} that can't receive mail or ${addresses.unusable === 1 ? 'is a throwaway address' : 'are throwaway addresses'}. The contacts were kept, but newsletters and automated emails will skip those addresses.`,
      typos.length > 0 && 'These look like typing mistakes:',
      typos.length > 0 &&
        list([
          ...typos
            .slice(0, LISTED_TYPOS)
            .map((typo) => ({ label: typo.email, detail: `did you mean ${typo.suggestedDomain}?` })),
          ...(moreTypos > 0 ? [`and ${count(moreTypos)} more`] : []),
        ]),
      button(input.failed > 0 ? 'See what went wrong' : 'View import', `${env.appUrl}/imports`),
    ],
  });
}

export function statementsReadyEmail(input: {
  firstName: string | null;
  year: number;
  official: number;
  summaries: number;
  emailed: number;
  toPrint: number;
  failed: number;
}): EmailContent {
  const some = (n: number): string | null => (n > 0 ? count(n) : null);
  return composeEmail({
    subject: `Your ${input.year} giving statements are ready`,
    heading: `Your ${input.year} giving statements are ready`,
    preheader: `${count(input.emailed)} emailed to donors${input.toPrint > 0 ? `, ${count(input.toPrint)} to print` : ''}.`,
    greet: input.firstName,
    body: [
      "Here's how it went:",
      details([
        ['Official tax receipts', count(input.official)],
        ['Giving summaries', count(input.summaries)],
        ['Emailed to donors', count(input.emailed)],
        ['To print, because we have no email address', some(input.toPrint)],
        ["Couldn't be made", some(input.failed)],
      ]),
      button('Review statements', `${env.appUrl}/donations/receipts`),
    ],
  });
}

// ── The public did something ──────────────────────────────────────────────────

const fullName = (first: string | null | undefined, last: string | null | undefined): string =>
  [first, last]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');

export interface PublicPerson {
  firstName?: string | null;
  lastName?: string | null;
  email: string;
  phone?: string | null;
  notes?: string | null;
}

export function volunteerSignedUpEmail(input: { eventName: string; person: PublicPerson }): EmailContent {
  const { person } = input;
  const name = fullName(person.firstName, person.lastName);
  return composeEmail({
    subject: `${name || person.email} signed up for ${input.eventName}`,
    heading: 'New volunteer',
    body: [
      `${name || 'Someone'} signed up to volunteer for ${input.eventName}.`,
      details([
        ['Email', person.email],
        ['Phone', person.phone],
        ['Notes', person.notes],
      ]),
      button('Open shifts', `${env.appUrl}/shifts`),
    ],
  });
}

export function formResponseEmail(input: {
  firstName: string | null;
  formName: string;
  person: PublicPerson;
}): EmailContent {
  const { person } = input;
  const name = fullName(person.firstName, person.lastName);
  return composeEmail({
    subject: `${name || person.email} responded to ${input.formName}`,
    heading: 'New form response',
    greet: input.firstName,
    body: [
      `${name || 'Someone'} responded to your form "${input.formName}".`,
      details([
        ['Email', person.email],
        ['Notes', person.notes],
      ]),
      button('Open forms', `${env.appUrl}/forms`),
    ],
  });
}

export function pledgeCancelledEmail(input: { firstName: string | null; summary: string }): EmailContent {
  return composeEmail({
    subject: 'A donor cancelled their monthly gift',
    heading: 'A monthly gift was cancelled',
    greet: input.firstName,
    body: [input.summary, button('View monthly gifts', `${env.appUrl}/donations/pledges`)],
  });
}

export function pledgePaymentFailedEmail(input: { firstName: string | null; summary: string }): EmailContent {
  return composeEmail({
    subject: 'A monthly gift could not be collected',
    heading: 'A monthly gift could not be collected',
    greet: input.firstName,
    body: [input.summary, button('View monthly gifts', `${env.appUrl}/donations/pledges`)],
  });
}

export function volunteerWaitingEmail(input: { volunteerName: string; url: string }): EmailContent {
  return composeEmail({
    subject: `${input.volunteerName} is waiting for your approval`,
    heading: 'A volunteer is waiting',
    body: [
      `${input.volunteerName} opened their volunteer link and confirmed their contact details. They can start once you or another admin approves them.`,
      button('Review volunteer', input.url),
    ],
  });
}

/** `message` is also the text of the notice in the app. */
export function volunteerLinkLimitEmail(input: { title: string; message: string; url: string }): EmailContent {
  return composeEmail({
    subject: input.title,
    heading: input.title,
    body: [input.message, button('Open the link settings', input.url)],
  });
}

// ── Something stopped ─────────────────────────────────────────────────────────

export function mailboxDisconnectedEmail(input: {
  firstName: string | null;
  message: string;
  url: string;
}): EmailContent {
  return composeEmail({
    subject: 'New email has stopped arriving in pplCRM',
    heading: 'Reconnect your mailbox',
    greet: input.firstName,
    body: [
      input.message,
      button('Reconnect mailbox', input.url),
      'The email you already have in pplCRM is safe. When you reconnect, we bring in the last 48 hours. Anything older that you missed stays in your mailbox.',
    ],
  });
}

/** A newsletter, or all sending, was stopped. `url` is null when nobody can sign in. */
export function sendingStoppedEmail(input: {
  firstName: string | null;
  title: string;
  message: string;
  url: string | null;
}): EmailContent {
  return composeEmail({
    subject: input.title,
    heading: input.title,
    greet: input.firstName,
    body: [input.message, input.url ? button('Open newsletters', input.url) : null],
  });
}

export function scheduledNewsletterNotSentEmail(input: {
  firstName: string | null;
  name: string;
  reason: string;
  url: string;
}): EmailContent {
  return composeEmail({
    subject: `Not sent: ${input.name}`,
    heading: "Your newsletter wasn't sent",
    greet: input.firstName,
    body: [
      `"${input.name}" didn't go out at its scheduled time.`,
      input.reason,
      "Nobody received it, and it's back in your drafts. Once it's fixed, you can send it or schedule it again.",
      button('Open newsletter', input.url),
    ],
  });
}
