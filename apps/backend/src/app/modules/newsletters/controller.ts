import type {
  CreateClickersListResultType,
  ExportCsvInputType,
  ExportCsvResponseType,
  IAuthKeyPayload,
  NewsletterReportType,
  PreflightResult,
  RunPreflightType,
} from '../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';

import { BaseController } from '../../lib/base.controller';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { NewsletterEventsRepo } from './repositories/newsletter-events.repo';
import { NEWSLETTER_STATUS_CHANGE_ALLOWED_FROM, NewslettersRepo } from './repositories/newsletters.repo';
import { NEWSLETTER_CLIENT_STATUSES } from '../../../../../../libs/common/src';
import { BadRequestError, ConflictError } from '../../errors/app-errors';
import { NewsletterReportService } from './services/newsletter-report.service';
import type { NewsletterDeps } from './services/newsletter-service.base';
import {
  NewsletterSendService,
  type SendNewsletterCallOptions,
  type SendQuota,
  type SendTestEmailInput,
} from './services/newsletter-send.service';

export type { SendQuota, SendTestEmailInput } from './services/newsletter-send.service';

/**
 * A status written through add/update must be one the composer sets (`draft` or `scheduled`).
 * The tRPC input schema already refuses anything else; this repeats the rule for callers that
 * reach the controller without passing that schema, so `sent`/`paused`/`queuing`/`sending` can
 * never be written through the generic CRUD path. The server-side writers of those statuses
 * (sendNewsletter's claim, the send job, the dead-letter handler) use their own statements.
 */
function assertClientSettableStatus(status: unknown): void {
  if (!NEWSLETTER_CLIENT_STATUSES.some((allowed) => allowed === status)) {
    throw new BadRequestError('A newsletter can only be saved as a draft or scheduled.');
  }
}

/** Why a status change is refused, worded for the status the newsletter is in now. */
function statusChangeRefusal(storedStatus: unknown): string {
  switch (storedStatus) {
    case 'queuing':
    case 'sending':
      return 'This newsletter is being sent right now, so it can no longer be saved as a draft or rescheduled.';
    case 'sent':
      return (
        'This newsletter has already been sent, so it cannot be saved as a draft or scheduled again. ' +
        'To send the same content again, duplicate it and send the copy.'
      );
    case 'paused':
      return (
        'This newsletter was paused partway through sending, so it cannot be saved as a draft or rescheduled: ' +
        'that would send it again to the people who already received it.'
      );
    case 'archived':
      return 'This newsletter is archived, so it cannot be saved as a draft or scheduled.';
    default:
      return 'This newsletter can no longer be saved as a draft or rescheduled.';
  }
}

/** True while a newsletter has not been handed to the send pipeline (stored status draft/scheduled). */
function isStatusChangeAllowedFrom(storedStatus: unknown): boolean {
  return NEWSLETTER_STATUS_CHANGE_ALLOWED_FROM.some((allowed) => allowed === storedStatus);
}

export class NewslettersController extends BaseController<'newsletters', NewslettersRepo> {
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly eventsRepo = new NewsletterEventsRepo();

  private readonly sendService: NewsletterSendService;
  private readonly reportService: NewsletterReportService;

  constructor() {
    super(new NewslettersRepo());
    const deps: NewsletterDeps = {
      repo: this.getRepo(),
      eventsRepo: this.eventsRepo,
      userActivity: this.userActivity,
      host: this,
    };
    this.sendService = new NewsletterSendService(deps);
    this.reportService = new NewsletterReportService(deps);
  }

  /**
   * map_newsletters_lists is the source of truth for list targeting (the
   * legacy JSONB target_lists column is still dual-written by callers during
   * the transition, but nothing reads it for behavior anymore).
   */
  public override async add(row: OperationDataType<'newsletters', 'insert'>, trx?: Transaction<Models>) {
    const pending = row as Record<string, unknown>;
    // A newsletter is created as a draft or scheduled — never already sent or paused (MAIL-3).
    // Callers always pass a status: the tRPC input schema defaults it to 'draft', and
    // resendToNonOpeners passes 'draft' itself.
    if (pending['status'] !== undefined) assertClientSettableStatus(pending['status']);
    // Scheduling is server-validated here because it has no dedicated endpoint (the router only
    // has send/cancelSchedule): a `scheduled` row with a null send_date would sit invisible
    // forever — the cron fires `send_date <= now`, which NULL never matches.
    if (pending['status'] === 'scheduled') {
      this.assertSchedulable(pending['send_date'], true);
    }
    // Every newsletter belongs to a campaign (§15). Callers that predate the
    // context switcher fall back to the caller's own campaign when they are limited
    // to one, else to the tenant's office context.
    pending['campaign_id'] ||= pinnedCampaignId();
    if (!pending['campaign_id']) {
      const campaigns = await this.campaignsRepo.getSwitcherList({ tenant_id: String(pending['tenant_id']) });
      const office = campaigns.find((c) => c.kind === 'office');
      if (!office) throw new BadRequestError('No campaign context exists for this organization.');
      pending['campaign_id'] = String(office.id);
    }
    const result = await super.add(row, trx);
    const rowObj = row as Record<string, unknown>;
    const resultObj = result as Record<string, unknown> | undefined;
    if (resultObj?.['id'] != null && rowObj['target_lists'] !== undefined) {
      await this.syncTargetLists(
        String(rowObj['tenant_id']),
        String(resultObj['id']),
        rowObj['target_lists'],
        String(rowObj['createdby_id'] ?? resultObj['createdby_id']),
        trx,
      );
    }
    return result;
  }

  /** Content fields whose value the deliverability preflight scores. Editing any of these after a
   * send has been enqueued would let the sent content diverge from the scored content (a preflight
   * TOCTOU), so they are frozen once the newsletter leaves the draft/paused states. */
  private static readonly SCORED_CONTENT_FIELDS = ['subject', 'html_content', 'plain_text_content'] as const;

  /** A `scheduled` newsletter must carry a real send_date (the frontend enforces this, but
   * scheduling flows through generic CRUD add/update, so the backend must too). `requireFuture`
   * additionally rejects past dates when the caller is actively (re)scheduling. */
  private assertSchedulable(sendDate: unknown, requireFuture: boolean): void {
    if (sendDate == null) {
      throw new BadRequestError(
        'Scheduling a newsletter requires a send date. Pick a date and time, or save it as a draft.',
      );
    }
    const when = sendDate instanceof Date ? sendDate : new Date(String(sendDate));
    if (Number.isNaN(when.getTime())) {
      throw new BadRequestError('The scheduled send date is not a valid date.');
    }
    if (requireFuture && when.getTime() <= Date.now()) {
      throw new BadRequestError('The scheduled send time must be in the future.');
    }
  }

  public override async update(
    input: {
      tenant_id: string;
      id: string;
      row: OperationDataType<'newsletters', 'update'>;
    },
    options: { skipActivity?: boolean } = {},
  ) {
    const rowObj = input.row as Record<string, unknown>;
    // The current row is needed by both the frozen-content and the scheduling checks — fetch it
    // lazily, at most once.
    let current: Record<string, unknown> | undefined;
    const loadCurrent = async (): Promise<Record<string, unknown> | undefined> => {
      current ??= (await this.getOneById({ tenant_id: input.tenant_id, id: input.id })) as
        Record<string, unknown> | undefined;
      return current;
    };

    // Status guard (MAIL-3). `sendNewsletter` claims any newsletter that is not
    // sent/queuing/sending and resumes from the stored send position only when it is `paused`, so
    // a status written here decides whether an audience is mailed again. Two rules:
    //   1. the requested status must be one the composer sets (draft or scheduled);
    //   2. the newsletter must currently be draft or scheduled.
    // This read gives the user a specific reason up front. It is not what enforces rule 2 — a send
    // can claim the row after this read — the conditional write in NewslettersRepo.update is,
    // and its zero-row result is handled after the write below.
    const setsStatus = rowObj['status'] !== undefined;
    if (setsStatus) {
      assertClientSettableStatus(rowObj['status']);
      const stored = await loadCurrent();
      if (stored && !isStatusChangeAllowedFrom(stored['status'])) {
        throw new BadRequestError(statusChangeRefusal(stored['status']));
      }
    }

    const editsScoredContent = NewslettersController.SCORED_CONTENT_FIELDS.some((field) => rowObj[field] !== undefined);
    if (editsScoredContent) {
      const status = (await loadCurrent())?.['status'];
      if (status === 'queuing' || status === 'sending' || status === 'sent') {
        throw new BadRequestError(
          'This newsletter is already sending or has been sent — its content can no longer be edited.',
        );
      }
    }

    // Scheduling guard (see `add`): a newsletter that is (or stays) `scheduled` must keep a
    // non-null send_date. The future-time requirement applies only when this update itself
    // (re)schedules — sets the status or a new date; an update that merely edits other fields
    // of an already-scheduled newsletter must not fail just because its send time has arrived
    // (the cron is about to fire it, and a past-but-set date fires fine).
    const providesSendDate = rowObj['send_date'] !== undefined;
    const effectiveStatus =
      rowObj['status'] !== undefined
        ? rowObj['status']
        : providesSendDate
          ? (await loadCurrent())?.['status']
          : undefined;
    if (effectiveStatus === 'scheduled') {
      const effectiveSendDate = providesSendDate ? rowObj['send_date'] : (await loadCurrent())?.['send_date'];
      this.assertSchedulable(effectiveSendDate, rowObj['status'] === 'scheduled' || providesSendDate);
    }

    const result = await super.update(input, options);
    if (setsStatus && result === undefined) {
      // The write that sets a status only matches a row still in draft/scheduled, so no row came
      // back. Either the newsletter does not exist for this tenant (the generic update's ordinary
      // "nothing to update" result, returned as before), or its status moved on between the read
      // above and the write — a concurrent send claimed it. In that case nothing was written, and
      // the caller is told so instead of being shown a save that did not happen.
      const now = (await this.getOneById({ tenant_id: input.tenant_id, id: input.id })) as
        Record<string, unknown> | undefined;
      if (now) {
        throw new ConflictError(
          isStatusChangeAllowedFrom(now['status'])
            ? // Back in draft/scheduled already: the row changed twice while this request ran.
              'This newsletter changed while you were saving it. Reload the page and try again.'
            : statusChangeRefusal(now['status']),
        );
      }
      return result;
    }
    const resultObj = result as Record<string, unknown> | undefined;
    if (rowObj['target_lists'] !== undefined) {
      await this.syncTargetLists(
        input.tenant_id,
        input.id,
        rowObj['target_lists'],
        String(rowObj['updatedby_id'] ?? resultObj?.['createdby_id']),
      );
    }
    return result;
  }

  /** Tolerates every legacy payload shape: {include, exclude}, bare array, JSON string, CSV string. */
  private parseTargetListSets(value: unknown): { include: string[]; exclude: string[] } {
    let parsed: unknown = value;
    if (typeof parsed === 'string') {
      const raw = parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return {
          include: raw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          exclude: [],
        };
      }
    }
    if (Array.isArray(parsed)) {
      return { include: parsed.map((v) => String(v)), exclude: [] };
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const toIds = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)) : []);
      return { include: toIds(obj['include']), exclude: toIds(obj['exclude']) };
    }
    return { include: [], exclude: [] };
  }

  /** Replace the newsletter's map_newsletters_lists rows; ids that don't resolve to a live list in the tenant are dropped. */
  private async syncTargetLists(
    tenant_id: string,
    newsletterId: string,
    rawTargetLists: unknown,
    actorId: string,
    trx?: Transaction<Models>,
  ): Promise<void> {
    const { include, exclude } = this.parseTargetListSets(rawTargetLists);

    const candidates = [...new Set([...include, ...exclude])].filter((id) => /^\d+$/.test(id));
    let liveIds = new Set<string>();
    if (candidates.length > 0) {
      const rows = await this.getRepo().findExistingListIds({ tenant_id, ids: candidates }, trx);
      liveIds = new Set(rows.map((r) => String(r.id)));
    }

    await this.getRepo().deleteTargetLists({ tenant_id, newsletter_id: newsletterId }, trx);

    const values = [
      ...[...new Set(include)].filter((id) => liveIds.has(id)).map((id) => ({ list_id: id, mode: 'include' as const })),
      ...[...new Set(exclude)].filter((id) => liveIds.has(id)).map((id) => ({ list_id: id, mode: 'exclude' as const })),
    ].map((v) => ({
      tenant_id,
      newsletter_id: newsletterId,
      list_id: v.list_id,
      mode: v.mode,
      createdby_id: actorId,
      updatedby_id: actorId,
    }));
    if (values.length > 0) {
      await this.getRepo().insertTargetLists(values, trx);
    }
  }

  public override async exportCsv(
    input: ExportCsvInputType & { tenant_id: string },
    auth?: IAuthKeyPayload,
  ): Promise<ExportCsvResponseType> {
    if (auth) {
      const result = await this.getRepo().getAllWithCount(auth.tenant_id, input?.options as any);
      const rows = (result?.rows ?? []).map((row) => ({ ...(row as Record<string, unknown>) }));
      const response = this.buildCsvResponse(rows, input) as {
        csv: string;
        fileName: string;
        columns: string[];
        rowCount: number;
      };
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'export',
        entity: 'newsletters',
        quantity: response.rowCount,
        metadata: {
          requested_columns: Array.isArray(input.columns) ? input.columns.slice(0, 12) : [],
          returned_columns: response.columns.slice(0, 12),
          file_name: response.fileName,
        },
      });
      return response;
    }
    return super.exportCsv(input, auth);
  }

  public refreshTargetLists(tenant_id: string, newsletter: Record<string, unknown>, userId: string): Promise<number> {
    return this.sendService.refreshTargetLists(tenant_id, newsletter, userId);
  }

  public buildRecipientQuery(tenant_id: string, newsletter: Record<string, unknown>): Promise<any> {
    return this.sendService.buildRecipientQuery(tenant_id, newsletter);
  }

  public sendNewsletter(
    tenant_id: string,
    id: string,
    userId: string,
    options?: SendNewsletterCallOptions,
  ): Promise<any> {
    return this.sendService.sendNewsletter(tenant_id, id, userId, options);
  }

  public cancelSchedule(tenant_id: string, id: string, userId: string): Promise<void> {
    return this.sendService.cancelSchedule(tenant_id, id, userId);
  }

  public resendToNonOpeners(tenant_id: string, id: string, subject: string, userId: string): Promise<{ id: string }> {
    return this.sendService.resendToNonOpeners(tenant_id, id, subject, userId);
  }

  public runPreflight(tenant_id: string, input: RunPreflightType): Promise<PreflightResult> {
    return this.sendService.runPreflight(tenant_id, input);
  }

  public getSendQuota(tenant_id: string): Promise<SendQuota> {
    return this.sendService.getSendQuota(tenant_id);
  }

  public sendTestEmail(auth: IAuthKeyPayload, input: SendTestEmailInput): Promise<{ to: string; delivered: number }> {
    return this.sendService.sendTestEmail(auth, input);
  }

  public getReport(tenant_id: string, id: string): Promise<NewsletterReportType> {
    return this.reportService.getReport(tenant_id, id);
  }

  public createClickersList(auth: IAuthKeyPayload, id: string): Promise<CreateClickersListResultType> {
    return this.reportService.createClickersList(auth, id);
  }
}
