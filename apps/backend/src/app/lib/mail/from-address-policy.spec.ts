import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { env } from '../../../env';
import {
  DOMAIN_UNVERIFIED_MESSAGE,
  assertTenantMaySendNewsletter,
  hasVerifiedSendingDomain,
} from '../../modules/newsletters/send-guards';
import { BaseRepository } from '../base.repo';
import { isSendableFromAddress, loadFromAddressPolicy } from './from-address-policy';

/**
 * mail2-7: a workspace on Free with no SendGrid account of its own sends through the shared free-tier
 * subuser. SendGrid signs that mail only for a domain associated with the subuser, so a domain
 * verified on a paid plan is not sendable on Free until it has been associated.
 */
describe('sending from a verified domain on the Free plan', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
  const db = (BaseRepository as any)._db;
  const FROM = 'news@vote-jane.org';
  let tenantId: string;
  let saved: Pick<typeof env, 'sendgridApiKey' | 'sendgridFreeTierSubuser'>;

  async function workspace(options: {
    plan: string;
    associated?: boolean;
    settings?: Record<string, string>;
  }): Promise<void> {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Policy', subscription_plan: options.plan }).execute();
    const domain = {
      domain: 'vote-jane.org',
      status: 'verified',
      ...(options.associated === undefined ? {} : { subuserAssociated: options.associated }),
    };
    const settings: Record<string, unknown> = {
      'communications.default_from_email': FROM,
      'communications.verified_domains': [domain],
      ...options.settings,
    };
    for (const [key, value] of Object.entries(settings)) {
      await db
        .insertInto('settings')
        .values({ tenant_id: tenantId, key, value: JSON.stringify(value) })
        .execute();
    }
  }

  /** Saving an address and sending from it must give the same answer. */
  async function maySend(): Promise<boolean> {
    const onSave = isSendableFromAddress(FROM, await loadFromAddressPolicy(db, tenantId));
    expect(await hasVerifiedSendingDomain(db, tenantId)).toBe(onSave);
    return onSave;
  }

  beforeEach(() => {
    saved = { sendgridApiKey: env.sendgridApiKey, sendgridFreeTierSubuser: env.sendgridFreeTierSubuser };
    env.sendgridApiKey = `SG.${'k'.repeat(30)}`;
    env.sendgridFreeTierSubuser = 'free-tier';
    tenantId = String(Math.floor(Math.random() * 100000000) + 10000000);
  });

  afterEach(async () => {
    Object.assign(env, saved);
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it.each([undefined, false])('refuses a domain that is not associated (%s)', async (associated) => {
    await workspace({ plan: 'free', associated });
    expect(await maySend()).toBe(false);
  });

  it('says that the domain is being set up, not that it is unverified', async () => {
    await workspace({ plan: 'free' });
    const refusal = await assertTenantMaySendNewsletter(db, tenantId, 1).then(
      () => '',
      (err: unknown) => (err as Error).message,
    );
    expect(refusal).toMatch(/vote-jane\.org.*Free plan.*Check DNS records/s);
    expect(refusal).not.toBe(DOMAIN_UNVERIFIED_MESSAGE);
  });

  it('accepts it once associated', async () => {
    await workspace({ plan: 'free', associated: true });
    expect(await maySend()).toBe(true);
  });

  it('accepts it on a paid plan', async () => {
    await workspace({ plan: 'movement' });
    expect(await maySend()).toBe(true);
  });

  it.each([
    ['its own API key', { 'communications.sendgrid_api_key': 'SG.own' }],
    ['its own subuser', { 'communications.sendgrid_subuser_username': 'jane' }],
  ])('accepts it for a workspace with %s', async (_label, settings) => {
    await workspace({ plan: 'free', settings });
    expect(await maySend()).toBe(true);
  });

  it.each(['sendgridFreeTierSubuser', 'sendgridApiKey'] as const)('accepts it when %s is not set up', async (key) => {
    env[key] = undefined;
    await workspace({ plan: 'free' });
    expect(await maySend()).toBe(true);
  });
});
