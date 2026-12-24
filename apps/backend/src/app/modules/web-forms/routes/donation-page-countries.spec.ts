import { STRIPE_CONNECT_COUNTRIES } from '@common';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import { helmetOptions } from '../../../plugins/security-headers';
import { DonationsService } from '../../donations/services/donations.service';
import {
  addForm,
  outcomeOf,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from '../test-utils/public-form-workspace';
import webFormsPublicRoute from './web-forms-public.route';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const FIELDS = ['first_name', 'last_name', 'email', 'street1', 'city', 'state', 'zip', 'country'];
const DONOR = {
  first_name: 'Dana',
  last_name: 'Donor',
  email: 'dana@example.com',
  street1: '1 Main St',
  city: 'Auckland',
  state: 'Auckland',
  zip: '1010',
  amount: '50',
};

describe('the countries a donor can choose on the donation page', () => {
  let app: FastifyInstance;
  let w: FormWorkspace;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(helmet, helmetOptions);
    await app.register(webFormsPublicRoute, { prefix: '/api/forms' });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    w = await seedFormWorkspace();
    vi.spyOn(DonationsService.prototype, 'createCheckoutSession').mockResolvedValue({ url: 'https://pay.example/x' });
    await addForm(w, 'give', { form_type: 'donation', fields: FIELDS });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await removeFormWorkspace(w);
  });

  const offeredCountries = async (): Promise<string[]> => {
    const page = await app.inject({ method: 'GET', url: `/api/forms/d/give?t=${w.slug}`, remoteAddress: '10.12.0.1' });
    expect(page.statusCode).toBe(200);
    const select = /<select id="country"[\s\S]*?<\/select>/.exec(page.body)?.[0] ?? '';
    return [...select.matchAll(/<option value="([A-Z]{2})">/g)].map((match) => String(match[1]));
  };

  /** Accept donors from these countries only, then give once with every country the page offers. */
  const giveWithEveryOfferedCountry = async (allowed: string): Promise<Record<string, string>> => {
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('settings')
      .values([
        { ...by, key: 'donations.residency_acknowledged', value: JSON.stringify(true) },
        { ...by, key: 'donations.restrict_residency', value: JSON.stringify(true) },
        { ...by, key: 'donations.allowed_countries', value: JSON.stringify(allowed) },
      ])
      .execute();
    const offered = await offeredCountries();
    expect(offered.length).toBeGreaterThan(0);
    const outcomes: Record<string, string> = {};
    for (const country of offered) outcomes[country] = await outcomeOf(submitForm(w, 'give', { ...DONOR, country }));
    return outcomes;
  };

  it.each(['CA', 'NZ', 'IN', 'IE'])(
    'is only %s when the workspace accepts donors from there alone',
    async (country) => {
      expect(await giveWithEveryOfferedCountry(country)).toEqual({ [country]: 'saved' });
    },
  );

  it('are the accepted ones when the workspace accepts several', async () => {
    expect(await giveWithEveryOfferedCountry('FR,CA')).toEqual({ CA: 'saved', FR: 'saved' });
  });

  it('include every country that Stripe onboarding accepts when there is no restriction, Canada first', async () => {
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('settings')
      .values({ ...by, key: 'donations.residency_acknowledged', value: JSON.stringify(true) })
      .execute();
    const offered = await offeredCountries();
    expect(offered[0]).toBe('CA');
    expect(offered).toEqual(expect.arrayContaining(STRIPE_CONNECT_COUNTRIES.map((country) => country.code)));
  });
});
