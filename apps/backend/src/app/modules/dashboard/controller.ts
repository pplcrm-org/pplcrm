import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import { calculateWorkingTimeMs } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { localDateIn, localDateStartUtc } from '../../lib/local-time';
import { checkRateLimit } from '../../lib/rate-limiter';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { settingsMapFrom, slaPolicyFrom } from '../../lib/sla-policy';
import { IN_FIELD_WINDOW_MS } from '../canvassing/controller';
import { DonationsRepo } from '../donations/repositories/donations.repo';
import { SettingsRepo } from '../settings/repositories/settings.repo';
import {
  dashboardRefreshPending,
  enqueueDashboardStatsRefresh,
  readLatestDashboardSnapshot,
} from './dashboard-stats.service';
import type { BreachedEmailCandidate } from './repositories/dashboard.repo';
import { DashboardRepo } from './repositories/dashboard.repo';

/** Manual snapshot refreshes per tenant per window — the button is coalesced anyway; this stops a held-down key. */
const REFRESH_RATE_LIMIT = 3;
const REFRESH_RATE_WINDOW_MS = 5 * 60 * 1000;

const MS_PER_HOUR = 1000 * 60 * 60;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** How far back the "New contacts" chart reaches. */
const GROWTH_WINDOW_DAYS = 30;

interface BreachedEmail {
  id: string;
  from_email: string | null;
  subject: string | null;
  created_at: Date | string;
  assigned_to: string | null;
  assignee_name: string | null;
  working_time_hours: number;
}

interface BreachedTask {
  id: string;
  name: string;
  created_at: Date | string;
  assigned_to: string | null;
  assignee_name: string | null;
  working_time_hours: number;
}

/**
 * Dashboard reads, split live/snapshot (REVIEW6 T1-3).
 *
 * LIVE (computed here, every call, always bounded): open-inbox counts per assignee, the oldest
 * unassigned email, and the two SLA-breach lists. "Bounded" is structural, not hopeful — the open
 * queries read only `status='open'` rows, and every breach candidate set carries a calendar-age
 * pre-filter in SQL (`created_at <= now() - SLA`), which can never miss a breach because
 * working-hours age is always ≤ calendar age. The working-hours arithmetic then runs only on the
 * survivors.
 *
 * SNAPSHOT (read here, computed by the `refresh_dashboard_stats*` background jobs): windowed
 * closed counts and the first-response / time-to-close averages — see dashboard-stats.service.ts.
 * The only write this controller ever queues from a read path is the one-time "no snapshot exists
 * yet" bootstrap, which is coalesced.
 *
 * The old implementation read every inbox email, task, close-activity row, and sent-email
 * recipient the tenant ever had, on every page view. Nothing here may reintroduce an unbounded
 * read; the specs pin the SQL shapes.
 */
export class DashboardController {
  private readonly dashboardRepo = new DashboardRepo();

  private get db() {
    return BaseRepository.dbInstance;
  }

  private async loadSla(tenant_id: string) {
    const settingsRows = await new SettingsRepo().getAllForTenant(tenant_id);
    return slaPolicyFrom(settingsMapFrom(settingsRows));
  }

  /**
   * Open inbox emails older (calendar) than the SLA, each with its first-response times resolved
   * in the same query. Limited to `campaignId`, as in the inbox (§15).
   */
  private async breachedEmailCandidates(
    tenant_id: string,
    campaignId: string | null,
    emailSlaMs: number,
  ): Promise<BreachedEmailCandidate[]> {
    const cutoff = new Date(Date.now() - emailSlaMs);
    return this.dashboardRepo.findBreachedEmailCandidates(tenant_id, campaignId, cutoff);
  }

  /** Same rule as always: breached = past the working-hours SLA with no first response of any kind. */
  private breachedEmailsFrom(
    candidates: BreachedEmailCandidate[],
    sla: Awaited<ReturnType<DashboardController['loadSla']>>,
    userMap: Map<string, string>,
  ): BreachedEmail[] {
    const emailSlaMs = sla.emailSlaHours * MS_PER_HOUR;
    const now = new Date();
    const breached: BreachedEmail[] = [];
    for (const email of candidates) {
      const createdAt = new Date(email.created_at);
      const responseTimes = [email.first_comment_at, email.first_outbound_at]
        .filter((t): t is Date => t != null)
        .map((t) => new Date(t).getTime())
        .filter((t) => t > createdAt.getTime());
      if (responseTimes.length > 0) continue;

      const workingTimeMs = calculateWorkingTimeMs(
        createdAt,
        now,
        sla.workingDays,
        sla.workingHoursStart,
        sla.workingHoursEnd,
        sla.timeZone,
      );
      if (workingTimeMs <= emailSlaMs) continue;

      breached.push({
        id: email.id,
        from_email: email.from_email,
        subject: email.subject || null,
        created_at: email.created_at,
        assigned_to: email.assigned_to,
        assignee_name: email.assigned_to ? userMap.get(email.assigned_to) || null : null,
        working_time_hours: Math.round(workingTimeMs / MS_PER_HOUR),
      });
    }
    breached.sort((a, b) => b.working_time_hours - a.working_time_hours);
    return breached;
  }

  /** Open tasks past the working-hours SLA; candidates pre-filtered by calendar age in SQL. */
  private async breachedTasksList(
    tenant_id: string,
    sla: Awaited<ReturnType<DashboardController['loadSla']>>,
    userMap: Map<string, string>,
  ): Promise<BreachedTask[]> {
    const taskSlaMs = sla.taskSlaHours * MS_PER_HOUR;
    const cutoff = new Date(Date.now() - taskSlaMs);
    const openTasks = await this.dashboardRepo.findOpenTasksCreatedBefore(tenant_id, cutoff);

    const now = new Date();
    const breached: BreachedTask[] = [];
    for (const task of openTasks) {
      const workingTimeMs = calculateWorkingTimeMs(
        new Date(task.created_at),
        now,
        sla.workingDays,
        sla.workingHoursStart,
        sla.workingHoursEnd,
        sla.timeZone,
      );
      if (workingTimeMs <= taskSlaMs) continue;
      breached.push({
        id: String(task.id),
        name: task.name,
        created_at: task.created_at,
        assigned_to: task.assigned_to,
        assignee_name: task.assigned_to ? userMap.get(task.assigned_to) || null : null,
        working_time_hours: Math.round(workingTimeMs / MS_PER_HOUR),
      });
    }
    breached.sort((a, b) => b.working_time_hours - a.working_time_hours);
    return breached;
  }

  private async loadUserMap(tenant_id: string) {
    const users = await this.dashboardRepo.listUserNames(tenant_id);
    const userMap = new Map<string, string>();
    for (const u of users) {
      userMap.set(String(u.id), `${u.first_name || ''} ${u.last_name || ''}`.trim());
    }
    return { users, userMap };
  }

  /**
   * New contacts per day on the workspace's clock, oldest first, one entry from 30 days ago to today: the
   * chart spaces its points evenly, so a missing date would misplace the rest. That is 31 dates, the
   * first one partial. Empty when nobody was added, which is what makes the page say so.
   */
  private async contactsGrowth(tenant_id: string, timeZone: string): Promise<{ date: string; count: number }[]> {
    const now = new Date();
    const today = localDateIn(now, timeZone);
    const days = Array.from({ length: GROWTH_WINDOW_DAYS + 1 }, (_, i) => {
      const day = today.day - GROWTH_WINDOW_DAYS + i;
      return {
        date: new Date(Date.UTC(today.year, today.month - 1, day)).toISOString().slice(0, 10),
        start: localDateStartUtc(today.year, today.month, day, timeZone),
      };
    });
    const rows = await this.dashboardRepo.countNewContactsByDay(
      tenant_id,
      new Date(now.getTime() - GROWTH_WINDOW_DAYS * MS_PER_DAY),
      days.map((day) => day.start),
    );
    if (rows.length === 0) return [];
    const counts = new Map(rows.map((r) => [Number(r.day), Number(r.count)]));
    return days.map(({ date }, i) => ({ date, count: counts.get(i + 1) ?? 0 }));
  }

  /**
   * The campaign whose records a count includes, or null for all: the only one of a caller limited to
   * one, else the campaign selected in the web app.
   */
  private countedCampaign(selected: string | undefined): string | null {
    return pinnedCampaignId() ?? (selected || null);
  }

  /**
   * `selectedCampaignId` is the campaign an Admin works in. A count whose link opens a page of the
   * selected campaign (inbox, newsletters, delivery requests) includes that campaign only, so it agrees
   * with the page. The canvassing and donation pages show every campaign to an Admin, and so do their
   * counts; the statistics are about the whole workspace.
   */
  public async getStats(auth: IAuthKeyPayload, selectedCampaignId?: string) {
    const tenant_id = auth.tenant_id;
    const sla = await this.loadSla(tenant_id);
    const { taskSlaHours, emailSlaHours } = sla;
    const emailSlaMs = emailSlaHours * MS_PER_HOUR;
    const campaignPin = pinnedCampaignId();
    const campaignId = this.countedCampaign(selectedCampaignId);

    const { users, userMap } = await this.loadUserMap(tenant_id);

    // The live working set: open inbox emails only, aggregated in SQL. Loading the rows to
    // count them in a loop shipped every open conversation into Node per page view — three
    // integers' worth of information at fifty thousand rows' cost (REVIEW7 A1). `detached_at`
    // matches the inbox's own counts: a message archived upstream is invisible there, so the
    // dashboard must not keep counting it (REVIEW7 A10).
    const openRows = await this.dashboardRepo.countOpenInboxEmailsByAssignee(tenant_id, campaignPin, campaignId);

    const openCountByUser = new Map<string, number>();
    let unassignedCount = 0;
    let totalOpenCount = 0;
    // Compared with the closed emails of the statistics, which cover all campaigns.
    let statisticsOpenCount = 0;
    let oldestUnassignedCreatedAt: Date | null = null;
    for (const row of openRows) {
      const cnt = Number(row.cnt || 0);
      const cntAll = Number(row.cnt_all || 0);
      totalOpenCount += cnt;
      statisticsOpenCount += cntAll;
      if (row.assigned_to == null) {
        unassignedCount = cnt;
        oldestUnassignedCreatedAt = row.oldest ? new Date(row.oldest) : null;
      } else {
        openCountByUser.set(String(row.assigned_to), cntAll);
      }
    }

    // 5.1 Oldest unassigned open inbox email → the "waiting for an owner" next-action card
    // (age since arrival + how long until the first-response SLA is due, in working time).
    let oldestUnassignedAgeHours: number | null = null;
    let firstResponseDueHours: number | null = null;
    if (oldestUnassignedCreatedAt) {
      oldestUnassignedAgeHours = (Date.now() - oldestUnassignedCreatedAt.getTime()) / MS_PER_HOUR;
      const workedMs = calculateWorkingTimeMs(
        oldestUnassignedCreatedAt,
        new Date(),
        sla.workingDays,
        sla.workingHoursStart,
        sla.workingHoursEnd,
        sla.timeZone,
      );
      firstResponseDueHours = Math.max(0, (emailSlaMs - workedMs) / MS_PER_HOUR);
    }

    // Live SLA breaches, both kinds, calendar-pre-filtered in SQL.
    const emailCandidates = await this.breachedEmailCandidates(tenant_id, campaignId, emailSlaMs);
    const breachedEmails = this.breachedEmailsFrom(emailCandidates, sla, userMap);
    const breachedTasks = await this.breachedTasksList(tenant_id, sla, userMap);

    const emailBreachByUser = new Map<string, number>();
    let unassignedEmailSlaBreaches = 0;
    for (const b of breachedEmails) {
      if (b.assigned_to == null) unassignedEmailSlaBreaches++;
      else emailBreachByUser.set(b.assigned_to, (emailBreachByUser.get(b.assigned_to) ?? 0) + 1);
    }
    const taskBreachByUser = new Map<string, number>();
    let unassignedTaskSlaBreaches = 0;
    for (const b of breachedTasks) {
      if (b.assigned_to == null) unassignedTaskSlaBreaches++;
      else taskBreachByUser.set(b.assigned_to, (taskBreachByUser.get(b.assigned_to) ?? 0) + 1);
    }

    // 5. Contacts Growth (Last 30 days) — already bounded.
    const contactsGrowth = await this.contactsGrowth(tenant_id, sla.timeZone);

    // 5.2 Latest unsent (draft) newsletter → "ready to send" next-action card + briefing clause.
    const draftRow = await this.dashboardRepo.findLatestDraftNewsletter(tenant_id, campaignId);
    const draftNewsletter = draftRow
      ? { id: String(draftRow.id), name: draftRow.name, total_recipients: Number(draftRow.total_recipients || 0) }
      : null;

    // 5.3 Upcoming volunteer events → "coming up" list (real rows only; empty state otherwise).
    const upcomingRows = await this.dashboardRepo.findUpcomingVolunteerEvents(tenant_id, new Date());
    const upcomingEvents = upcomingRows.map((e) => ({
      id: String(e.id),
      name: e.name,
      start_time: new Date(e.start_time).toISOString(),
      capacity: e.capacity == null ? null : Number(e.capacity),
      location_address: e.location_address ?? null,
    }));

    // 5.4 Field operations: three cheap tenant-scoped counts over turf_knocks. The card
    // only renders for workspaces whose plan and modules allow field ops (decided in the
    // frontend with the sidebar's own gating), but the counts are computed unconditionally —
    // a workspace with no knocks pays for an index scan over zero rows.
    //
    // 'cleared' rows are the append-only "outcome toggled off" markers, not visits, so neither they
    // nor the results they undid count as doors or conversations; counting them made the dashboard
    // disagree with the canvassing page (REVIEW7 A4). Conversations count
    // DISTINCT households for the same reason — the canvassing page reasons per door, not per
    // knock row. The turfs join carries the campaign pin: a campaign-pinned Editor sees their
    // campaign's numbers, matching what the canvassing page will show on click-through
    // (REVIEW7 A5).
    const inFieldHours = IN_FIELD_WINDOW_MS / MS_PER_HOUR;
    const knockRow = await this.dashboardRepo.countRecentKnocks(tenant_id, campaignPin, inFieldHours);
    // 5.5 Turf coverage: doors knocked at least once vs total doors across live (non-retired)
    // turfs — the same numerator/denominator the canvassing turf list derives per turf, rolled
    // up. All-time per door (a door reached in week one stays covered), unlike the 7-day
    // activity counts above. Campaign-pinned like them (REVIEW7 A5 reasoning applies).
    const coverageRow = await this.dashboardRepo.countTurfDoorCoverage(tenant_id, campaignPin);

    // 5.6 Signs delivered in the last 7 days. Deliveries through a route stop carry the honest
    // acted_at timestamp; a direct flip (staff or canvasser with no pending stop) has only the
    // request row's updated_at — good enough for a 7-day activity tile. The NOT EXISTS keeps
    // each request counted once whichever path delivered it.
    const signStops = await this.dashboardRepo.countSignsDeliveredByStop(tenant_id, campaignId);
    const signDirect = await this.dashboardRepo.countSignsDeliveredDirectly(tenant_id, campaignId);

    const field = {
      doorsKnocked7d: Number(knockRow?.doors ?? 0),
      conversations7d: Number(knockRow?.conversations ?? 0),
      turfsKnockingNow: Number(knockRow?.in_field ?? 0),
      turfDoorsTotal: Number(coverageRow?.total ?? 0),
      turfDoorsKnocked: Number(coverageRow?.knocked ?? 0),
      signsDelivered7d: Number(signStops?.n ?? 0) + Number(signDirect?.n ?? 0),
    };

    // 5.7 Money this month, from the same repo query the Donations page tiles use — so the two
    // screens can never disagree. It honours the caller's campaign pin itself.
    const ledger = await new DonationsRepo().getLedgerSummary(tenant_id, 'all');
    const donations = {
      thisMonthCents: ledger.thisMonthCents,
      thisMonthCount: ledger.thisMonthCount,
      thisMonthByCurrency: ledger.byCurrency
        .filter((row) => row.thisMonthCount > 0)
        .map((row) => ({ currency: row.currency, cents: row.thisMonthCents })),
    };

    // The snapshot half. A workspace that has never had one computed gets a coalesced bootstrap
    // enqueue — the ONE deliberate exception to "reads never trigger a refresh". Rate-limited
    // like the manual button: the enqueue is an idempotent upsert, but eight simultaneous first
    // visitors queuing eight identical jobs is still wasted work (REVIEW7 A9). Hitting the
    // limit skips the enqueue rather than failing the read.
    const snapshot = await readLatestDashboardSnapshot(this.db, tenant_id);
    let refreshPending = await dashboardRefreshPending(this.db, tenant_id);
    if (!snapshot && !refreshPending) {
      try {
        checkRateLimit(`dashboardStatsBootstrap:${tenant_id}`, REFRESH_RATE_LIMIT, REFRESH_RATE_WINDOW_MS);
        await enqueueDashboardStatsRefresh(this.db, tenant_id);
        refreshPending = true;
      } catch {
        // Another caller just queued it; the pending flag will read true on their side.
      }
    }

    // Per-user LIVE numbers. Windowed closed counts and averages ride in snapshot.windows and are
    // joined to these rows by user_id in the frontend.
    const userLive = users.map((u) => {
      const id = String(u.id);
      const emailBreaches = emailBreachByUser.get(id) ?? 0;
      const taskBreaches = taskBreachByUser.get(id) ?? 0;
      return {
        user_id: id,
        first_name: u.first_name || '',
        last_name: u.last_name || '',
        openCount: openCountByUser.get(id) ?? 0,
        emailSlaBreaches: emailBreaches,
        taskSlaBreaches: taskBreaches,
        slaBreaches: emailBreaches + taskBreaches,
      };
    });

    return {
      unassignedCount,
      totalOpenCount,
      statisticsOpenCount,
      userLive,
      field,
      donations,
      contactsGrowth,
      oldestUnassignedAgeHours,
      firstResponseDueHours,
      draftNewsletter,
      upcomingEvents,
      unassignedSlaBreaches: unassignedEmailSlaBreaches + unassignedTaskSlaBreaches,
      unassignedEmailSlaBreaches,
      unassignedTaskSlaBreaches,
      snapshot: {
        computedAt: snapshot ? snapshot.computedAt.toISOString() : null,
        refreshPending,
        windows: snapshot ? snapshot.stats.windows : null,
      },
      taskSlaHours,
      emailSlaHours,
      emailSlaWarningThreshold: sla.emailWarningThreshold,
      emailSlaCriticalThreshold: sla.emailCriticalThreshold,
      taskSlaWarningThreshold: sla.taskWarningThreshold,
      taskSlaCriticalThreshold: sla.taskCriticalThreshold,
    };
  }

  /**
   * Cheap poll target while a snapshot refresh is pending: one snapshot-row read plus one job
   * probe. The frontend used to poll the FULL getStats — every live query, every 4 seconds,
   * for up to a minute — just to notice `computedAt` change (REVIEW7 A8).
   */
  public async getSnapshotStatus(auth: IAuthKeyPayload) {
    const snapshot = await readLatestDashboardSnapshot(this.db, auth.tenant_id);
    const refreshPending = await dashboardRefreshPending(this.db, auth.tenant_id);
    return { computedAt: snapshot ? snapshot.computedAt.toISOString() : null, refreshPending };
  }

  /** Queue a snapshot refresh for this workspace (coalesced; rate-limited per tenant). */
  public async refreshStats(auth: IAuthKeyPayload) {
    checkRateLimit(`dashboardStatsRefresh:${auth.tenant_id}`, REFRESH_RATE_LIMIT, REFRESH_RATE_WINDOW_MS);
    const status = await enqueueDashboardStatsRefresh(this.db, auth.tenant_id);
    return { status };
  }

  public async getBreachedEmails(auth: IAuthKeyPayload, input: { page: number; limit: number; campaignId?: string }) {
    const tenant_id = auth.tenant_id;
    const { page, limit } = input;
    const offset = (page - 1) * limit;

    const sla = await this.loadSla(tenant_id);
    const { userMap } = await this.loadUserMap(tenant_id);
    const candidates = await this.breachedEmailCandidates(
      tenant_id,
      this.countedCampaign(input.campaignId),
      sla.emailSlaHours * MS_PER_HOUR,
    );
    const breached = this.breachedEmailsFrom(candidates, sla, userMap);

    const totalCount = breached.length;
    return {
      items: breached.slice(offset, offset + limit),
      totalCount,
      hasMore: offset + limit < totalCount,
    };
  }

  public async getBreachedTasks(auth: IAuthKeyPayload, input: { page: number; limit: number }) {
    const tenant_id = auth.tenant_id;
    const { page, limit } = input;
    const offset = (page - 1) * limit;

    const sla = await this.loadSla(tenant_id);
    const { userMap } = await this.loadUserMap(tenant_id);
    const breached = await this.breachedTasksList(tenant_id, sla, userMap);

    const totalCount = breached.length;
    return {
      items: breached.slice(offset, offset + limit),
      totalCount,
      hasMore: offset + limit < totalCount,
    };
  }
}
