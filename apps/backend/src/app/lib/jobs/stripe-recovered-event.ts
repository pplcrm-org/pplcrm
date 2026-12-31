import { isRecord } from './stripe-invoice-shape';

/** Set on the stored payload by the daily check. Stripe never sends a field with this name. */
const RECOVERED_KEY = 'pplcrm_recovered';

/** The payload to store for an event that Stripe listed and that no webhook delivery brought. */
export function markRecovered<T extends object>(event: T): T & { pplcrm_recovered: true } {
  return { ...event, [RECOVERED_KEY]: true as const };
}

/**
 * Whether an event was fetched by the daily check for missed events. It can be up to 30 days old, so
 * what it says about a subscription or an invoice may have passed. It is also rendered in the default API
 * version of its Stripe account, where a delivered event has the version of our webhook endpoint. Code
 * that acts on such an event reads the object from Stripe instead.
 */
export function isRecoveredStripeEvent(event: unknown): boolean {
  return isRecord(event) && event[RECOVERED_KEY] === true;
}
