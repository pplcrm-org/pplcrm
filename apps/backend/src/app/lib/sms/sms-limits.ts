import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { operationsReport } from '../mail/messages/operations';
import { TransactionalEmailService } from '../mail/transactional-mail.service';
import { describeWait } from '../retry-wait';
import { inSavepoint } from '../savepoint';

/**
 * The limits on text messages, which Twilio charges for one by one: per day and per calendar month for
 * one workspace, and per day for all workspaces together. Days and months are in UTC, like the limits
 * on address lookups (`lib/gis/geocode-limits.ts`).
 *
 * The daily counts are rows in `rate_limits`; the monthly one is on the `tenants` row, because the rows
 * of `rate_limits` are deleted after two days. The operator can raise both limits of one workspace in
 * `tenants.sms_daily_limit` and `sms_monthly_limit` (deploy/PROD-CHECKLIST.md §9).
 */
export const SMS_PER_WORKSPACE_PER_DAY = 500;
export const SMS_PER_WORKSPACE_PER_MONTH = 1500;

/** The operator is told when a workspace has used this much of its month. */
const WARN_AT = 0.8;
const DAY_MS = 24 * 60 * 60 * 1000;
const ALL_WORKSPACES_KEY = 'sms:day:all';
const SAVEPOINT = 'sms_limits';

export type SmsLimitScope = 'workspace_day' | 'workspace_month' | 'all_workspaces_day';

export interface SmsLimitReached {
  scope: SmsLimitScope;
  /** When the count that is full starts again from zero. */
  endsAt: Date;
}

class SmsLimitError extends Error {
  constructor(public readonly reached: SmsLimitReached) {
    super(`SMS limit reached: ${reached.scope}`);
  }
}

function dayStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
}

function nextDayStart(now: Date): Date {
  return new Date(dayStart(now).getTime() + DAY_MS);
}

function monthStart(now: Date, monthsLater = 0): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthsLater, 1));
}

interface WorkspaceMonth {
  name: string;
  count: number;
  limit: number;
  dailyLimit: number;
}

/** Adds one to the workspace's count for the month, or returns null when it is full. */
async function addOneThisMonth(
  trx: Transaction<Models>,
  tenantId: string,
  now: Date,
): Promise<WorkspaceMonth | null | 'no-workspace'> {
  // The `date` column has no time zone, so the month is passed as text.
  const month = sql<Date>`${monthStart(now).toISOString().slice(0, 10)}::date`;
  const used = sql<number>`CASE WHEN sms_month = ${month} THEN sms_count ELSE 0 END`;
  // Locks the row, so texts of one workspace are counted one after another.
  const row = await trx
    .updateTable('tenants')
    .set({ sms_count: sql<number>`${used} + 1`, sms_month: month })
    .where('id', '=', tenantId)
    .returning(['name', 'sms_count', 'sms_monthly_limit', 'sms_daily_limit'])
    .executeTakeFirst();
  if (!row) return 'no-workspace';
  const limit = row.sms_monthly_limit ?? SMS_PER_WORKSPACE_PER_MONTH;
  if (row.sms_count > limit) return null;
  return {
    name: row.name,
    count: row.sms_count,
    limit,
    dailyLimit: row.sms_daily_limit ?? SMS_PER_WORKSPACE_PER_DAY,
  };
}

/** Adds one to a day's count and returns the new count. The caller undoes it when it is over the limit. */
async function addOneToday(trx: Transaction<Models>, key: string, now: Date): Promise<number> {
  const row = await trx
    .insertInto('rate_limits')
    .values({ key, window_start: dayStart(now), count: 1 })
    .onConflict((oc) => oc.columns(['key', 'window_start']).doUpdateSet({ count: sql<number>`rate_limits.count + 1` }))
    .returning('count')
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/**
 * Count one text against every limit, in the transaction that queues it. Returns null when it may be
 * queued. When a limit is reached it counts nothing, leaves the transaction usable and says which limit.
 *
 * Every caller changes the rows in the same order (workspace, its day, everybody's day), so two callers
 * cannot deadlock. The rows stay locked until the transaction ends, so queue the text last.
 */
export async function takeSms(
  trx: Transaction<Models>,
  tenantId: string | null,
  now: Date = new Date(),
): Promise<SmsLimitReached | null> {
  const refuse = (scope: SmsLimitScope): never => {
    throw new SmsLimitError({ scope, endsAt: scope === 'workspace_month' ? monthStart(now, 1) : nextDayStart(now) });
  };
  try {
    await inSavepoint(trx, SAVEPOINT, async () => {
      const notices: { subject: string; body: string }[] = [];
      if (tenantId) {
        const month = await addOneThisMonth(trx, tenantId, now);
        if (month === null) return refuse('workspace_month');
        if (month !== 'no-workspace') {
          const today = await addOneToday(trx, `sms:day:tenant:${tenantId}`, now);
          if (today > month.dailyLimit) refuse('workspace_day');
          notices.push(...workspaceNotices(tenantId, month, today));
        }
      }
      const everybody = await addOneToday(trx, ALL_WORKSPACES_KEY, now);
      const limit = env.smsDailyLimitAllWorkspaces;
      if (everybody > limit) refuse('all_workspaces_day');
      if (everybody === limit) {
        notices.push({
          subject: 'pplCRM ops: no more texts today for any workspace',
          body: `All workspaces together have queued ${limit} texts today, which is the limit. No more are sent until midnight UTC. To raise it, see "Text message limits" in deploy/PROD-CHECKLIST.md.`,
        });
      }
      // The count was written by this transaction and each number is written once, so each notice is
      // sent once for each limit.
      for (const notice of notices) await tellOperator(trx, notice);
    });
    return null;
  } catch (err) {
    if (err instanceof SmsLimitError) return err.reached;
    throw err;
  }
}

function workspaceNotices(tenantId: string, month: WorkspaceMonth, today: number): { subject: string; body: string }[] {
  const who = `${month.name} (tenant ${tenantId})`;
  const raise = 'To raise the limit, see "Text message limits" in deploy/PROD-CHECKLIST.md.';
  const notices: { subject: string; body: string }[] = [];
  if (month.count === month.limit) {
    notices.push({
      subject: `pplCRM ops: tenant ${tenantId} reached its monthly text limit`,
      body: `${who} has queued ${month.limit} texts this month, which is its limit. It sends no more until the first of next month (UTC). ${raise}`,
    });
  } else if (month.count === Math.ceil(month.limit * WARN_AT)) {
    notices.push({
      subject: `pplCRM ops: tenant ${tenantId} used ${WARN_AT * 100}% of its monthly texts`,
      body: `${who} has queued ${month.count} of its ${month.limit} texts this month. ${raise}`,
    });
  }
  if (today === month.dailyLimit) {
    notices.push({
      subject: `pplCRM ops: tenant ${tenantId} reached its daily text limit`,
      body: `${who} has queued ${month.dailyLimit} texts today, which is its limit. It sends no more until midnight UTC. ${raise}`,
    });
  }
  return notices;
}

async function tellOperator(trx: Transaction<Models>, notice: { subject: string; body: string }): Promise<void> {
  await new TransactionalEmailService().enqueueMail(
    { to: env.opsAlertEmail ?? env.postmarkFromEmail, audience: 'staff', ...operationsReport(notice) },
    trx,
  );
}

/** For staff who asked for a text and get none: which limit, and when texts work again. */
export function smsLimitMessage(reached: SmsLimitReached, now: Date = new Date()): string {
  const when = describeWait(reached.endsAt.getTime() - now.getTime());
  switch (reached.scope) {
    case 'workspace_day':
      return `Your workspace has reached its limit for text messages today. Try again ${when}.`;
    case 'workspace_month':
      return `Your workspace has reached its limit for text messages this month. Try again ${when}, or contact support to raise the limit.`;
    case 'all_workspaces_day':
      return `We can’t send more text messages today. Try again ${when}.`;
    default: {
      const never: never = reached.scope;
      return never;
    }
  }
}
