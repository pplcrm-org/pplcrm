import { env } from '../../../../env';
import { button, code, composeEmail, details, note, type EmailContent } from '../email-content';

/** Email about somebody's own pplCRM sign-in: verification, passwords, codes and invitations. */

const NOT_YOU = "If this wasn't you, reply to this email right away and we'll help you secure your account.";

/** In the emails that carry a reset link. */
const RESET_EFFECT =
  "Once you save a new password, you'll be signed out on every device and the passkeys saved on your account will be removed.";

const verifyUrl = (token: string | null | undefined): string => `${env.appUrl}/verify-email?code=${token}`;
const newPasswordUrl = (token: string | null | undefined): string => `${env.appUrl}/new-password?code=${token}`;

export function welcomeEmail(input: { code: string | null | undefined; approvalPending: boolean }): EmailContent {
  return composeEmail({
    subject: 'Welcome to pplCRM. Please verify your email address',
    heading: 'Welcome to pplCRM',
    body: [
      'Thanks for signing up. Verify your email address to finish creating your account.',
      button('Verify email address', verifyUrl(input.code)),
      input.approvalPending &&
        "pplCRM is in beta, so we look at each new workspace before it opens. We'll email you as soon as yours is ready.",
      note("This link works for 24 hours. If you didn't sign up for pplCRM, you can ignore this email."),
    ],
  });
}

export function verifyAddressEmail(input: { code: string | null | undefined }): EmailContent {
  return composeEmail({
    subject: 'Verify your email address',
    heading: 'Verify your email address',
    body: [
      "Here's a new link to verify your email address. After that, you can sign in to pplCRM.",
      button('Verify email address', verifyUrl(input.code)),
      note("This link works for 24 hours. If you didn't ask for it, you can ignore this email."),
    ],
  });
}

/** To the new address. `byOwner` is false when an administrator made the change. */
export function verifyNewAddressEmail(input: { code: string | null | undefined; byOwner: boolean }): EmailContent {
  return composeEmail({
    subject: 'Verify your new email address',
    heading: 'Verify your new email address',
    body: [
      input.byOwner
        ? 'You changed the email address on your pplCRM account to this one. Verify it to finish the change.'
        : 'An administrator changed the email address on your pplCRM account to this one. Verify it to sign in again.',
      button('Verify email address', verifyUrl(input.code)),
      note("This link works for 24 hours. If you don't use pplCRM, you can ignore this email."),
    ],
  });
}

/** To the old address, so that a change nobody asked for is noticed. */
export function addressChangingEmail(input: {
  firstName: string | null;
  newEmail: string;
  byOwner: boolean;
}): EmailContent {
  return composeEmail({
    subject: 'The email address on your pplCRM account is changing',
    heading: 'Your email address is changing',
    greet: input.firstName,
    body: [
      input.byOwner
        ? `You asked to change the email address on your pplCRM account to ${input.newEmail}.`
        : `An administrator is changing the email address on your pplCRM account to ${input.newEmail}.`,
      'We sent a link to the new address. The change takes effect when that link is opened.',
      NOT_YOU,
    ],
  });
}

export function resetPasswordEmail(input: {
  code: string | null | undefined;
  firstName?: string | null;
  /** An administrator asked for it, not the person who gets the email. */
  byAdministrator?: boolean;
}): EmailContent {
  return composeEmail({
    subject: 'Reset your pplCRM password',
    heading: 'Reset your password',
    greet: input.firstName,
    body: [
      input.byAdministrator
        ? 'An administrator of your workspace asked us to send you a link to set a new password.'
        : 'We got a request to reset your pplCRM password. Use this link to choose a new one.',
      button('Choose a new password', newPasswordUrl(input.code)),
      'This link works once, for the next 15 minutes.',
      note(
        `${RESET_EFFECT} If you didn't ask for this, you can ignore this email. Your password stays the same until you choose a new one.`,
      ),
    ],
  });
}

export function passwordChangedEmail(input: { firstName: string | null; passkeysRemoved: boolean }): EmailContent {
  return composeEmail({
    subject: 'Your pplCRM password was changed',
    heading: 'Your password was changed',
    greet: input.firstName,
    body: [
      'The password for your pplCRM account was just changed, and you were signed out on every device.',
      input.passkeysRemoved &&
        'The passkeys saved on your account were removed. You can add them again in Settings after you sign in.',
      "If you made this change, there's nothing else to do.",
      NOT_YOU,
    ],
  });
}

export function signInCodeEmail(input: { code: string }): EmailContent {
  return composeEmail({
    // Without the code: subjects are written to the log.
    subject: 'Your pplCRM sign-in code',
    heading: 'Your sign-in code',
    body: [
      'Enter this code to finish signing in. It works for 5 minutes.',
      code(input.code),
      note(
        "Don't share this code with anyone. If you weren't trying to sign in, somebody may know your password, so change it as soon as you can.",
      ),
    ],
  });
}

export function invitationEmail(input: {
  firstName: string;
  inviterName: string | undefined;
  code: string | null | undefined;
}): EmailContent {
  const inviter = input.inviterName?.trim() || 'Your team';
  return composeEmail({
    subject: `${inviter} invited you to pplCRM`,
    heading: 'Join your team on pplCRM',
    greet: input.firstName,
    body: [
      `${inviter} invited you to their workspace on pplCRM, where your team keeps its contacts, email and tasks together.`,
      'Choose a password to get started.',
      button('Accept invitation', newPasswordUrl(input.code)),
      note(
        `This invitation is good for 7 days. After that, ask ${input.inviterName?.trim() || 'your team'} to send a new one. If you weren't expecting it, you can ignore this email.`,
      ),
    ],
  });
}

/** Before a workspace can send newsletters from an address. */
export function verifySenderEmail(input: { address: string; url: string }): EmailContent {
  return composeEmail({
    subject: 'Verify your sender email address',
    heading: 'Is this your address?',
    preheader: `Somebody wants to send newsletters from ${input.address}.`,
    body: [
      `Somebody using pplCRM wants to send newsletters from ${input.address}. If that's you or your team, verify the address and it's ready to use.`,
      button('Verify this address', input.url),
      note(
        "This link works for 24 hours. If you don't recognize this, ignore this email and nothing will be sent from your address.",
      ),
    ],
  });
}

export function workspaceReadyEmail(input: { firstName: string | null }): EmailContent {
  return composeEmail({
    subject: 'Your pplCRM workspace is ready',
    heading: 'Your workspace is ready',
    greet: input.firstName,
    body: [
      'Thanks for waiting. Your workspace is open and you can sign in now.',
      button('Sign in', `${env.appUrl}/signin`),
      "If you get stuck or something looks wrong, reply to this email. You're one of our first users and we'd like to hear about it.",
    ],
  });
}

// ── Deleting one person's account ─────────────────────────────────────────────

export function accountDeletionScheduledEmail(input: { firstName: string | null; day: string }): EmailContent {
  return composeEmail({
    subject: `Your pplCRM account will be deleted on ${input.day}`,
    heading: 'Your account will be deleted',
    greet: input.firstName,
    body: [
      `As you asked, we'll delete your pplCRM account on ${input.day}.`,
      'Changed your mind? Sign in before then and your account stays.',
      button('Keep my account', `${env.appUrl}/signin`),
      'On that day we remove your name, email address and sign-in for good. The work you did in your workspace stays there, under the name "Deleted user".',
      note("If you didn't ask for this, sign in now to stop it, then change your password."),
    ],
  });
}

/** `signedIn`: signing in is what stopped the deletion. */
export function accountKeptEmail(input: { firstName: string | null; signedIn: boolean }): EmailContent {
  return composeEmail({
    subject: "Your pplCRM account won't be deleted",
    heading: 'Your account is staying',
    greet: input.firstName,
    body: [
      input.signedIn
        ? 'You signed in, so we cancelled the deletion of your account. Everything is as you left it.'
        : 'You cancelled the deletion of your account. Everything is as you left it.',
      note('If you still want to delete it, you can ask again in Settings.'),
    ],
  });
}

// ── Facts for the operators of pplCRM ─────────────────────────────────────────

export function signupToReviewEmail(input: {
  organization: string;
  firstName: string;
  email: string;
  region: string;
  subjectSuffix: string;
  tenantId: string;
  reviewUrl: string;
}): EmailContent {
  return composeEmail({
    subject: `pplCRM beta signup: ${input.organization}${input.subjectSuffix}`,
    heading: 'New beta signup',
    body: [
      'A new workspace is waiting for approval. Nobody can sign in to it until you decide.',
      details([
        ['Organization', input.organization],
        ['Name', input.firstName],
        ['Email', input.email],
        ['Data region', input.region],
        ['Tenant', input.tenantId],
      ]),
      button('Review this signup', input.reviewUrl),
      note('The link works once. If you approve, we email the owner that their workspace is ready.'),
    ],
  });
}
