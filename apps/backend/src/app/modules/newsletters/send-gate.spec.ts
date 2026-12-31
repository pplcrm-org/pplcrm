import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import {
  assertTenantMaySendNewsletter,
  DOMAIN_UNVERIFIED_MESSAGE,
  loadSendingTenant,
  ORG_ADDRESS_MISSING_MESSAGE,
  PHONE_UNVERIFIED_MESSAGE,
  remainingSendAllowance,
  REPLY_TO_REQUIRED_MESSAGE,
  SENDING_PAUSED_MESSAGE,
  SENDING_PAYMENT_HOLD_MESSAGE,
  SENDING_SUSPENDED_MESSAGE,
} from './send-guards';
import { subscribeEveryone } from '../../lib/test-utils/subscribe-everyone';

/**
 * The check before a newsletter is queued, and the allowance the send job works with, on real rows.
 * The clock is fixed in the middle of a month, because the Free plan counts by calendar month.
 */
const NOW = new Date('2026-06-15T12:00:00Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('the check before a newsletter is sent', () => {
  const ctx = useTestTransaction();
  const savedDomain = env.sendgridSharedSendingDomain;
  let tenantId: string;

  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    env.sendgridSharedSendingDomain = 'send.pplcrm.test';
    tenantId = randomId();
    // A Free workspace that is past its first week and has everything a send needs.
    await db()
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Send check',
        slug: `t-${tenantId}`,
        subscription_plan: 'free',
        created_at: ago(30 * DAY),
        sending_phone_verified_at: ago(20 * DAY),
      })
      .execute();
    await set('communications.default_from_email', 'news@riverside.example');
    await set('communications.verified_domains', [{ domain: 'riverside.example', status: 'verified' }]);
    await set('organization.address', '12 Main St, Ottawa');
  });

  afterEach(() => {
    env.sendgridSharedSendingDomain = savedDomain;
    vi.useRealTimers();
  });

  async function set(key: string, value: unknown): Promise<void> {
    await db().deleteFrom('settings').where('tenant_id', '=', tenantId).where('key', '=', key).execute();
    await db()
      .insertInto('settings')
      .values({ tenant_id: tenantId, key, value: JSON.stringify(value) })
      .execute();
  }
  const change = (values: object): Promise<unknown> =>
    db().updateTable('tenants').set(values).where('id', '=', tenantId).execute();
  const alreadySent = (recipient_count: number, created_at: Date, tenant_id = tenantId): Promise<unknown> =>
    db()
      .insertInto('newsletter_send_log')
      .values({ tenant_id, newsletter_id: null, recipient_count, source: 'automation', created_at })
      .execute();
  const send = (recipients = 1): Promise<void> => assertTenantMaySendNewsletter(ctx.trx, tenantId, recipients);
  const allowance = async (): Promise<number> =>
    remainingSendAllowance(ctx.trx, await loadSendingTenant(ctx.trx, tenantId), NOW);

  async function anotherWorkspaceSent(recipients: number): Promise<void> {
    const other = randomId();
    await db().insertInto('tenants').values({ id: other, name: 'Another workspace' }).execute();
    await alreadySent(recipients, ago(MINUTE), other);
  }

  async function addSubscribers(count: number): Promise<void> {
    const [user, campaign, household] = [randomId(), randomId(), randomId()];
    const by = { tenant_id: tenantId, createdby_id: user, updatedby_id: user };
    await db()
      .insertInto('authusers')
      .values({ ...by, id: user, email: `u${user}@example.com`, password: 'x', first_name: 'Sam', verified: true })
      .execute();
    await db()
      .insertInto('campaigns')
      .values({ ...by, id: campaign, admin_id: user, name: 'Office' })
      .execute();
    await db()
      .insertInto('households')
      .values({ ...by, id: household, campaign_id: campaign })
      .execute();
    await sql`
      INSERT INTO persons (tenant_id, campaign_id, household_id, first_name, email, createdby_id, updatedby_id)
      SELECT ${tenantId}, ${campaign}, ${household}, 'P', 'p' || g || '@example.com', ${user}, ${user}
      FROM generate_series(1, ${count}::int) g`.execute(ctx.trx);
    await subscribeEveryone(ctx.trx, tenantId, user);
  }

  it('control: lets a workspace send that has a verified domain, an address and a phone number', async () => {
    await expect(send()).resolves.toBeUndefined();
  });

  describe('refuses', () => {
    it('a From address on a domain that is not verified', async () => {
      await set('communications.verified_domains', [{ domain: 'riverside.example', status: 'pending' }]);
      await expect(send()).rejects.toThrow(DOMAIN_UNVERIFIED_MESSAGE);
    });

    it('the pplCRM address without a Reply-to, which would bring the answers to us', async () => {
      await set('communications.default_from_email', `t-${tenantId}@send.pplcrm.test`);
      await expect(send()).rejects.toThrow(REPLY_TO_REQUIRED_MESSAGE);

      await set('communications.reply_to', '  ');
      await expect(send()).rejects.toThrow(REPLY_TO_REQUIRED_MESSAGE);

      await set('communications.reply_to', 'office@riverside.example');
      await expect(send()).resolves.toBeUndefined();
    });

    it.each([['no'], ['a blank']])('%s postal address, which the law requires in the footer', async (which) => {
      await set('organization.address', which === 'no' ? null : ' \n ');
      await expect(send()).rejects.toThrow(ORG_ADDRESS_MISSING_MESSAGE);
    });

    it.each(['free', 'movement'])('a %s workspace without a verified phone number', async (plan) => {
      await change({ subscription_plan: plan, sending_phone_verified_at: null });
      await expect(send()).rejects.toThrow(PHONE_UNVERIFIED_MESSAGE);
    });

    it.each([
      ['suspended', { suspended_at: ago(DAY) }, SENDING_SUSPENDED_MESSAGE],
      ['paused', { sending_paused_at: ago(DAY) }, SENDING_PAUSED_MESSAGE],
      ['unpaid', { subscription_plan: 'grassroots', subscription_status: 'past_due' }, SENDING_PAYMENT_HOLD_MESSAGE],
    ])('a workspace that is %s', async (_state, values, message) => {
      await change(values);
      await expect(send()).rejects.toThrow(message);
    });
  });

  it('refuses a Free workspace with more than 1,000 subscribers, and not one with exactly 1,000', async () => {
    await addSubscribers(1000);
    await expect(send()).resolves.toBeUndefined();

    const one = await db()
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .limit(1)
      .executeTakeFirst();
    await db()
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: one.campaign_id,
        household_id: one.household_id,
        email: 'one-more@example.com',
        createdby_id: one.createdby_id,
        updatedby_id: one.updatedby_id,
      })
      .execute();
    // A contact who is not subscribed counts for nothing.
    await expect(send()).resolves.toBeUndefined();
    await subscribeEveryone(ctx.trx, tenantId, one.createdby_id);
    await expect(send()).rejects.toThrow(/has 1,001 email subscribers.*up to 1,000/);
  });

  describe('in the first seven days of a Free workspace', () => {
    beforeEach(() => change({ created_at: ago(6 * DAY) }));

    it('100 emails go out in 24 hours, and not one more', async () => {
      await alreadySent(60, ago(23 * HOUR));
      await alreadySent(500, ago(25 * HOUR));
      await anotherWorkspaceSent(100);

      await expect(send(40)).resolves.toBeUndefined();
      await expect(send(41)).rejects.toThrow(/up to 100 emails per day.*41 recipients and 40 remain today/);
    });

    it('the job that sends has only the rest of the 100', async () => {
      await alreadySent(97, ago(23 * HOUR));
      expect(await allowance()).toBe(3);
    });

    it('control: the limit ends after the first week', async () => {
      await change({ created_at: ago(7 * DAY) });
      await alreadySent(97, ago(23 * HOUR));
      await expect(send(101)).resolves.toBeUndefined();
    });
  });

  describe('the monthly allowance', () => {
    it('lets the last email of the month out, and not one more', async () => {
      await alreadySent(1990, new Date('2026-06-01T00:00:00Z'));
      await alreadySent(2000, new Date('2026-05-31T23:59:59Z'));
      await anotherWorkspaceSent(2000);

      await expect(send(10)).resolves.toBeUndefined();
      await expect(send(11)).rejects.toThrow(/includes 2,000 newsletter emails per month and 10 remain until July 1/);
      expect(await allowance()).toBe(10);
    });

    it('leaves the job that sends nothing when it is used up', async () => {
      await alreadySent(2001, new Date('2026-06-01T00:00:00Z'));
      expect(await allowance()).toBe(0);
    });
  });

  it('the hourly limit counts what this workspace sent in the last 60 minutes', async () => {
    expect(await allowance()).toBe(500);

    await alreadySent(499, ago(59 * MINUTE));
    await alreadySent(500, ago(61 * MINUTE));
    await anotherWorkspaceSent(500);
    expect(await allowance()).toBe(1);

    await alreadySent(1, ago(MINUTE));
    expect(await allowance()).toBe(0);
  });
});
