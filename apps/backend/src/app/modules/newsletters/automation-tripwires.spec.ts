import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { applyAutomationTripwires } from './send-guards';

/**
 * The bounce and complaint limits for automation emails, on real rows: which emails, bounces and
 * complaints are counted. The arithmetic itself is tested in send-guards.spec.ts.
 */
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);
const randomId = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

interface Runs {
  bounced?: number;
  complained?: number;
  at?: Date;
  tenantId?: string;
}

describe('the bounce and complaint limits for automation emails', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let otherTenantId: string;
  let workflows: Record<string, string>;

  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;

  async function addWorkspace(): Promise<string> {
    const [id, userId, workflowId] = [randomId(), randomId(), randomId()];
    const audit = { tenant_id: id, createdby_id: userId, updatedby_id: userId };
    await db().insertInto('tenants').values({ id, name: 'Automation limits', subscription_plan: 'movement' }).execute();
    await db()
      .insertInto('authusers')
      .values({ ...audit, id: userId, email: `${userId}@example.com`, password: 'x', first_name: 'S', role: 'owner' })
      .execute();
    await db()
      .insertInto('workflows')
      .values({ ...audit, id: workflowId, name: 'Welcome', trigger_type: 'manual' })
      .execute();
    workflows[id] = workflowId;
    return id;
  }

  beforeEach(async () => {
    workflows = {};
    tenantId = await addWorkspace();
    otherTenantId = await addWorkspace();
  });

  async function signIn(tenant: string): Promise<void> {
    const user = await db().selectFrom('authusers').select('id').where('tenant_id', '=', tenant).executeTakeFirst();
    await db()
      .insertInto('sessions')
      .values({ session_id: `session-${tenant}`, user_id: user.id, tenant_id: tenant, ip_address: '127.0.0.1' })
      .execute();
  }

  const sent = (
    recipient_count: number,
    { source = 'automation', at = daysAgo(1), tenant = tenantId } = {},
  ): Promise<unknown> =>
    db()
      .insertInto('newsletter_send_log')
      .values({ tenant_id: tenant, source, recipient_count, created_at: at })
      .execute();

  async function runs({ bounced = 0, complained = 0, at = daysAgo(1), tenantId: tenant = tenantId }: Runs) {
    const row = { tenant_id: tenant, workflow_id: workflows[tenant], step_kind: 'send_email', status: 'success' };
    await db()
      .insertInto('workflow_runs')
      .values([
        ...Array.from({ length: bounced }, () => ({ ...row, bounced_at: at, spam_reported_at: null })),
        ...Array.from({ length: complained }, () => ({ ...row, bounced_at: null, spam_reported_at: at })),
      ])
      .execute();
  }

  async function outcome(): Promise<'open' | 'paused' | 'suspended'> {
    await applyAutomationTripwires(ctx.trx, tenantId);
    const tenant = await db()
      .selectFrom('tenants')
      .select(['sending_paused_at', 'suspended_at'])
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    if (tenant.suspended_at) return 'suspended';
    return tenant.sending_paused_at ? 'paused' : 'open';
  }

  it.each([
    { bounced: 5, complained: 0, expected: 'open' },
    { bounced: 6, complained: 0, expected: 'paused' },
    { bounced: 0, complained: 1, expected: 'open' },
    { bounced: 0, complained: 2, expected: 'suspended' },
  ])('$bounced bounces and $complained complaints of 100 emails: $expected', async (c) => {
    await sent(100);
    await runs(c);
    expect(await outcome()).toBe(c.expected);
  });

  it('the reason is stored, and a suspension signs out this workspace only', async () => {
    const reason = async (): Promise<string | null> =>
      (await db().selectFrom('tenants').select('sending_paused_reason').where('id', '=', tenantId).executeTakeFirst())
        .sending_paused_reason;
    const signedIn = async (): Promise<string[]> =>
      (
        await db()
          .selectFrom('sessions')
          .select('tenant_id')
          .where('tenant_id', 'in', [tenantId, otherTenantId])
          .execute()
      ).map((session: { tenant_id: string }) => String(session.tenant_id));
    await signIn(tenantId);
    await signIn(otherTenantId);

    await sent(100);
    await runs({ bounced: 6 });
    expect(await outcome()).toBe('paused');
    expect(await reason()).toBe('automation_hard_bounce_rate');
    expect(await signedIn()).toHaveLength(2);

    await runs({ complained: 2 });
    expect(await outcome()).toBe('suspended');
    expect(await signedIn()).toEqual([otherTenantId]);
  });

  it('fewer than 20 emails are too few to judge', async () => {
    await sent(19);
    await runs({ bounced: 19 });
    expect(await outcome()).toBe('open');

    await sent(1);
    expect(await outcome()).toBe('paused');
  });

  it('newsletter emails do not make the share of automation bounces look smaller', async () => {
    await sent(100);
    await sent(10_000, { source: 'newsletter' });
    await runs({ bounced: 6 });
    expect(await outcome()).toBe('paused');
  });

  it('the emails of another workspace do not make the share look smaller', async () => {
    await sent(100);
    await sent(10_000, { tenant: otherTenantId });
    await runs({ bounced: 6 });
    expect(await outcome()).toBe('paused');
  });

  it('the bounces and complaints of another workspace do not count', async () => {
    await sent(100);
    await runs({ bounced: 50, complained: 50, tenantId: otherTenantId });
    expect(await outcome()).toBe('open');
  });

  it('only the last seven days count, for emails and for bounces', async () => {
    await sent(100);
    await runs({ bounced: 50, complained: 50, at: daysAgo(8) });
    expect(await outcome()).toBe('open');

    await sent(10_000, { at: daysAgo(8) });
    await runs({ bounced: 6, at: daysAgo(6) });
    expect(await outcome()).toBe('paused');
  });
});
