import { beforeEach, describe, expect, it, vi } from 'vitest';

// The lookup must never reach the network: replace the shared Stripe client with a spy.
const stripeFake = vi.hoisted(() => ({ invoicePaymentsList: vi.fn() }));
vi.mock('../stripe-platform-client', () => ({
  isMockMode: false,
  getStripe: () => ({ invoicePayments: { list: stripeFake.invoicePaymentsList } }),
}));

import {
  newLayoutInvoice,
  newLayoutInvoicePayment,
  newLayoutInvoiceWithPayments,
  newLayoutRefundedCharge,
  oldLayoutInvoice,
  oldLayoutRefundedCharge,
} from '../test-utils/stripe-invoice-fixtures';
import {
  chargeInvoiceId,
  fetchInvoicePaymentIntentId,
  invoiceSubscriptionId,
  paymentIntentIdFromInvoicePayments,
  readInvoicePaymentIntent,
} from './stripe-invoice-shape';

// Regression for audit finding PAY-2: the worker read `invoice.subscription`, `invoice.payment_intent`
// and `charge.invoice`, none of which exist in the layout Stripe has sent since `2025-03-31.basil`.

const invoiceInput = { invoiceId: 'in_shape_1', subscriptionId: 'sub_shape_1', amountPaidCents: 2500 };

describe('invoiceSubscriptionId', () => {
  it('reads the top-level field of an old-layout invoice', () => {
    expect(invoiceSubscriptionId(oldLayoutInvoice({ ...invoiceInput, paymentIntentId: 'pi_shape_1' }))).toBe(
      'sub_shape_1',
    );
  });

  it('reads parent.subscription_details of a new-layout invoice', () => {
    expect(invoiceSubscriptionId(newLayoutInvoice(invoiceInput))).toBe('sub_shape_1');
  });

  it('returns the id when the subscription was expanded into an object, in either layout', () => {
    expect(invoiceSubscriptionId({ subscription: { id: 'sub_expanded_old' } })).toBe('sub_expanded_old');
    expect(
      invoiceSubscriptionId({ parent: { subscription_details: { subscription: { id: 'sub_expanded_new' } } } }),
    ).toBe('sub_expanded_new');
  });

  it('returns null for an invoice that no subscription generated', () => {
    // Old layout: a one-off invoice has `subscription: null`. New layout: `parent` is null, or
    // names a quote instead of a subscription.
    expect(invoiceSubscriptionId({ id: 'in_one_off', subscription: null })).toBeNull();
    expect(invoiceSubscriptionId({ id: 'in_one_off', parent: null })).toBeNull();
    expect(
      invoiceSubscriptionId({
        id: 'in_quote',
        parent: { type: 'quote_details', quote_details: { quote: 'qt_1' }, subscription_details: null },
      }),
    ).toBeNull();
  });

  it('returns null for anything that is not an invoice object', () => {
    for (const notAnInvoice of [undefined, null, 'in_1', 42, [], { subscription: '' }, { subscription: 7 }]) {
      expect(invoiceSubscriptionId(notAnInvoice)).toBeNull();
    }
  });
});

describe('readInvoicePaymentIntent', () => {
  it('reads the top-level field of an old-layout invoice', () => {
    expect(readInvoicePaymentIntent(oldLayoutInvoice({ ...invoiceInput, paymentIntentId: 'pi_shape_1' }))).toEqual({
      source: 'in-payload',
      paymentIntentId: 'pi_shape_1',
    });
  });

  it('trusts an old-layout null: the invoice was settled without a payment intent, so no lookup', () => {
    expect(readInvoicePaymentIntent(oldLayoutInvoice({ ...invoiceInput, paymentIntentId: null }))).toEqual({
      source: 'in-payload',
      paymentIntentId: null,
    });
  });

  it('asks for a lookup on a new-layout invoice, which does not carry a payment intent', () => {
    expect(readInvoicePaymentIntent(newLayoutInvoice(invoiceInput))).toEqual({ source: 'lookup-required' });
  });

  it('reads the payments list of a new-layout invoice when Stripe included it', () => {
    const invoice = newLayoutInvoiceWithPayments(invoiceInput, [
      newLayoutInvoicePayment({
        invoiceId: 'in_shape_1',
        paymentIntentId: 'pi_listed_1',
        amountPaidCents: 2500,
        status: 'paid',
      }),
    ]);

    expect(readInvoicePaymentIntent(invoice)).toEqual({ source: 'in-payload', paymentIntentId: 'pi_listed_1' });
  });

  it('answers null, without a lookup, for an included payments list that names no payment intent', () => {
    const invoice = newLayoutInvoiceWithPayments(invoiceInput, []);

    expect(readInvoicePaymentIntent(invoice)).toEqual({ source: 'in-payload', paymentIntentId: null });
  });
});

describe('paymentIntentIdFromInvoicePayments', () => {
  const payment = (paymentIntentId: string, status: 'open' | 'paid' | 'canceled') =>
    newLayoutInvoicePayment({ invoiceId: 'in_shape_1', paymentIntentId, amountPaidCents: 2500, status });

  it('prefers the payment that collected money over an earlier one that did not', () => {
    expect(paymentIntentIdFromInvoicePayments([payment('pi_canceled', 'canceled'), payment('pi_paid', 'paid')])).toBe(
      'pi_paid',
    );
  });

  it('falls back to the first payment intent named when none is marked paid', () => {
    expect(paymentIntentIdFromInvoicePayments([payment('pi_open_1', 'open'), payment('pi_open_2', 'open')])).toBe(
      'pi_open_1',
    );
  });

  it('skips payments that are not a payment intent, and malformed entries', () => {
    expect(
      paymentIntentIdFromInvoicePayments([
        null,
        'inpay_1',
        { status: 'paid' },
        { status: 'paid', payment: { type: 'payment_record', payment_record: 'prec_1' } },
        { status: 'paid', payment: { type: 'payment_intent', payment_intent: { id: 'pi_expanded' } } },
      ]),
    ).toBe('pi_expanded');
    expect(paymentIntentIdFromInvoicePayments([])).toBeNull();
  });
});

describe('fetchInvoicePaymentIntentId', () => {
  beforeEach(() => {
    stripeFake.invoicePaymentsList.mockReset();
  });

  it('lists the invoice payments once, on the connected account, and returns the paid payment intent', async () => {
    stripeFake.invoicePaymentsList.mockResolvedValue({
      object: 'list',
      has_more: false,
      url: '/v1/invoice_payments',
      data: [
        newLayoutInvoicePayment({
          invoiceId: 'in_shape_1',
          paymentIntentId: 'pi_fetched_1',
          amountPaidCents: 2500,
          status: 'paid',
        }),
      ],
    });

    await expect(fetchInvoicePaymentIntentId('in_shape_1', 'acct_shape_1')).resolves.toBe('pi_fetched_1');

    expect(stripeFake.invoicePaymentsList).toHaveBeenCalledTimes(1);
    expect(stripeFake.invoicePaymentsList).toHaveBeenCalledWith(
      { invoice: 'in_shape_1', limit: 10 },
      { stripeAccount: 'acct_shape_1' },
    );
  });

  it('returns null when Stripe lists no payment for the invoice', async () => {
    stripeFake.invoicePaymentsList.mockResolvedValue({ object: 'list', has_more: false, url: '', data: [] });

    await expect(fetchInvoicePaymentIntentId('in_shape_1', 'acct_shape_1')).resolves.toBeNull();
  });

  it('lets a Stripe failure propagate, so the caller can retry instead of recording a partial gift', async () => {
    stripeFake.invoicePaymentsList.mockRejectedValue(new Error('stripe is unreachable'));

    await expect(fetchInvoicePaymentIntentId('in_shape_1', 'acct_shape_1')).rejects.toThrow('stripe is unreachable');
  });
});

describe('chargeInvoiceId', () => {
  const chargeInput = { chargeId: 'ch_shape_1', amountCents: 2500, paymentIntentId: 'pi_shape_1' };

  it('reads the invoice an old-layout charge paid', () => {
    expect(chargeInvoiceId(oldLayoutRefundedCharge({ ...chargeInput, invoiceId: 'in_shape_1' }))).toBe('in_shape_1');
  });

  it('returns null for an old-layout charge that paid no invoice (a one-time gift)', () => {
    expect(chargeInvoiceId(oldLayoutRefundedCharge({ ...chargeInput, invoiceId: null }))).toBeNull();
  });

  it('returns null for a new-layout charge, which has no invoice field', () => {
    expect(chargeInvoiceId(newLayoutRefundedCharge(chargeInput))).toBeNull();
  });
});
