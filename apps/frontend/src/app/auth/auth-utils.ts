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
