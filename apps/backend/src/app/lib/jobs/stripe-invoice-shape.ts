import { getStripe } from '../stripe-platform-client';

/**
 * Field accessors for Stripe webhook objects whose layout depends on the API version configured on
 * the webhook endpoint that delivered them (audit finding PAY-2).
 *
 * A webhook payload is rendered in the ENDPOINT's API version, not the version this library is
 * built for, so the worker can receive either layout and must read both:
 *
 * | Value                          | Old layout (before `2025-03-31.basil`) | New layout (`2025-03-31.basil` and later)                |
 * | ------------------------------ | -------------------------------------- | -------------------------------------------------------- |
 * | Invoice → subscription id      | `invoice.subscription`                 | `invoice.parent.subscription_details.subscription`       |
 * | Invoice → payment intent id    | `invoice.payment_intent`               | `invoice.payments.data[].payment.payment_intent`, a list |
 * |                                |                                        | Stripe only includes on request — otherwise one          |
 * |                                |                                        | `invoicePayments.list({ invoice })` call                 |
 * | Charge → invoice id            | `charge.invoice`                       | not on the Charge at all                                 |
 *
 * The new layout is the installed library's own (`node_modules/stripe/cjs/resources/Invoices.d.ts`,
 * `InvoicePayments.d.ts`, `Charges.d.ts`); the removal of the old fields is recorded in
 * `node_modules/stripe/CHANGELOG.md` under the `2025-03-31.basil` release.
 *
 * Every accessor takes `unknown` and narrows it, because the payload is JSON read back from
 * `webhook_events.payload` and has no static type.
 */

/** Page size for the invoice-payments lookup. A subscription invoice normally has exactly one. */
const INVOICE_PAYMENTS_LOOKUP_LIMIT = 10;

/** The `status` Stripe gives an invoice payment that has actually collected money. */
const INVOICE_PAYMENT_STATUS_PAID = 'paid';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A Stripe reference field holds either the id string or, when the caller asked Stripe to expand
 * it, the referenced object (which carries the same id). Returns the id either way.
 */
function stripeReferenceId(reference: unknown): string | null {
  if (typeof reference === 'string') return reference.length > 0 ? reference : null;
  if (!isRecord(reference)) return null;
  const id = reference['id'];
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** The subscription that generated an invoice, from whichever layout the payload uses. */
export function invoiceSubscriptionId(invoice: unknown): string | null {
  if (!isRecord(invoice)) return null;
  const oldLayout = stripeReferenceId(invoice['subscription']);
  if (oldLayout) return oldLayout;

  const parent = invoice['parent'];
  if (!isRecord(parent)) return null;
  const subscriptionDetails = parent['subscription_details'];
  return isRecord(subscriptionDetails) ? stripeReferenceId(subscriptionDetails['subscription']) : null;
}

/** The latest end (unix seconds) of the billing periods an invoice covers: when the next payment is due. */
export function invoicePeriodEndUnix(invoice: unknown): number | null {
  const lines = isRecord(invoice) ? invoice['lines'] : null;
  const data: unknown = isRecord(lines) ? lines['data'] : null;
  if (!Array.isArray(data)) return null;
  const ends = data
    .map((line: unknown) => (isRecord(line) && isRecord(line['period']) ? Number(line['period']['end']) : 0))
    .filter((end) => end > 0);
  return ends.length > 0 ? Math.max(...ends) : null;
}

/**
 * Pick the payment intent out of a list of InvoicePayment objects. Prefers a payment that actually
 * collected money; falls back to any payment that names a payment intent.
 */
export function paymentIntentIdFromInvoicePayments(invoicePayments: readonly unknown[]): string | null {
  let firstSeen: string | null = null;
  for (const invoicePayment of invoicePayments) {
    if (!isRecord(invoicePayment)) continue;
    const payment = invoicePayment['payment'];
    if (!isRecord(payment)) continue;
    const paymentIntentId = stripeReferenceId(payment['payment_intent']);
    if (!paymentIntentId) continue;
    if (invoicePayment['status'] === INVOICE_PAYMENT_STATUS_PAID) return paymentIntentId;
    firstSeen ??= paymentIntentId;
  }
  return firstSeen;
}

/**
 * What an invoice payload says about its payment intent.
 *
 * - `in-payload`: the payload answers the question — the id, or `null` when the invoice was settled
 *   without a payment intent (the old layout always carries the `payment_intent` key, `null`
 *   included; the new layout answers only when its `payments` list was included).
 * - `lookup-required`: a new-layout payload without the `payments` list. The payload cannot say;
 *   {@link fetchInvoicePaymentIntentId} has to ask Stripe.
 */
export type InvoicePaymentIntentRead =
  { source: 'in-payload'; paymentIntentId: string | null } | { source: 'lookup-required' };

export function readInvoicePaymentIntent(invoice: unknown): InvoicePaymentIntentRead {
  if (!isRecord(invoice)) return { source: 'in-payload', paymentIntentId: null };
  if ('payment_intent' in invoice) {
    return { source: 'in-payload', paymentIntentId: stripeReferenceId(invoice['payment_intent']) };
  }

  const payments = invoice['payments'];
  if (isRecord(payments)) {
    const listed = payments['data'];
    if (Array.isArray(listed)) {
      return { source: 'in-payload', paymentIntentId: paymentIntentIdFromInvoicePayments(listed) };
    }
  }
  return { source: 'lookup-required' };
}

/**
 * Ask Stripe which payment intent paid an invoice: one `invoicePayments.list` call against the
 * connected account that owns the invoice. Only needed for a new-layout payload (see
 * {@link readInvoicePaymentIntent}). Read-only, so repeating it on a retried event is harmless.
 */
export async function fetchInvoicePaymentIntentId(
  invoiceId: string,
  connectedAccountId: string,
): Promise<string | null> {
  const invoicePayments = await getStripe().invoicePayments.list(
    { invoice: invoiceId, limit: INVOICE_PAYMENTS_LOOKUP_LIMIT },
    { stripeAccount: connectedAccountId },
  );
  return paymentIntentIdFromInvoicePayments(invoicePayments.data);
}

/**
 * The invoice a charge paid, when the payload still says. Only the old layout carries it; a
 * new-layout Charge has no `invoice` field, so this returns `null` there and the caller must match
 * on the charge's `payment_intent`, which both layouts carry.
 */
export function chargeInvoiceId(charge: unknown): string | null {
  return isRecord(charge) ? stripeReferenceId(charge['invoice']) : null;
}
