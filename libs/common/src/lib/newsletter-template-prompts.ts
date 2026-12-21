/**
 * The writing prompts and placeholders in the composer's built-in newsletter templates
 * (apps/frontend/.../newsletters/ui/newsletter-templates.ts). The deliverability check
 * (preflight-lint.ts) refuses to send an email that still contains any of them, because a prompt
 * tells the writer what to put in that spot and was never meant to reach a supporter.
 *
 * Keep this list in step with the templates: newsletter-templates.spec.ts compiles every prompt
 * paragraph of every template on its own and fails if the check does not catch it.
 */

/**
 * Pieces of prompt sentences. The check looks for each one anywhere in the email's text, after
 * lower-casing, collapsing whitespace and straightening curly quotes, so a prompt is still caught
 * when the writer edited the text around it. Each piece is specific enough that real copy will
 * not contain it by accident.
 */
export const TEMPLATE_PROMPT_PHRASES: readonly string[] = [
  // Weekly digest
  'Share one thing your team did this week and who it helped.',
  'Add the date, time and location of your next event.',
  'Describe one task a volunteer can take on and how to sign up.',
  // Fundraising appeal
  'Start with one short story that shows why this matters now',
  'Then say exactly what a gift pays for.',
  'State your goal and your deadline',
  'Then select the button below and paste the link to your donation page.',
  'Repeat the ask in one sentence.',
  // Event invitation
  'say what the event is and why people should come.',
  'add the date and the start and end times.',
  'add the address and how to get there.',
  'Ask people to RSVP so you know how many to expect.',
  'Paste your RSVP or event page link into the button.',
  // Action alert
  'explain what is happening and when the decision will be made.',
  'Ask for one action and say how long it takes',
  'Paste the link to the petition, form or page into the button.',
  'Tell people what happens after they act and when you will send an update.',
  // Election day reminder
  'Add the election date and the hours the polls are open.',
  'Tell people how to find their polling place',
  "Paste that page's link into the button.",
  'Add the dates and places for advance or early voting, if there are any.',
  'List the identification your election agency accepts.',
  'If your team drives people to the polls, say how to ask for a ride',
  // Thank you
  'Say what you are thanking people for',
  'Give two or three numbers people can picture',
  'Tell people what happens next and how they can stay involved.',
];

/**
 * Placeholder text that is only a placeholder when it stands alone on its line (a heading, or a
 * line of a sign-off). "Your name" inside a sentence is ordinary copy and is not flagged.
 */
export const TEMPLATE_PLACEHOLDER_LINES: readonly string[] = ['Newsletter title', 'Your name', 'Your role'];
