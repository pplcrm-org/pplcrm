import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { z } from 'zod';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../env';
import type { EventSource, SourceFailure } from '../lib/jobs/missed-event-checks';
import { DAY_MS } from '../lib/jobs/reschedule';
import { isValidSendgridKey } from '../lib/mail/sendgrid-whitelabel.service';

/**
 * SendGrid tries to deliver an event for 24 hours. This reads its lists of bounced addresses and spam
 * complaints and suppresses the addresses whose event did not arrive.
 *
 * The lists hold an address and a time, but not the newsletter or the workspace. So an address is
 * suppressed in the workspaces that emailed it lately through the same SendGrid account; SendGrid itself
 * refuses to send to it for all of those. What needs the newsletter cannot be made up for: the numbers in
 * its report, and the limits that pause a workspace with many bounces.
 *
 * Two lists are left out on purpose. `blocks` holds temporary refusals, which suppress nobody. pplCRM does
 * not use SendGrid's unsubscribe list (newsletter-mail.service.ts turns its link off), and an unsubscribe
 * belongs to one organization, which that list does not name.
 */
const LISTS = [
  { path: 'bounces', reason: 'hard_bounce' },
  { path: 'spam_reports', reason: 'spam_complaint' },
] as const;

const API_URL = 'https://api.sendgrid.com/v3/suppression';
const REQUEST_TIMEOUT_MS = 30_000;
/** The most SendGrid gives in one answer. */
const PAGE_SIZE = 500;
/** How long before the period a workspace may have emailed an address to be held responsible for it. */
const SENT_WITHIN_MS = 30 * DAY_MS;

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;

const API_KEY_KEY = 'communications.sendgrid_api_key';
const SUBUSER_KEY = 'communications.sendgrid_subuser_username';

const entriesSchema = z.array(z.object({ email: z.string(), created: z.number() }));
type ListEntry = z.infer<typeof entriesSchema>[number];

class SendGridListError extends Error {
  constructor(
    public readonly status: number | null,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'SendGridListError';
  }
}

/** The account that sent the emails, and which workspaces send through it. */
interface SendGridAccount {
  apiKey: string;
  subuser?: string;
  /** One workspace with a key or a subuser of its own; null for the accounts that the others share. */
  tenantId: string | null;
  /** Of the accounts that workspaces share: only the Free plan, or only the others. Not set: every plan. */
  plan?: 'free' | 'paid';
}

/**
 * The SendGrid accounts that the send jobs use (newsletter.handlers.ts, automation-sender.ts): the platform's,
 * the shared one of the Free plan, and that of each workspace with its own key or subuser.
 */
export async function missedSendGridEventSources(db: Kysely<Models>): Promise<EventSource[]> {
  const own = await workspacesWithOwnAccount(db);
  const others = [...own.keys()];
  const sources: EventSource[] = [];
  if (isValidSendgridKey(env.sendgridApiKey)) {
    const apiKey = env.sendgridApiKey;
    const subuser = env.sendgridFreeTierSubuser;
    // Without the subuser the Free plan sends through the platform's own account too.
    const plan = subuser ? 'paid' : undefined;
    sources.push(source(db, 'platform', { apiKey, tenantId: null, plan }, others));
    if (subuser) {
      sources.push(source(db, 'free plan subuser', { apiKey, subuser, tenantId: null, plan: 'free' }, others));
    }
  }
  for (const [tenantId, { key, subuser }] of own) {
    const apiKey = key ?? env.sendgridApiKey;
    if (isValidSendgridKey(apiKey)) {
      sources.push(source(db, `workspace ${tenantId}`, { apiKey, subuser, tenantId }, []));
    }
  }
  return sources;
}

async function workspacesWithOwnAccount(db: Kysely<Models>): Promise<Map<string, { key?: string; subuser?: string }>> {
  // eslint-disable-next-line local/no-unscoped-db-query -- the job reads the lists of all workspaces
  const rows = await db
    .selectFrom('settings')
    .select(['tenant_id', 'key', 'value'])
    .where('key', 'in', [API_KEY_KEY, SUBUSER_KEY])
    .execute();
  const own = new Map<string, { key?: string; subuser?: string }>();
  for (const row of rows) {
    const value: unknown = row.value;
    if (typeof value !== 'string' || value.trim() === '') continue;
    const tenantId = String(row.tenant_id);
    own.set(tenantId, { ...own.get(tenantId), [row.key === API_KEY_KEY ? 'key' : 'subuser']: value });
  }
  return own;
}

function source(
  db: Kysely<Models>,
  name: string,
  account: SendGridAccount,
  exceptTenantIds: readonly string[],
): EventSource {
  return {
    name,
    reportRefusal: true,
    forgets: false,
    explain,
    recover: async ({ from, to }, done) => {
      const sentSince = new Date(from.getTime() - SENT_WITHIN_MS);
      let found = 0;
      for (const { path, reason } of LISTS) {
        for (let offset = 0; ; offset += PAGE_SIZE) {
          const entries = await readList(path, account, from, to, offset);
          found += await suppressMissing(db, entries, reason, { account, exceptTenantIds, sentSince });
          if (entries.length < PAGE_SIZE) break;
        }
      }
      await done(to, found);
    },
  };
}

async function readList(
  path: string,
  { apiKey, subuser }: SendGridAccount,
  from: Date,
  to: Date,
  offset: number,
): Promise<ListEntry[]> {
  const query = new URLSearchParams({
    start_time: String(Math.floor(from.getTime() / 1000)),
    end_time: String(Math.floor(to.getTime() / 1000)),
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  let response: Response;
  try {
    response = await fetch(`${API_URL}/${path}?${query.toString()}`, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(subuser ? { 'on-behalf-of': subuser } : {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new SendGridListError(null, 'SendGrid could not be reached', { cause: err });
  }
  if (!response.ok) {
    throw new SendGridListError(response.status, `SendGrid answered ${response.status} for the list "${path}"`);
  }
  const entries = entriesSchema.safeParse(await response.json());
  if (!entries.success) {
    throw new SendGridListError(response.status, `SendGrid sent an unknown answer for the list "${path}"`);
  }
  return entries.data;
}

/**
 * Suppresses the listed addresses in the workspaces that emailed them, and returns how many addresses were
 * new. When one of those workspaces already has the suppression, the event arrived, and nothing is added.
 */
async function suppressMissing(
  db: Kysely<Models>,
  entries: readonly ListEntry[],
  reason: (typeof LISTS)[number]['reason'],
  sent: { account: SendGridAccount; exceptTenantIds: readonly string[]; sentSince: Date },
): Promise<number> {
  const occurredAt = new Map(
    entries.map(({ email, created }) => [email.trim().toLowerCase(), new Date(created * 1000)]),
  );
  if (occurredAt.size === 0) return 0;
  const emails = [...occurredAt.keys()];
  const senders = await findSenders(db, emails, sent);
  if (senders.length === 0) return 0;

  const known = await db
    .selectFrom('email_suppressions')
    .select('email')
    .distinct()
    .where('tenant_id', 'in', [...new Set(senders.map((row) => row.tenant_id))])
    .where('email', 'in', emails)
    .where('reason', '=', reason)
    .execute();
  const arrived = new Set(known.map((row) => row.email));
  const missing = senders.filter((row) => !arrived.has(row.email));
  if (missing.length === 0) return 0;

  const added = await db
    .insertInto('email_suppressions')
    .values(missing.map(({ tenant_id, email }) => ({ tenant_id, email, reason, occurred_at: occurredAt.get(email) })))
    .onConflict((oc) => oc.columns(['tenant_id', 'email', 'reason']).doNothing())
    .returning('email')
    .execute();
  return new Set(added.map((row) => row.email)).size;
}

/** The workspaces that sent a newsletter or an automation email to these addresses since `sentSince`. */
async function findSenders(
  db: Kysely<Models>,
  emails: readonly string[],
  sent: { account: SendGridAccount; exceptTenantIds: readonly string[]; sentSince: Date },
): Promise<{ tenant_id: string; email: string }[]> {
  const { account, exceptTenantIds, sentSince } = sent;
  const free = sql<boolean>`t.subscription_plan = 'free'`;
  const ofPlan = (column: string) =>
    account.plan === undefined
      ? sql<boolean>`true`
      : sql<boolean>`EXISTS (
          SELECT 1 FROM tenants t
          WHERE t.id = ${sql.ref(column)} AND ${account.plan === 'free' ? free : sql<boolean>`NOT (${free})`}
        )`;
  const ofAccount = (column: string) =>
    account.tenantId !== null
      ? sql<boolean>`${sql.ref(column)} = ${account.tenantId}`
      : sql<boolean>`${sql.ref(column)} <> all(${[...exceptTenantIds]}::bigint[]) AND ${ofPlan(column)}`;
  // A resend keeps no addresses of its own: they are those of the newsletter it repeats.
  const result = await sql<{ tenant_id: string; email: string }>`
    SELECT r.tenant_id, r.email
    FROM newsletters n
    JOIN newsletter_recipients r
      ON r.tenant_id = n.tenant_id AND r.newsletter_id = COALESCE(n.resend_of_id, n.id)
    WHERE COALESCE(n.send_date, n.updated_at) >= ${sentSince}
      AND r.email = ANY(${[...emails]}::text[])
      AND ${ofAccount('n.tenant_id')}
    UNION
    SELECT p.tenant_id, lower(p.email)
    FROM workflow_runs w
    JOIN persons p ON p.tenant_id = w.tenant_id AND p.id = w.person_id
    WHERE w.created_at >= ${sentSince}
      AND w.step_kind = 'send_email'
      AND w.status = 'success'
      AND p.email = ANY(${[...emails]}::text[])
      AND ${ofAccount('w.tenant_id')}
  `.execute(db);
  return result.rows.map((row) => ({ tenant_id: String(row.tenant_id), email: row.email }));
}

function explain(err: unknown): SourceFailure {
  if (!(err instanceof SendGridListError)) {
    // The message of a database error can hold addresses.
    return { kind: 'failed', message: 'the addresses could not be stored, see the log' };
  }
  const { message, status } = err;
  if (status === HTTP_UNAUTHORIZED || status === HTTP_FORBIDDEN) {
    return { kind: 'refused', message: `${message}. The API key needs read access to suppressions` };
  }
  const isOutage = status === null || status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR;
  return { kind: isOutage ? 'unavailable' : 'failed', message };
}
