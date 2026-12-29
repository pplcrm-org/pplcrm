import Stripe from 'stripe';

const RATE_LIMITED_STATUS = 429;
const SERVER_ERROR_STATUS = 500;
const PAYMENT_REQUIRED_STATUS = 402;
const CARD_ERROR_TYPE = 'StripeCardError';

/** A network failure, a rate limit or a fault at Stripe: the same request can succeed later. */
export function isTemporaryStripeFailure(err: unknown): boolean {
  if (err instanceof Stripe.errors.StripeConnectionError) return true;
  if (!(err instanceof Stripe.errors.StripeError)) return false;
  const status = err.statusCode ?? 0;
  return status === RATE_LIMITED_STATUS || status >= SERVER_ERROR_STATUS;
}

/**
 * Stripe could not take a payment: the card was declined, or the bank asks the customer to confirm
 * it. With `payment_behavior: 'error_if_incomplete'` Stripe answers a subscription change this way
 * and leaves the subscription as it was. Read from the error's own fields, which every Stripe
 * error carries.
 */
export function isPaymentFailure(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const type: unknown = 'type' in err ? err.type : undefined;
  const status: unknown = 'statusCode' in err ? err.statusCode : undefined;
  return type === CARD_ERROR_TYPE || status === PAYMENT_REQUIRED_STATUS;
}
