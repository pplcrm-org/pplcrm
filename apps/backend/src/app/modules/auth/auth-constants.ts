/** How long a scheduled-deletion cancellation link stays valid. Comfortably longer than
 *  the deletion grace period, so the link never dies before the window it belongs to. */
export const DELETION_CANCEL_TOKEN_TTL_MS = 45 * 24 * 60 * 60 * 1000;

/** In the emails that carry a reset link. */
export const RESET_EFFECT_NOTE =
  'Choosing a new password signs you out on every device and removes the passkeys saved on your account.';

export const PASSWORD_RESET_CODE_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes
export const INVITE_ACTIVATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const IDLE_TIMEOUT_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
// How long a rotated-away refresh token may still be replayed (concurrent tabs sharing one cookie).
export const ROTATION_REUSE_GRACE_MS = 60 * 1000;
export const REMEMBER_ME_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const SESSION_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_2FA_ATTEMPTS = 5; // wrong OTP guesses before the code is invalidated

export const AVATAR_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
