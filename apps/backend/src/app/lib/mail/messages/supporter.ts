import { button, code, composeEmail, details, link, note, type EmailContent } from '../email-content';

/**
 * Email a workspace sends to its own people: volunteers, guests, donors and subscribers. They know the
 * organization and may never have heard of pplCRM, so send these with `fromOrganization: true`.
 */

export interface EventFacts {
  name: string;
  when: string;
  location: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
}

function mapUrl(location: string | null): string | null {
  return location?.trim()
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location.trim())}`
    : null;
}

function eventParts(event: EventFacts) {
  const directions = mapUrl(event.location);
  const contact = [event.contactEmail, event.contactPhone]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join('\n');
  return [
    details([
      ['When', event.when],
      ['Where', event.location],
      ['Questions', contact],
    ]),
    directions && link('Get directions', directions),
  ];
}

export function volunteerConfirmedEmail(input: { firstName: string | null; event: EventFacts }): EmailContent {
  return composeEmail({
    subject: `You're signed up: ${input.event.name}`,
    heading: "You're signed up",
    preheader: input.event.when,
    greet: input.firstName,
    body: [`Thank you for volunteering for ${input.event.name}.`, ...eventParts(input.event)],
  });
}

export function shiftReminderEmail(input: { firstName: string | null; event: EventFacts }): EmailContent {
  return composeEmail({
    subject: `Your volunteer shift: ${input.event.name}`,
    heading: 'Your shift is coming up',
    preheader: input.event.when,
    greet: input.firstName,
    body: [`A quick reminder that you're volunteering for ${input.event.name}.`, ...eventParts(input.event)],
  });
}

export function registrationConfirmedEmail(input: { firstName: string | null; event: EventFacts }): EmailContent {
  return composeEmail({
    subject: `You're registered: ${input.event.name}`,
    heading: "You're registered",
    preheader: input.event.when,
    greet: input.firstName,
    body: [`We've saved your place at ${input.event.name}.`, ...eventParts(input.event)],
  });
}

export function eventReminderEmail(input: { firstName: string | null; event: EventFacts }): EmailContent {
  return composeEmail({
    subject: `Reminder: ${input.event.name}`,
    heading: 'See you soon',
    preheader: input.event.when,
    greet: input.firstName,
    body: [`A quick reminder that you're registered for ${input.event.name}.`, ...eventParts(input.event)],
  });
}

/**
 * The confirmation a form sends to the person who filled it in: the subject and body saved in the form
 * editor, or the standard text where one is empty.
 */
export function formConfirmationEmail(input: {
  firstName: string;
  formName: string;
  subject: string;
  body: string;
}): EmailContent {
  if (input.body) {
    const paragraphs = input.body.split(/\n{2,}/);
    return composeEmail({
      subject: input.subject || standardFormSubject(input.formName),
      // Most start with "Hi Sam," on its own line, which says nothing in the inbox list.
      preheader: paragraphs.join(' ').replace(/^\s*(hi|hello|dear)\b[^,\n]{0,60},\s*/i, ''),
      body: paragraphs,
    });
  }
  return composeEmail({
    subject: input.subject || standardFormSubject(input.formName),
    heading: 'Thank you',
    greet: input.firstName,
    body: [`We received your response to "${input.formName}". If we need anything else, we'll be in touch.`],
  });
}

function standardFormSubject(formName: string): string {
  return `We received your response: ${formName}`;
}

export function confirmSubscriptionEmail(input: { firstName: string | null; url: string }): EmailContent {
  return composeEmail({
    subject: 'Please confirm your subscription',
    heading: 'Confirm your subscription',
    greet: input.firstName,
    body: [
      "You asked to get email from us. Confirm that it's you, and you're on the list.",
      button('Yes, subscribe me', input.url),
      note("If you didn't ask for this, ignore this email and you won't be subscribed."),
    ],
  });
}

// ── Volunteer app ─────────────────────────────────────────────────────────────

export function volunteerCodeEmail(input: { orgName: string; code: string }): EmailContent {
  return composeEmail({
    subject: `Your ${input.orgName} verification code`,
    heading: 'Your code',
    body: [
      'Enter this code on the volunteer page to continue. It works for 10 minutes.',
      code(input.code),
      note("If you didn't ask for a code, you can ignore this email."),
    ],
  });
}

export function volunteerLinkEmail(input: {
  firstName: string | null;
  orgName: string;
  kindLabel: string;
  itemName: string;
  url: string;
}): EmailContent {
  return composeEmail({
    subject: `Your ${input.kindLabel} from ${input.orgName}`,
    heading: `Your ${input.kindLabel} is ready`,
    greet: input.firstName,
    body: [
      `${input.orgName} assigned you the ${input.kindLabel} "${input.itemName}". Open it on your phone when you're ready to start.`,
      button(`Open my ${input.kindLabel}`, input.url),
      note(
        "The first time you open it, we'll send you a code to check that it's you. This link is yours, so please don't share it.",
      ),
    ],
  });
}

// ── Donors ────────────────────────────────────────────────────────────────────

export function givingPageEmail(input: {
  firstName: string | null;
  orgName: string;
  url: string;
  /** The donor asked for it on the public page; otherwise the organization's staff sent it. */
  asked: boolean;
}): EmailContent {
  return composeEmail({
    subject: `Your giving page for ${input.orgName}`,
    heading: 'Your giving page',
    greet: input.firstName,
    body: [
      `Here's the link to your giving page for ${input.orgName}. You can see your past gifts, download receipts and change a monthly gift there.`,
      button('Open your giving page', input.url),
      note(
        `This link is private, so please don't forward it.${input.asked ? " If you didn't ask for it, you can ignore this email." : ''}`,
      ),
    ],
  });
}

export function donationDocumentEmail(input: {
  subject: string;
  heading: string;
  intro: string;
  givingPageUrl: string | null;
}): EmailContent {
  return composeEmail({
    subject: input.subject,
    heading: input.heading,
    body: [
      input.intro,
      input.givingPageUrl &&
        'You can see all your gifts, download receipts or change a monthly gift on your giving page.',
      input.givingPageUrl && link('Open your giving page', input.givingPageUrl),
      input.givingPageUrl && note("That link is private, so please don't forward it."),
    ],
  });
}

export function monthlyGiftChangedEmail(input: {
  subject: string;
  firstName: string | null;
  paragraphs: string[];
  notYou: string;
}): EmailContent {
  return composeEmail({
    subject: input.subject,
    greet: input.firstName,
    body: [...input.paragraphs, note(input.notYou)],
  });
}
