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
