import Stripe from 'stripe';

const RATE_LIMITED_STATUS = 429;
const SERVER_ERROR_STATUS = 500;

/** A network failure, a rate limit or a fault at Stripe: the same request can succeed later. */
export function isTemporaryStripeFailure(err: unknown): boolean {
  if (err instanceof Stripe.errors.StripeConnectionError) return true;
  if (!(err instanceof Stripe.errors.StripeError)) return false;
  const status = err.statusCode ?? 0;
  return status === RATE_LIMITED_STATUS || status >= SERVER_ERROR_STATUS;
}
