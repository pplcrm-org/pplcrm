import { afterEach, describe, expect, it, vi } from 'vitest';

const createSession = vi.hoisted(() => vi.fn());
vi.mock('../../lib/stripe-platform-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/stripe-platform-client')>()),
  isMockMode: false,
  getStripe: () => ({ checkout: { sessions: { create: createSession } } }),
}));
vi.mock('./stripe-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./stripe-connect')>()),
  assertStripeConnectReady: () => Promise.resolve('acct_spec'),
}));
vi.mock('./donation-guards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./donation-guards')>()),
  assertTenantMayAcceptDonations: () => Promise.resolve(),
}));

import { env } from '../../../env';
import { DonationsService } from './services/donations.service';

/**
 * X1:FE-02. A donation form's emails wait for the payment. Stripe carries their job id to the webhook,
 * so an id left out of the checkout would leave a paid gift without its thank-you.
 */
describe('the checkout of a public donation form', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    createSession.mockReset();
  });

  it.each(['createCheckoutSession', 'createRecurringCheckoutSession'] as const)(
    '%s tells Stripe which emails wait for the payment',
    async (method) => {
      const service = new DonationsService();
      vi.spyOn(service, 'checkEligibility').mockResolvedValue({ eligible: true });
      createSession.mockResolvedValue({ url: 'https://stripe.example/session' });
      const start = (formMailJobId: string | null) =>
        service[method]({ tenant_id: '42', user_id: '7' }, '99', 5000, {}, undefined, {
          campaignId: '314',
          formMailJobId,
        });

      await start('271');
      await start(null);
      const [withMail, without] = createSession.mock.calls.map(([params]) => params.metadata);
      expect(withMail).toMatchObject({ campaignId: '314', formMailJobId: '271' });
      expect(without).not.toHaveProperty('formMailJobId');
    },
  );
});

/** What the donor of a monthly gift is charged, how often, on whose account, and what we keep of it. */
describe('the monthly checkout', () => {
  const feeBefore = env.donationsPlatformFeePercent;
  const setFee = (percent: number): void => {
    (env as { donationsPlatformFeePercent: number }).donationsPlatformFeePercent = percent;
  };
  const address = { country: 'CA', state: 'ON' };
  const start = () => {
    const service = new DonationsService();
    vi.spyOn(service, 'checkEligibility').mockResolvedValue({ eligible: true });
    createSession.mockResolvedValue({ url: 'https://stripe.example/session' });
    return service.createRecurringCheckoutSession({ tenant_id: '42', user_id: '7' }, '99', 1999, address, undefined, {
      campaignId: '314',
      formMailJobId: null,
    });
  };

  afterEach(() => {
    setFee(feeBefore);
    vi.restoreAllMocks();
    createSession.mockReset();
  });

  it('charges the whole amount in cents every month, on the account of the organization, with our fee', async () => {
    setFee(1);
    expect((await start()).url).toBe('https://stripe.example/session');

    const recorded = {
      tenantId: '42',
      personId: '99',
      monthlyAmount: '1999',
      residencyProvince: 'ON',
      residencyCountry: 'CA',
      createdBy: '7',
      campaignId: '314',
    };
    expect(createSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        mode: 'subscription',
        billing_address_collection: 'required',
        line_items: [
          {
            price_data: {
              currency: 'cad',
              product_data: { name: 'Monthly Campaign Donation' },
              unit_amount: 1999,
              recurring: { interval: 'month' },
            },
            quantity: 1,
          },
        ],
        // The webhook records every later payment from the subscription's own copy.
        subscription_data: { application_fee_percent: 1, metadata: recorded },
        metadata: { ...recorded, isRecurring: 'true' },
      }),
      { stripeAccount: 'acct_spec' },
    );
  });

  it('sends no fee when we take none, because Stripe refuses a fee of zero', async () => {
    setFee(0);
    await start();
    expect(createSession.mock.calls[0]?.[0].subscription_data).not.toHaveProperty('application_fee_percent');
  });
});
