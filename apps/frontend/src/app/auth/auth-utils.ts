import { isEmailChangePending } from '../../../../../libs/common/src';
import type { IAuthUser } from '../../../../../libs/common/src';

/**
 * Whether a signed-in user belongs inside the app. A new account that never confirmed its email waits
 * on the sign-in page. Somebody who changed their own email is let in while the new address waits for
 * confirmation: they have a Viewer's access, and "Undo change" is on their Profile page (G1-2).
 *
 * authGuard, loginGuard and the sign-in page must all ask this. When they disagree, they send the user
 * back and forth without end.
 */
export function mayOpenApp(user: Pick<IAuthUser, 'email_verified' | 'previous_email'>): boolean {
  return user.email_verified || isEmailChangePending(user);
}

// Password breach utilities for signal-forms fields.
//
// Callers (signup-page, new-password-page) pass a called field node —
// `this.form.password()` — i.e. the FieldState. The structural type below is
// the slice of FieldState we read, so this file does not depend on the
// experimental signal-forms types directly.

type BreachError = { kind: string; pwnedPasswordOccurrence?: number };
type BreachFieldState = { errors: () => BreachError[] };

/** How many times the candidate password appears in known breaches, or null if none. */
export function passwordBreachNumber(field: BreachFieldState): number | null {
  const breachErr = field
    .errors()
    .find((e) => e.kind === 'pwnedPasswordOccurrence' || e.pwnedPasswordOccurrence !== undefined);
  return breachErr?.pwnedPasswordOccurrence ?? null;
}

export function passwordInBreach(field: BreachFieldState): boolean {
  return (passwordBreachNumber(field) ?? 0) > 0;
}
