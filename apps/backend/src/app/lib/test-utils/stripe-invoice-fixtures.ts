import type Stripe from 'stripe';

/**
 * Minimal Stripe webhook payload fixtures for the recurring-donation instalment path, in BOTH
 * layouts the webhook worker can receive (audit finding PAY-2). A webhook payload is rendered in
 * the API version of the endpoint that delivered it, so both layouts are real inputs.
 *
 * Each fixture holds only the fields the worker reads, plus the fields that tell the two layouts
 * apart. The new-layout fixtures are typed against the installed Stripe library, so a field that
 * does not exist in that layout fails to compile. The installed library has no types for the old
 * layout, so those fixtures are written from the list of fields Stripe removed in
 * `2025-03-31.basil` (`node_modules/stripe/CHANGELOG.md`).
 */

/**
 * OLD LAYOUT — the last API release before `2025-03-31.basil` removed `subscription`,
 * `payment_intent` and `charge` from Invoice and `invoice` from Charge.
 */
export const OLD_LAYOUT_API_VERSION = '2025-02-24.acacia';

/**
 * NEW LAYOUT — the API version set on the production Connect webhook endpoint. The fields read
 * here are unchanged between this release and the library's own default (`2026-08-26.dahlia`).
 */
export const NEW_LAYOUT_API_VERSION = '2026-06-24.dahlia';

const FIXTURE_CREATED_UNIX = 1_780_000_000;

export interface InvoiceFixtureInput {
  invoiceId: string;
  subscriptionId: string;
  amountPaidCents: number;
  /** Null for an invoice settled without a payment intent. */
  paymentIntentId: string | null;
  /** The subscription's metadata, which Stripe copies onto each invoice. Empty when not given. */
  subscriptionMetadata?: Record<string, string>;
}

/** OLD LAYOUT (`2025-02-24.acacia`) invoice: subscription and payment intent are top-level fields. */
export function oldLayoutInvoice(input: InvoiceFixtureInput): Record<string, unknown> {
  return {
    id: input.invoiceId,
    object: 'invoice',
    amount_paid: input.amountPaidCents,
    customer_address: null,
    subscription: input.subscriptionId,
    subscription_details: { metadata: input.subscriptionMetadata ?? {} },
    payment_intent: input.paymentIntentId,
    charge: input.paymentIntentId ? `ch_of_${input.paymentIntentId}` : null,
  };
}

type NewLayoutInvoice = Pick<Stripe.Invoice, 'id' | 'object' | 'amount_paid' | 'customer_address' | 'parent'>;

/**
 * NEW LAYOUT (`2026-06-24.dahlia`) invoice as a webhook delivers it: the subscription is under
 * `parent.subscription_details`, and there is no payment intent anywhere on the object (the
 * `payments` list is only present when a caller asks Stripe to include it).
 */
export function newLayoutInvoice(input: Omit<InvoiceFixtureInput, 'paymentIntentId'>): NewLayoutInvoice {
  return {
    id: input.invoiceId,
    object: 'invoice',
    amount_paid: input.amountPaidCents,
    customer_address: null,
    parent: {
      type: 'subscription_details',
      quote_details: null,
      subscription_details: { metadata: input.subscriptionMetadata ?? {}, subscription: input.subscriptionId },
    },
  };
}

/** NEW LAYOUT (`2026-06-24.dahlia`) InvoicePayment: the object that links an invoice to its payment intent. */
export function newLayoutInvoicePayment(input: {
  invoiceId: string;
  paymentIntentId: string;
  amountPaidCents: number;
  status: 'open' | 'paid' | 'canceled';
}): Stripe.InvoicePayment {
  const paid = input.status === 'paid';
  return {
    id: `inpay_of_${input.paymentIntentId}`,
    object: 'invoice_payment',
    amount_paid: paid ? input.amountPaidCents : null,
    amount_requested: input.amountPaidCents,
    created: FIXTURE_CREATED_UNIX,
    currency: 'cad',
    invoice: input.invoiceId,
    is_default: true,
    livemode: false,
    payment: { type: 'payment_intent', payment_intent: input.paymentIntentId },
    status: input.status,
    status_transitions: { canceled_at: null, paid_at: paid ? FIXTURE_CREATED_UNIX : null },
  };
}

/**
 * NEW LAYOUT (`2026-06-24.dahlia`) invoice with its `payments` list included. A webhook does not
 * normally send this, but the field is part of the layout, so the worker reads it when present.
 */
export function newLayoutInvoiceWithPayments(
  input: Omit<InvoiceFixtureInput, 'paymentIntentId'>,
  payments: Stripe.InvoicePayment[],
): NewLayoutInvoice & Pick<Stripe.Invoice, 'payments'> {
  return {
    ...newLayoutInvoice(input),
    payments: {
      object: 'list',
      data: payments,
      has_more: false,
      url: `/v1/invoice_payments?invoice=${input.invoiceId}`,
    },
  };
}

export interface RefundedChargeFixtureInput {
  chargeId: string;
  amountCents: number;
  paymentIntentId: string | null;
}

/** OLD LAYOUT (`2025-02-24.acacia`) fully refunded charge: names the invoice it paid. */
export function oldLayoutRefundedCharge(
  input: RefundedChargeFixtureInput & { invoiceId: string | null },
): Record<string, unknown> {
  return {
    id: input.chargeId,
    object: 'charge',
    amount: input.amountCents,
    amount_refunded: input.amountCents,
    refunded: true,
    application_fee: null,
    payment_intent: input.paymentIntentId,
    invoice: input.invoiceId,
  };
}

/** NEW LAYOUT (`2026-06-24.dahlia`) fully refunded charge: has no `invoice` field at all. */
export function newLayoutRefundedCharge(
  input: RefundedChargeFixtureInput,
): Pick<
  Stripe.Charge,
  'id' | 'object' | 'amount' | 'amount_refunded' | 'refunded' | 'application_fee' | 'payment_intent'
> {
  return {
    id: input.chargeId,
    object: 'charge',
    amount: input.amountCents,
    amount_refunded: input.amountCents,
    refunded: true,
    application_fee: null,
    payment_intent: input.paymentIntentId,
  };
}

/**
 * Wrap an object in a Stripe event envelope. `account` is the connected account for a Connect
 * event; leave it out for a platform-account event.
 */
export function stripeEventFixture(input: {
  id: string;
  type: string;
  apiVersion: string;
  object: object;
  account?: string;
}): Record<string, unknown> {
  return {
    id: input.id,
    object: 'event',
    api_version: input.apiVersion,
    created: FIXTURE_CREATED_UNIX,
    type: input.type,
    ...(input.account ? { account: input.account } : {}),
    data: { object: input.object },
  };
}
