import type {
  CreateClickersListResultType,
  IAuthKeyPayload,
  MarketingEmailTopLinkType,
  NewsletterReportBounceType,
  NewsletterReportEngagedType,
  NewsletterReportLinkType,
  NewsletterReportType,
} from '../../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';

import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { isSendableFromAddress, loadFromAddressPolicy } from '../../../lib/mail/from-address-policy';
import { ListsService } from '../../lists/services/lists.service';
import { NewsletterService } from './newsletter-service.base';

/** One address's engagement with one newsletter: the rollup row and the raw-event totals added together. */
interface EmailEngagement {
  opens: number;
  clicks: number;
  links: number;
  hard: boolean;
  soft: boolean;
  dropped: boolean;
  reason: string | null;
  bouncedAt: Date | null;
  unsubscribed: boolean;
  spamReported: boolean;
  spamReportedAt: Date | null;
}

/** An address that bounced or was dropped, with which of the three it was. */
interface BounceEntry {
  email: string;
  e: EmailEngagement;
  kind: 'hard' | 'soft' | 'dropped';
}

/** How many bounced addresses the report page gets. The export asks for all of them, see `getBounces`. */
const MAX_BOUNCE_ROWS = 500;

/** Addresses per query when people are looked up by email: a query takes a limited number of values. */
const EMAILS_PER_QUERY = 5000;

/** The counts and rows `summariseTotals` works out for the end of the report. */
interface ReportTotals {
  hard: number;
  soft: number;
  dropped: number;
  unsubTotal: number;
  spamRows: NewsletterReportType['spam_reports']['rows'];
  spamTotal: number;
  clickers: EmailEngagement[];
}

/** Which kind of bounce an address had: hard wins over soft, soft over dropped; null when none. */
const bounceKind = (e: EmailEngagement): 'hard' | 'soft' | 'dropped' | null =>
  e.hard ? 'hard' : e.soft ? 'soft' : e.dropped ? 'dropped' : null;

type ReportPerson = NonNullable<NewsletterReportBounceType['person']>;

function toBounceRows(entries: BounceEntry[], people: Map<string, ReportPerson>): NewsletterReportBounceType[] {
  return entries.map((b) => ({
    email: b.email,
    kind: b.kind,
    reason: b.e.reason,
    occurred_at: b.e.bouncedAt,
    person: people.get(b.email.toLowerCase()) ?? null,
  }));
}

/** The addresses that bounced or were dropped, newest first. */
function bounceEntriesOf(byEmail: Map<string, EmailEngagement>): BounceEntry[] {
  return [...byEmail.entries()]
    .map(([email, e]) => ({ email, e, kind: bounceKind(e) }))
    .filter((b): b is BounceEntry => b.kind !== null)
    .sort((a, b) => (b.e.bouncedAt?.getTime() ?? 0) - (a.e.bouncedAt?.getTime() ?? 0));
}

/** A long address would push the date of the snapshot out of the description. */
const MAX_LINK_IN_DESCRIPTION = 200;

/**
 * The report totals: bounce counts by kind, unsubscribes, spam reports and the addresses that clicked.
 * Runs no query; the stored counters on the newsletter row are a floor for unsubscribes and spam reports.
 */
function summariseTotals(
  byEmail: Map<string, EmailEngagement>,
  bounceEntries: BounceEntry[],
  newsletter: Record<string, unknown>,
): ReportTotals {
  // --- totals ----------------------------------------------------------------
  const hard = bounceEntries.filter((b) => b.kind === 'hard').length;
  const soft = bounceEntries.filter((b) => b.kind === 'soft').length;
  const dropped = bounceEntries.filter((b) => b.kind === 'dropped').length;
  const unsubTotal = Math.max(
    [...byEmail.values()].filter((e) => e.unsubscribed).length,
    Number(newsletter['unsubscribe_count'] ?? 0),
  );
  const spamRows = [...byEmail.entries()]
    .filter(([, e]) => e.spamReported)
    .map(([email, e]) => ({ email: email || null, occurred_at: e.spamReportedAt }));
  const spamTotal = Math.max(spamRows.length, Number(newsletter['spam_complaint_count'] ?? 0));
  const clickers = [...byEmail.values()].filter((e) => e.clicks > 0);

  return { hard, soft, dropped, unsubTotal, spamRows, spamTotal, clickers };
}

export class NewsletterReportService extends NewsletterService {
  /**
   * Everything the newsletter report page renders in one call.
   *
   * Engagement detail lives in two places: raw `newsletter_events` (recent) and
   * the `person_newsletter_engagements` rollup (raw rows are aggregated into it
   * and deleted by the prune job). The two are disjoint by construction, so
   * per-email numbers are the sum of both sources.
   */
  public async getReport(tenant_id: string, id: string): Promise<NewsletterReportType> {
    const newsletter = (await this.getOneById({ tenant_id, id })) as Record<string, unknown> | undefined;
    if (!newsletter) throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');

    const byEmail = await this.loadEngagementByEmail(tenant_id, id);
    const { bounceEntries, bounceRows, mostEngaged } = await this.loadBouncesAndMostEngaged(tenant_id, byEmail);
    const sendDate = newsletter['send_date'] ? new Date(newsletter['send_date'] as string) : null;
    const { timelinePoints, opensIn24hPct } = await this.loadTimeline(tenant_id, id, sendDate);
    const allLinks = await this.loadLinks(tenant_id, id, newsletter);
    const { audienceLists, overlapRemoved, suppressedSkipped } = await this.loadAudience(tenant_id, id);
    const previousSends = await this.loadPreviousSends(tenant_id, id, newsletter, sendDate);
    const { fromName, fromEmail } = await this.loadSenderIdentity(tenant_id, newsletter);
    const { hard, soft, dropped, unsubTotal, spamRows, spamTotal, clickers } = summariseTotals(
      byEmail,
      bounceEntries,
      newsletter,
    );

    return {
      timeline: timelinePoints,
      opens_in_24h_pct: opensIn24hPct,
      bounces: { total: bounceEntries.length, hard, soft, dropped, rows: bounceRows },
      top_links: allLinks.slice(0, 6),
      tracked_links: allLinks.length,
      total_clicks: clickers.reduce((sum, e) => sum + e.clicks, 0),
      unique_clickers: clickers.length,
      most_engaged: mostEngaged,
      unsubscribes: { total: unsubTotal, reasons: unsubTotal > 0 ? [{ reason: null, count: unsubTotal }] : [] },
      spam_reports: { total: spamTotal, rows: spamRows },
      audience: { lists: audienceLists, overlap_removed: overlapRemoved, suppressed_skipped: suppressedSkipped },
      previous_sends: previousSends,
      from: fromName || fromEmail ? { name: fromName, email: fromEmail } : null,
    };
  }

  /** Every address of the newsletter that bounced or was dropped, newest first, matched to a CRM person by email. */
  public async getBounces(tenant_id: string, id: string): Promise<NewsletterReportBounceType[]> {
    const newsletter = await this.getOneById({ tenant_id, id });
    if (!newsletter) throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');

    const entries = bounceEntriesOf(await this.loadEngagementByEmail(tenant_id, id));
    const people = await this.loadPeopleByEmail(
      tenant_id,
      entries.map((entry) => entry.email),
    );
    return toBounceRows(entries, people);
  }

  /**
   * "Create list of N clickers" — a static snapshot list of every CRM person
   * whose address clicked this newsletter, so the next send can target the
   * people who acted on this one. With `url`, only the people who clicked that link.
   */
  public async createClickersList(
    auth: IAuthKeyPayload,
    id: string,
    url?: string,
  ): Promise<CreateClickersListResultType> {
    const tenant_id = auth.tenant_id;
    const newsletter = (await this.getOneById({ tenant_id, id })) as Record<string, unknown> | undefined;
    if (!newsletter) throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');

    const rawClickers = await this.eventsRepo.findClickerEmails({ tenant_id, newsletter_id: id, url });
    // The rollup keeps how often a person clicked, not on what.
    const rolledUpClickers =
      url === undefined ? await this.eventsRepo.findRolledUpClickerEmails({ tenant_id, newsletter_id: id }) : [];
    const emails = [
      ...new Set([...rawClickers, ...rolledUpClickers].map((r) => r.email.toLowerCase()).filter(Boolean)),
    ];
    if (emails.length === 0) {
      throw new BadRequestError(
        url === undefined
          ? 'No one has clicked this newsletter yet.'
          : 'We no longer know who clicked this link. Create a list of everyone who clicked the newsletter instead.',
      );
    }

    const persons = await this.getRepo().findPersonIdsByLowercasedEmail({ tenant_id, emails });
    const memberIds = [...new Set(persons.map((p) => String(p.id)))];
    if (memberIds.length === 0) {
      throw new BadRequestError('None of the clickers match a person in the CRM, so there is no one to add.');
    }

    const lists = new ListsService();
    const newsletterName = String(newsletter['name'] ?? 'newsletter');
    // Lists cap names at 100 chars — leave room for a " (n)" de-dup suffix.
    const baseName = `Clicked · ${newsletterName}`.slice(0, 90);
    const clicked =
      url === undefined ? `"${newsletterName}"` : `${url.slice(0, MAX_LINK_IN_DESCRIPTION)} in "${newsletterName}"`;
    const description = `People who clicked ${clicked} — snapshot taken ${new Date().toISOString().slice(0, 10)}.`;
    const campaignId = newsletter['campaign_id'] != null ? String(newsletter['campaign_id']) : undefined;

    const MAX_NAME_ATTEMPTS = 5;
    for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt++) {
      const name = attempt === 0 ? baseName : `${baseName} (${attempt + 1})`;
      try {
        const list = (await lists.addList(
          { name, description, object: 'people', is_dynamic: false, member_ids: memberIds, campaign_id: campaignId },
          auth,
        )) as Record<string, unknown>;
        return { id: String(list['id']), name, members: memberIds.length };
      } catch (err: unknown) {
        const isNameConflict = err instanceof TRPCError && err.code === 'CONFLICT';
        if (!isNameConflict || attempt === MAX_NAME_ATTEMPTS - 1) throw err;
      }
    }
    // Unreachable — the loop either returns or rethrows on its last attempt.
    throw new BadRequestError('We couldn’t find a free name for the list.');
  }

  /**
   * Per-address engagement for one newsletter, keyed by lower-case address: reads the raw events,
   * then the rollup, and adds the two together.
   */
  private async loadEngagementByEmail(tenant_id: string, id: string): Promise<Map<string, EmailEngagement>> {
    // --- per-email engagement, merged from raw events + the rollup ------------
    const rawAgg = await this.eventsRepo.aggregateEventsByEmail({ tenant_id, newsletter_id: id });

    const rollup = await this.eventsRepo.findEngagementRollup({ tenant_id, newsletter_id: id });

    const byEmail = new Map<string, EmailEngagement>();
    const entryFor = (email: string): EmailEngagement => {
      let e = byEmail.get(email);
      if (!e) {
        e = {
          opens: 0,
          clicks: 0,
          links: 0,
          hard: false,
          soft: false,
          dropped: false,
          reason: null,
          bouncedAt: null,
          unsubscribed: false,
          spamReported: false,
          spamReportedAt: null,
        };
        byEmail.set(email, e);
      }
      return e;
    };
    for (const r of rollup) {
      const e = entryFor(r.email);
      e.opens += Number(r.open_count);
      e.clicks += Number(r.click_count);
      e.hard = e.hard || r.hard_bounced;
      e.soft = e.soft || r.soft_bounced;
      e.unsubscribed = e.unsubscribed || r.has_unsubscribed;
      e.bouncedAt = e.bouncedAt ?? (r.bounced_at ? new Date(r.bounced_at as unknown as string) : null);
    }
    for (const r of rawAgg) {
      const e = entryFor(r.email);
      e.opens += Number(r.opens);
      e.clicks += Number(r.clicks);
      e.links += Number(r.links);
      e.hard = e.hard || r.hard_bounced;
      e.soft = e.soft || r.soft_bounced;
      e.dropped = e.dropped || r.dropped;
      e.reason = e.reason ?? r.bounce_reason;
      e.bouncedAt = e.bouncedAt ?? (r.bounced_at ? new Date(r.bounced_at as unknown as string) : null);
      e.unsubscribed = e.unsubscribed || r.unsubscribed;
      e.spamReported = e.spamReported || r.spam_reported;
      e.spamReportedAt =
        e.spamReportedAt ?? (r.spam_reported_at ? new Date(r.spam_reported_at as unknown as string) : null);
    }

    return byEmail;
  }

  /**
   * The bounced addresses (newest first, all of them in `bounceEntries`, the first 500 in
   * `bounceRows`) and the five most engaged addresses, each matched to a CRM person by email.
   */
  private async loadBouncesAndMostEngaged(
    tenant_id: string,
    byEmail: Map<string, EmailEngagement>,
  ): Promise<{
    bounceEntries: BounceEntry[];
    bounceRows: NewsletterReportBounceType[];
    mostEngaged: NewsletterReportEngagedType[];
  }> {
    // --- bounce rows, CRM-matched --------------------------------------------
    const bounceEntries = bounceEntriesOf(byEmail);
    const shownBounces = bounceEntries.slice(0, MAX_BOUNCE_ROWS);

    const engagedEntries = [...byEmail.entries()]
      .filter(([, e]) => e.opens + e.clicks > 0)
      .sort(([, a], [, b]) => b.clicks - a.clicks || b.opens - a.opens)
      .slice(0, 5);

    const people = await this.loadPeopleByEmail(tenant_id, [
      ...shownBounces.map((b) => b.email),
      ...engagedEntries.map(([email]) => email),
    ]);
    const bounceRows = toBounceRows(shownBounces, people);

    const mostEngaged: NewsletterReportEngagedType[] = engagedEntries.map(([email, e]) => ({
      email,
      opens: e.opens,
      clicks: e.clicks,
      links: e.links,
      person: people.get(email.toLowerCase()) ?? null,
    }));

    return { bounceEntries, bounceRows, mostEngaged };
  }

  /** The CRM person behind each address, keyed by lower-case address. Addresses without one are left out. */
  private async loadPeopleByEmail(tenant_id: string, addresses: string[]): Promise<Map<string, ReportPerson>> {
    const emails = [...new Set(addresses.map((address) => address.toLowerCase()))];
    const people = new Map<string, ReportPerson>();
    for (let i = 0; i < emails.length; i += EMAILS_PER_QUERY) {
      const matches = await this.getRepo().findPersonsByLowercasedEmail({
        tenant_id,
        emails: emails.slice(i, i + EMAILS_PER_QUERY),
      });
      for (const p of matches) {
        if (!p.email) continue;
        const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
        people.set(String(p.email).toLowerCase(), {
          id: String(p.id),
          public_id: p.public_id,
          name: name || 'Unnamed person',
        });
      }
    }
    return people;
  }

  /**
   * Opens and clicks per hour, and the share of all opens that came within 24 hours of `sendDate`
   * (null when there is no send date or no opens).
   */
  private async loadTimeline(
    tenant_id: string,
    id: string,
    sendDate: Date | null,
  ): Promise<{ timelinePoints: NewsletterReportType['timeline']; opensIn24hPct: number | null }> {
    // --- hourly timeline (raw events only — empty once pruned) ----------------
    const timeline = await this.eventsRepo.findHourlyOpenClickTimeline({ tenant_id, newsletter_id: id });
    const timelinePoints = timeline.map((t) => ({
      time: t.time_bucket,
      opens: Number(t.opens),
      clicks: Number(t.clicks),
    }));

    let opensIn24hPct: number | null = null;
    if (sendDate && timelinePoints.length > 0) {
      const cutoff = sendDate.getTime() + 24 * 60 * 60 * 1000;
      let within = 0;
      let total = 0;
      for (const t of timelinePoints) {
        total += t.opens;
        // A bucket is the start of its hour in UTC, as ISO text.
        if (new Date(t.time).getTime() <= cutoff) within += t.opens;
      }
      opensIn24hPct = total > 0 ? (within / total) * 100 : null;
    }

    return { timelinePoints, opensIn24hPct };
  }

  /**
   * Every link of the newsletter with its click count and, where still known, its distinct
   * clickers; most clicked first.
   */
  private async loadLinks(
    tenant_id: string,
    id: string,
    newsletter: Record<string, unknown>,
  ): Promise<NewsletterReportLinkType[]> {
    // --- links: stored top_links are authoritative for clicks (they survive
    // pruning); unique-people counts only exist while raw events do ------------
    const linkAgg = await this.eventsRepo.countClicksPerLink({ tenant_id, newsletter_id: id });
    const peopleByUrl = new Map(
      linkAgg.map((l) => [String(l.url), { clicks: Number(l.clicks), people: Number(l.people) }]),
    );

    let storedLinks: MarketingEmailTopLinkType[] = [];
    const rawTopLinks = newsletter['top_links'];
    if (Array.isArray(rawTopLinks)) {
      storedLinks = rawTopLinks as MarketingEmailTopLinkType[];
    } else if (typeof rawTopLinks === 'string' && rawTopLinks) {
      try {
        const parsed: unknown = JSON.parse(rawTopLinks);
        if (Array.isArray(parsed)) storedLinks = parsed as MarketingEmailTopLinkType[];
      } catch {
        storedLinks = [];
      }
    }
    const linkUrls = new Set<string>([...storedLinks.map((l) => l.url), ...peopleByUrl.keys()]);
    const allLinks: NewsletterReportLinkType[] = [...linkUrls]
      .map((url) => {
        const stored = storedLinks.find((l) => l.url === url);
        const raw = peopleByUrl.get(url);
        const clicks = Math.max(stored?.clicks ?? 0, raw?.clicks ?? 0);
        // A people count from a partial event window would understate — only
        // report it when the raw window still covers every recorded click.
        const people = raw && raw.clicks >= clicks ? raw.people : null;
        return { url, clicks, people };
      })
      .sort((a, b) => b.clicks - a.clicks);

    return allLinks;
  }

  /**
   * The lists the newsletter targets with their current member counts, how many included members
   * are in more than one included list, and how many are on the suppression list.
   */
  private async loadAudience(
    tenant_id: string,
    id: string,
  ): Promise<{
    audienceLists: NewsletterReportType['audience']['lists'];
    overlapRemoved: number;
    suppressedSkipped: number;
  }> {
    // --- audience composition (current list membership — see report footer) ---
    const audienceLists: { id: string; name: string; mode: 'include' | 'exclude'; members: number }[] = [];
    let overlapRemoved = 0;
    let suppressedSkipped = 0;
    const listRows = await this.getRepo().findTargetListsWithNames({ tenant_id, newsletter_id: id });
    const includeIds = listRows.filter((l) => l.mode === 'include').map((l) => String(l.id));
    if (listRows.length > 0) {
      const allIds = listRows.map((l) => String(l.id));
      const memberCounts = await this.getRepo().countMembersPerList({ tenant_id, list_ids: allIds });
      const membersByList = new Map(memberCounts.map((m) => [String(m.list_id), Number(m.members)]));
      for (const l of listRows) {
        audienceLists.push({
          id: String(l.id),
          name: String(l.name),
          mode: l.mode === 'exclude' ? 'exclude' : 'include',
          members: membersByList.get(String(l.id)) ?? 0,
        });
      }
      if (includeIds.length > 0) {
        const distinctRow = await this.getRepo().countDistinctMembersAcrossLists({ tenant_id, list_ids: includeIds });
        const includeSum = audienceLists.filter((l) => l.mode === 'include').reduce((sum, l) => sum + l.members, 0);
        overlapRemoved = Math.max(0, includeSum - Number(distinctRow?.distinct_members ?? 0));

        const suppressedRow = await this.getRepo().countSuppressedMembersAcrossLists({
          tenant_id,
          list_ids: includeIds,
        });
        suppressedSkipped = Number(suppressedRow?.suppressed ?? 0);
      }
    }

    return { audienceLists, overlapRemoved, suppressedSkipped };
  }

  /**
   * Up to the last five sends in the same campaign, oldest first, ending with this one; empty when
   * `sendDate` is null.
   */
  private async loadPreviousSends(
    tenant_id: string,
    id: string,
    newsletter: Record<string, unknown>,
    sendDate: Date | null,
  ): Promise<NewsletterReportType['previous_sends']> {
    // --- the last 5 sends in this campaign, ending with this one --------------
    let previousSends: NewsletterReportType['previous_sends'] = [];
    if (sendDate) {
      const campaignId = newsletter['campaign_id'];
      const prevRows = await this.getRepo().findPreviousSends({
        tenant_id,
        id,
        send_date: sendDate,
        campaign_id: campaignId != null ? String(campaignId) : null,
      });
      previousSends = prevRows.reverse().map((r) => {
        const delivered = Number(r.delivered_count ?? 0);
        const recipients = Number(r.total_recipients ?? 0);
        return {
          id: String(r.id),
          name: String(r.name),
          send_date: r.send_date ? new Date(r.send_date as unknown as string) : null,
          open_rate: Number(r.open_rate ?? 0),
          click_rate: Number(r.click_rate ?? 0),
          unsubscribe_rate: delivered > 0 ? (Number(r.unsubscribe_count ?? 0) / delivered) * 100 : 0,
          bounce_rate: recipients > 0 ? (Number(r.bounce_count ?? 0) / recipients) * 100 : 0,
        };
      });
    }

    return previousSends;
  }

  /**
   * The name and address the newsletter is sent from, by the rule of the send job (newsletter.handlers.ts):
   * the ones chosen for this newsletter, and the workspace's default for a part that was not chosen or for
   * an address that may not send. Null for a part that is not set either way.
   */
  private async loadSenderIdentity(
    tenant_id: string,
    newsletter: Record<string, unknown>,
  ): Promise<{ fromName: string | null; fromEmail: string | null }> {
    const chosen = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
    const chosenName = chosen(newsletter['from_name']);
    const chosenEmail = chosen(newsletter['from_email']).toLowerCase();
    const useChosenEmail =
      chosenEmail !== '' &&
      isSendableFromAddress(chosenEmail, await loadFromAddressPolicy(this.getRepo().db, tenant_id));

    const fromRows = await this.getRepo().findSettings({
      tenant_id,
      keys: ['communications.default_from_name', 'communications.default_from_email'],
    });
    const fromMap: Record<string, string> = {};
    for (const row of fromRows) {
      if (typeof row.value === 'string') fromMap[row.key] = row.value;
    }
    const fromName = chosenName || (fromMap['communications.default_from_name'] ?? null);
    const fromEmail = useChosenEmail ? chosenEmail : (fromMap['communications.default_from_email'] ?? null);

    return { fromName, fromEmail };
  }
}
