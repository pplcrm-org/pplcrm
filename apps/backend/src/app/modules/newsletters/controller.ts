import type {
  CreateClickersListResultType,
  ExportCsvInputType,
  ExportCsvResponseType,
  IAuthKeyPayload,
  NewsletterReportBounceType,
  NewsletterReportType,
  PreflightResult,
  RunPreflightType,
  WorkflowTestEmailType,
} from '../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';

import { BaseController } from '../../lib/base.controller';
import { purgeUnreferencedFiles } from '../../lib/file-references';
import { shortName } from '../../lib/newsletter-audience';
import { StorageService } from '../../lib/storage.service';
import { logger } from '../../logger';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { NewsletterEventsRepo } from './repositories/newsletter-events.repo';
import { NEWSLETTER_STATUS_CHANGE_ALLOWED_FROM, NewslettersRepo } from './repositories/newsletters.repo';
import { NEWSLETTER_CLIENT_STATUSES } from '../../../../../../libs/common/src';
import { BadRequestError, ConflictError, NotFoundError } from '../../errors/app-errors';
import { RECORD_GONE_MESSAGE } from '../../lib/base.repo';
import { findNewsletterFileIds } from './newsletter-files';
import { OTHER_CAMPAIGN_LIST_MESSAGE, readTargetListIds, notPeopleListsMessage } from './target-lists';
import { NewsletterDuplicateService } from './services/newsletter-duplicate.service';
import { NewsletterReportService } from './services/newsletter-report.service';
import type { NewsletterDeps } from './services/newsletter-service.base';
import {
  NewsletterSendService,
  type SendNewsletterCallOptions,
  type SendQuota,
  type SendTestEmailInput,
} from './services/newsletter-send.service';

import { sendAutomationTestEmail, type AutomationTestEmailResult } from './automation-test-email';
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

/** Why a newsletter that is not a draft cannot be deleted. */
function deletionRefusal(name: string, status: unknown): string {
  switch (status) {
    case 'scheduled':
      return `${shortName(name)} is scheduled. Cancel its schedule first, then delete the draft.`;
    case 'queuing':
    case 'sending':
      return `${shortName(name)} is being sent, so it can’t be deleted.`;
    case 'paused':
      return `${shortName(name)} was already sent to some people, so it can’t be deleted.`;
    case 'archived':
      return `${shortName(name)} is archived, so it can’t be deleted.`;
    default:
      return `${shortName(name)} has been sent, so it can’t be deleted. Its report stays available.`;
  }
}

/** True while a newsletter has not been handed to the send pipeline (stored status draft/scheduled). */
function isStatusChangeAllowedFrom(storedStatus: unknown): boolean {
  return NEWSLETTER_STATUS_CHANGE_ALLOWED_FROM.some((allowed) => allowed === storedStatus);
}

/** The only stored status an automatic save may write to. */
const AUTOSAVE_ALLOWED_FROM = ['draft'] as const;

/** Shown in the composer's status line, after "Not saved." */
const AUTOSAVE_SCHEDULED_REFUSAL =
  'This newsletter was scheduled after you opened it here. Save draft would cancel its schedule, and it would not be sent.';

/** Shown as a message, or in the composer's status line after "Not saved." The text stays on that page. */
const CHANGED_SINCE_LOADED_REFUSAL =
  'This newsletter was changed after you opened it here, so your changes were not saved. ' +
  'Copy the text you want to keep, open the newsletter again and add it there.';

export class NewslettersController extends BaseController<'newsletters', NewslettersRepo> {
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly eventsRepo = new NewsletterEventsRepo();

  private readonly sendService: NewsletterSendService;
  private readonly reportService: NewsletterReportService;
  private readonly duplicateService: NewsletterDuplicateService;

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
    this.duplicateService = new NewsletterDuplicateService(deps);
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
    const isScheduled = pending['status'] === 'scheduled';
    if (isScheduled) this.assertSchedulable(pending['send_date'], true);
    // Every newsletter belongs to a campaign (§15): the one that is named, which must be this workspace's
    // own and not archived; else the caller's own campaign when they are limited to one, else the office.
    const named = pending['campaign_id'];
    pending['campaign_id'] = await this.campaignsRepo.resolveForWrite(
      { tenant_id: String(pending['tenant_id']), campaign_id: named ? String(named) : undefined },
      trx,
    );
    const hasLists = pending['target_lists'] !== undefined;
    if (!hasLists && !isScheduled) return super.add(row, trx);
    // The row and its lists are saved together: a newsletter without its lists has the wrong audience.
    const write = async (tx: Transaction<Models>) => {
      if (isScheduled) await this.holdCampaignForSchedule(pending['tenant_id'], pending['campaign_id'], tx);
      const result = await super.add(row, tx);
      if (hasLists) {
        await this.syncTargetLists(
          String(pending['tenant_id']),
          { id: String(result.id), campaign_id: String(result.campaign_id) },
          pending['target_lists'],
          String(pending['createdby_id'] ?? result.createdby_id),
          tx,
        );
      }
      return result;
    };
    return trx ? write(trx) : this.getRepo().transaction().execute(write);
  }

  /**
   * Refuses to schedule in an archived campaign. Checked in the transaction that writes the schedule, so
   * that archiving, which returns scheduled newsletters to draft, cannot miss one written meanwhile.
   */
  private holdCampaignForSchedule(tenantId: unknown, campaignId: unknown, trx: Transaction<Models>): Promise<void> {
    return this.campaignsRepo.holdWritable({ tenant_id: String(tenantId), campaign_id: String(campaignId) }, trx);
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

  /**
   * `skipActivity` marks an automatic save (BaseController.update). The composer sends one every few
   * seconds, also from a tab that was opened before the newsletter was scheduled, and it always asks
   * for the status `draft`. So it only writes while the newsletter is still a draft: otherwise it
   * would take the newsletter off the calendar without anybody noticing.
   *
   * A save by hand may do that. The result then has `schedule_cancelled: true`, so that the page can say it.
   */
  public override async update(
    input: {
      tenant_id: string;
      id: string;
      row: OperationDataType<'newsletters', 'update'>;
    },
    options: {
      skipActivity?: boolean;
      /** `updated_at` as the page last read it. Without it, as from an older page, nothing is compared. */
      loadedAt?: Date;
      /** The page sends the newsletter to its audience as soon as this save is done. */
      beforeSend?: boolean;
    } = {},
  ) {
    const { loadedAt } = options;
    const isAutosave = options.skipActivity === true;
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
          'This newsletter is being sent or has been sent, so its content can no longer be edited.',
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
        : providesSendDate || rowObj['campaign_id'] !== undefined
          ? (await loadCurrent())?.['status']
          : undefined;
    const staysScheduled = effectiveStatus === 'scheduled';
    const scheduledIn = staysScheduled ? (rowObj['campaign_id'] ?? (await loadCurrent())?.['campaign_id']) : undefined;
    if (staysScheduled) {
      const effectiveSendDate = providesSendDate ? rowObj['send_date'] : (await loadCurrent())?.['send_date'];
      this.assertSchedulable(effectiveSendDate, rowObj['status'] === 'scheduled' || providesSendDate);
    }

    // The row and its lists are saved together. Of two saves at once, the second waits for the first
    // at the row, and then replaces all of its lists.
    const setsLists = rowObj['target_lists'] !== undefined;
    // Read with the row held, so that a schedule made since the read above is not cancelled unsaid.
    const mayCancelSchedule = !isAutosave && rowObj['status'] === 'draft';
    let cancelsSchedule = false;
    const write = async (trx?: Transaction<Models>) => {
      if (trx && (mayCancelSchedule || loadedAt)) {
        const held = await this.getRepo().holdForUpdate(input, trx);
        cancelsSchedule = mayCancelSchedule && held?.status === 'scheduled';
        // A page saves the whole newsletter, so its old text would replace what was written since.
        // The same person's own last change is no reason to refuse: the answer to that save may have
        // been lost. Of a scheduled newsletter, Save draft cancels the schedule and says so, and an
        // automatic save is refused below; sending or scheduling the old text is refused here.
        const goesOut = !isAutosave && (options.beforeSend === true || rowObj['status'] === 'scheduled');
        const isCompared = held?.status === 'draft' || (held?.status === 'scheduled' && goesOut);
        const changedByOthers = isCompared && String(held.updatedby_id) !== String(rowObj['updatedby_id'] ?? '');
        if (loadedAt && changedByOthers && held.updated_at.getTime() !== loadedAt.getTime()) {
          // Somebody limited to one campaign is told only that a newsletter of another one is not there.
          await this.getRepo().assertWithinPin({ tenant_id: input.tenant_id, ids: [input.id] }, trx);
          throw new ConflictError(CHANGED_SINCE_LOADED_REFUSAL);
        }
      }
      if (trx && scheduledIn != null) await this.holdCampaignForSchedule(input.tenant_id, scheduledIn, trx);
      const updated = isAutosave
        ? await this.getRepo().update(input, trx, AUTOSAVE_ALLOWED_FROM)
        : trx
          ? await super.update(input, { ...options, allowMissing: true }, trx)
          : await super.update(input, { ...options, allowMissing: true });
      if (trx && updated && setsLists) {
        await this.syncTargetLists(
          input.tenant_id,
          { id: input.id, campaign_id: String(updated.campaign_id) },
          rowObj['target_lists'],
          String(rowObj['updatedby_id'] ?? updated.createdby_id),
          trx,
        );
      }
      return updated;
    };
    const needsTransaction = setsLists || scheduledIn != null || mayCancelSchedule || loadedAt !== undefined;
    const result = needsTransaction ? await this.getRepo().transaction().execute(write) : await write();

    if (result === undefined) {
      // The write that sets a status only matches a row still in draft/scheduled (an automatic save:
      // still in draft), so no row came back. Either the newsletter was deleted, or its status moved
      // on: it was scheduled, or a concurrent send claimed it after the read above. In that case nothing
      // was written, and the caller is told so instead of being shown a save that did not happen.
      const now = (await this.getOneById({ tenant_id: input.tenant_id, id: input.id })) as
        Record<string, unknown> | undefined;
      if (now) {
        if (isAutosave && now['status'] === 'scheduled') throw new ConflictError(AUTOSAVE_SCHEDULED_REFUSAL);
        throw new ConflictError(
          isStatusChangeAllowedFrom(now['status'])
            ? // Back in draft/scheduled already: the row changed twice while this request ran.
              'This newsletter changed while you were saving it. Reload the page and try again.'
            : statusChangeRefusal(now['status']),
        );
      }
      throw new NotFoundError(RECORD_GONE_MESSAGE);
    }
    return result && cancelsSchedule ? { ...result, schedule_cancelled: true } : result;
  }

  public override async delete(tenant_id: string, idToDelete: string, userId?: string) {
    const deleted = await this.deleteDrafts(tenant_id, [idToDelete]);
    if (deleted && userId != null) {
      try {
        await this.userActivity.log({
          tenant_id,
          user_id: userId,
          activity: 'delete',
          entity: 'newsletters',
          entity_id: idToDelete,
          quantity: 1,
          metadata: { id: idToDelete },
        });
      } catch (err) {
        logger.error({ err }, 'Failed to log newsletter delete activity');
      }
    }
    return deleted;
  }

  public override deleteMany(tenant_id: string, idsToDelete: string[]) {
    return this.deleteDrafts(tenant_id, idsToDelete);
  }

  /**
   * Only a draft can be deleted: a scheduled newsletter would silently not go out, and one that was sent
   * takes its report with it. It also keeps the original of a resend, which has always been sent: the
   * resend leaves out the people who opened the original.
   *
   * The files attached to the drafts are deleted too, once the deletion is saved: they belong to
   * no other record, and they count toward the storage quota.
   */
  private async deleteDrafts(tenant_id: string, ids: string[]): Promise<boolean> {
    if (ids.length === 0) return false;
    // Checked first, so that the refusal below never names a newsletter of another campaign.
    await this.getRepo().assertWithinPin({ tenant_id, ids });
    const { deleted, fileIds } = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const newsletters = await this.getRepo().lockForDeletion({ tenant_id, ids }, trx);
        const kept = newsletters.find((newsletter) => newsletter.status !== 'draft');
        if (kept) throw new ConflictError(deletionRefusal(kept.name, kept.status));
        const attached = await findNewsletterFileIds(trx, tenant_id, ids);
        return { deleted: await this.getRepo().deleteMany({ tenant_id, ids }, trx), fileIds: attached };
      });
    if (deleted) await purgeUnreferencedFiles(this.getRepo().db, new StorageService(), tenant_id, fileIds);
    return deleted;
  }

  /**
   * Replace the newsletter's map_newsletters_lists rows; ids that don't resolve to a live list in the
   * tenant are dropped. A list of households is refused: the recipient query reads people only, so
   * including one would reach nobody and excluding one would exclude nobody. A list of another campaign
   * is refused too: only subscribers of the newsletter's own campaign receive it, so such a list would
   * reach fewer people than it shows. One that the newsletter already has is kept, so that it can be saved.
   */
  private async syncTargetLists(
    tenant_id: string,
    newsletter: { id: string; campaign_id: string },
    rawTargetLists: unknown,
    actorId: string,
    trx: Transaction<Models>,
  ): Promise<void> {
    const newsletterId = newsletter.id;
    const { include, exclude } = readTargetListIds(rawTargetLists);

    const candidates = [...new Set([...include, ...exclude])].filter((id) => /^\d+$/.test(id));
    let liveIds = new Set<string>();
    if (candidates.length > 0) {
      const rows = await this.getRepo().findExistingLists({ tenant_id, ids: candidates }, trx);
      const notPeople = rows.filter((r) => r.object !== 'people').map((r) => r.name);
      if (notPeople.length > 0) throw new BadRequestError(notPeopleListsMessage(notPeople));
      const foreign = rows.filter((r) => String(r.campaign_id) !== newsletter.campaign_id);
      if (foreign.length > 0) {
        const target = { tenant_id, newsletter_id: newsletterId };
        const present = new Set((await this.getRepo().findTargetListModes(target, trx)).map((t) => String(t.list_id)));
        if (foreign.some((r) => !present.has(String(r.id)))) throw new BadRequestError(OTHER_CAMPAIGN_LIST_MESSAGE);
      }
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
      const result = await this.getRepo().getAllWithCount(auth.tenant_id, input?.options);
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

  public buildRecipientQuery(tenant_id: string, newsletter: Record<string, unknown>) {
    return this.sendService.buildRecipientQuery(tenant_id, newsletter);
  }

  public sendNewsletter(tenant_id: string, id: string, userId: string, options?: SendNewsletterCallOptions) {
    return this.sendService.sendNewsletter(tenant_id, id, userId, options);
  }

  public cancelSchedule(tenant_id: string, id: string, userId: string): Promise<void> {
    return this.sendService.cancelSchedule(tenant_id, id, userId);
  }

  public resendToNonOpeners(tenant_id: string, id: string, subject: string, userId: string): Promise<{ id: string }> {
    return this.sendService.resendToNonOpeners(tenant_id, id, subject, userId);
  }

  public duplicate(tenant_id: string, id: string, userId: string): Promise<{ id: string; name: string }> {
    return this.duplicateService.duplicate(tenant_id, id, userId);
  }

  public runPreflight(tenant_id: string, input: RunPreflightType): Promise<PreflightResult> {
    return this.sendService.runPreflight(tenant_id, input);
  }

  public getSendQuota(tenant_id: string): Promise<SendQuota> {
    return this.sendService.getSendQuota(tenant_id);
  }

  /** Sends the email of one automation step to the caller, so that they can read it in a real inbox. */
  public sendAutomationTestEmail(
    auth: IAuthKeyPayload,
    email: WorkflowTestEmailType,
  ): Promise<AutomationTestEmailResult> {
    return sendAutomationTestEmail(this.getRepo().db, auth, email);
  }

  public sendTestEmail(auth: IAuthKeyPayload, input: SendTestEmailInput): Promise<{ to: string; delivered: number }> {
    return this.sendService.sendTestEmail(auth, input);
  }

  public getReport(tenant_id: string, id: string): Promise<NewsletterReportType> {
    return this.reportService.getReport(tenant_id, id);
  }

  public getBounces(tenant_id: string, id: string): Promise<NewsletterReportBounceType[]> {
    return this.reportService.getBounces(tenant_id, id);
  }

  public createClickersList(auth: IAuthKeyPayload, id: string, url?: string): Promise<CreateClickersListResultType> {
    return this.reportService.createClickersList(auth, id, url);
  }
}
