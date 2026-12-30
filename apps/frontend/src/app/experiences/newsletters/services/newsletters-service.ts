import { Service, inject } from '@angular/core';
import {
  AddMarketingEmailType,
  AddNewsletterTemplateType,
  CreateClickersListResultType,
  ExportCsvInputType,
  ExportCsvResponseType,
  MarketingEmailTopLinkType,
  NewsletterReportBounceType,
  NewsletterReportType,
  PreflightResult,
  RunPreflightType,
  UpdateMarketingEmailType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

/** Wizard-facing shape of a user-saved newsletter template. */
export interface SavedNewsletterTemplate {
  id: string;
  name: string;
  html_content: string;
  plain_text_content: string;
  updated_at: Date | null;
}

@Service()
export class NewslettersService extends AbstractAPIService<'newsletters', UpdateMarketingEmailType> {
  protected override readonly endpointName = 'newsletters';

  private readonly campaignContext = inject(CampaignContextService);

  /** Like every call below that passes CALLER_SHOWS_FAILURE, this leaves a failure to the page that made it. */
  public async add(row: AddMarketingEmailType, _opts?: SaveCallOpts) {
    // A newsletter is created in the context the user is working in (§15);
    // the backend falls back to the office context when none is known.
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    const input = campaignId ? { ...row, campaign_id: campaignId } : row;
    return this.api.newsletters.create.mutate(input, CALLER_SHOWS_FAILURE);
  }

  public addMany(_rows: AddMarketingEmailType[]) {
    return Promise.resolve([]);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return this.api.newsletters.count.query();
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }

  public async getAll(options?: getAllOptionsType) {
    // Campaigns §15 — the newsletters grid shows the active context's sends.
    const signal = this.ac.signal;
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    const scoped = campaignId ? { ...(options ?? {}), campaignId } : options;
    const result = await this.api.newsletters.getAllWithCounts.query(scoped, { signal, ...CALLER_SHOWS_FAILURE });
    const rows = (result?.rows ?? []).map((row) => this.normalize(row));
    const count = result?.count != null ? Number(result.count) : rows.length;
    return { rows, count };
  }

  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }

  /** `context`: `{ skipErrorHandler: true }` for a page that shows a failure itself. */
  public async getById(id: string, context?: { skipErrorHandler: boolean }) {
    const record = context
      ? await this.api.newsletters.getById.query(id, { context })
      : await this.api.newsletters.getById.query(id);
    return record && this.normalize(record);
  }

  public getReport(id: string, context?: { skipErrorHandler: boolean }): Promise<NewsletterReportType> {
    return this.api.newsletters.getReport.query(id, context ? { context } : undefined);
  }

  /** Every bounced address. The report holds the first 500 only. */
  public getBounces(id: string): Promise<NewsletterReportBounceType[]> {
    return this.api.newsletters.getBounces.query(id, CALLER_SHOWS_FAILURE);
  }

  /** Deletes a draft for good. The server refuses it for a newsletter that is scheduled or was sent. */
  public async deleteDraft(id: string): Promise<void> {
    await this.api.newsletters.delete.mutate(id, CALLER_SHOWS_FAILURE);
  }

  /** The same for the people who clicked one link. */
  public createLinkClickersList(id: string, url: string): Promise<CreateClickersListResultType> {
    return this.api.newsletters.createLinkClickersList.mutate({ id, url }, CALLER_SHOWS_FAILURE);
  }

  public createClickersList(id: string): Promise<CreateClickersListResultType> {
    return this.api.newsletters.createClickersList.mutate(id, CALLER_SHOWS_FAILURE);
  }

  public async getTags(_id: string) {
    return [];
  }

  /** `opts.silent`: an autosave, which the activity log leaves out. See SaveCallOpts for the others. */
  public update(id: string, data: UpdateMarketingEmailType, opts?: SaveCallOpts) {
    return this.api.newsletters.update.mutate(
      {
        id,
        data,
        ...(opts?.silent ? { autosave: true } : {}),
        ...(opts?.loadedAt ? { loadedAt: opts.loadedAt } : {}),
        ...(opts?.beforeSend ? { beforeSend: true } : {}),
      },
      CALLER_SHOWS_FAILURE,
    );
  }

  public send(id: string) {
    return this.api.newsletters.send.mutate(id, CALLER_SHOWS_FAILURE);
  }

  /** Take a scheduled newsletter off the calendar; it moves back to drafts. */
  public cancelSchedule(id: string): Promise<void> {
    return this.api.newsletters.cancelSchedule.mutate(id, CALLER_SHOWS_FAILURE);
  }

  /** One-shot follow-up to everyone who didn't open or click the sent original (new subject
   * required; the backend enforces one resend per newsletter). */
  public resendToNonOpeners(id: string, subject: string): Promise<{ id: string }> {
    return this.api.newsletters.resendToNonOpeners.mutate({ id, subject }, CALLER_SHOWS_FAILURE);
  }

  /** Creates a draft with the content, audience, exclusions and sender of a stored newsletter. */
  public duplicate(id: string): Promise<{ id: string; name: string }> {
    return this.api.newsletters.duplicate.mutate(id, CALLER_SHOWS_FAILURE);
  }

  /** Monthly newsletter-email allowance at the billed bracket (`cap: null` = unlimited). */
  public getSendQuota(): Promise<{
    cap: number | null;
    used: number;
    remaining: number | null;
    resetsAt: string | null;
    subscriberCapBlock: { emailableCount: number; cap: number; message: string } | null;
  }> {
    return this.api.newsletters.sendQuota.query();
  }

  /**
   * Make a registered upload a newsletter image and return its permanent public address. Errors
   * are left to the caller, which shows one specific message for every way an upload can fail.
   */
  public addImage(input: { fileId: string; newsletterId?: string | null }): Promise<{ url: string }> {
    return this.api.newsletters.addImage.mutate(input, CALLER_SHOWS_FAILURE);
  }

  public sendTest(input: {
    subject: string;
    html: string;
    text?: string;
    to: string;
    fromName?: string;
    fromEmail?: string;
  }): Promise<{ to: string; delivered: number }> {
    return this.api.newsletters.sendTest.mutate(input, CALLER_SHOWS_FAILURE);
  }

  public exportCsv(input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return this.api.newsletters.exportCsv.mutate(input);
  }

  /** Full deliverability check (lint + SpamAssassin + AI content review), cached server-side. */
  public runPreflight(input: RunPreflightType): Promise<PreflightResult> {
    return this.api.newsletters.runPreflight.mutate(input, CALLER_SHOWS_FAILURE);
  }

  // --- User-saved templates (tenant-wide library; no campaign scoping) -------

  /** Every saved template for the workspace, alphabetized by name. */
  public async getTemplates(): Promise<SavedNewsletterTemplate[]> {
    const rows = await this.api.newsletters.templates.getAll.query(undefined, { signal: this.ac.signal });
    return (rows ?? []).map((row: unknown) => this.normalizeTemplate(row));
  }

  /** Saves the wizard's current html/plain content verbatim as a reusable template. */
  public async saveTemplate(input: AddNewsletterTemplateType): Promise<SavedNewsletterTemplate> {
    const created: unknown = await this.api.newsletters.templates.add.mutate(input, CALLER_SHOWS_FAILURE);
    return this.normalizeTemplate(created);
  }

  public deleteTemplate(id: string): Promise<boolean> {
    return this.api.newsletters.templates.delete.mutate(id, CALLER_SHOWS_FAILURE);
  }

  public renameTemplate(id: string, name: string): Promise<unknown> {
    return this.api.newsletters.templates.rename.mutate({ id, data: { name } });
  }

  private normalizeTemplate(raw: unknown): SavedNewsletterTemplate {
    // The wire row is an object; anything else normalizes to an empty template.
    const row: Record<string, unknown> = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const updatedRaw = row['updated_at'];
    let updated_at: Date | null = null;
    if (updatedRaw instanceof Date) {
      updated_at = updatedRaw;
    } else if (typeof updatedRaw === 'string' || typeof updatedRaw === 'number') {
      const parsed = new Date(updatedRaw);
      updated_at = Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return {
      id: row['id'] != null ? String(row['id']) : '',
      name: typeof row['name'] === 'string' ? row['name'] : '',
      html_content: typeof row['html_content'] === 'string' ? row['html_content'] : '',
      plain_text_content: typeof row['plain_text_content'] === 'string' ? row['plain_text_content'] : '',
      updated_at,
    };
  }

  private normalize<R extends object>(record: R) {
    const row = { ...record } as Record<string, unknown>;
    const top_links = this.parseJsonArray<MarketingEmailTopLinkType>(row['top_links']);
    const asNumber = (value: unknown) => {
      if (value === null || value === undefined || value === '') return null;
      const num = Number(value);
      return Number.isFinite(num) ? num : null;
    };
    const asDate = (value: unknown) => {
      if (!value) return null;
      if (value instanceof Date) return value;
      const date = new Date(value as string);
      return Number.isNaN(date.getTime()) ? null : date;
    };
    return {
      ...record,
      status: typeof row['status'] === 'string' ? row['status'].toLowerCase() : row['status'],
      tenant_id: row['tenant_id'] != null ? String(row['tenant_id']) : row['tenant_id'],
      resend_of_id: row['resend_of_id'] != null ? String(row['resend_of_id']) : null,
      createdby_id: row['createdby_id'] != null ? String(row['createdby_id']) : row['createdby_id'],
      updatedby_id: row['updatedby_id'] != null ? String(row['updatedby_id']) : row['updatedby_id'],
      total_recipients: asNumber(row['total_recipients']) ?? 0,
      send_offset: asNumber(row['send_offset']) ?? 0,
      delivered_count: asNumber(row['delivered_count']) ?? 0,
      bounce_count: asNumber(row['bounce_count']) ?? 0,
      open_rate: asNumber(row['open_rate']) ?? 0,
      click_rate: asNumber(row['click_rate']) ?? 0,
      unique_opens: asNumber(row['unique_opens']) ?? 0,
      unique_clicks: asNumber(row['unique_clicks']) ?? 0,
      unsubscribe_count: asNumber(row['unsubscribe_count']) ?? 0,
      spam_complaint_count: asNumber(row['spam_complaint_count']) ?? 0,
      send_date: asDate(row['send_date']),
      last_engagement_at: asDate(row['last_engagement_at']),
      created_at: asDate(row['created_at']) ?? new Date(),
      updated_at: asDate(row['updated_at']) ?? new Date(),
      top_links,
    };
  }

  private parseJsonArray<T>(value: unknown): T[] | null {
    if (!value) return null;
    if (Array.isArray(value)) return value as T[];
    try {
      const parsed = JSON.parse(String(value));
      return Array.isArray(parsed) ? (parsed as T[]) : null;
    } catch {
      return null;
    }
  }
}

/** Options for the create and update calls. */
export interface SaveCallOpts {
  /** An autosave: the page reports it in its status line only. */
  silent?: boolean;
  /** `updated_at` as this page last read it. The server refuses an update when somebody else changed the row since. */
  loadedAt?: Date;
  /** The page sends the newsletter next. The server then refuses also when somebody else scheduled it since. */
  beforeSend?: boolean;
}

/** For the calls whose failure every page shows itself: the shared request code must not show it as well. */
const CALLER_SHOWS_FAILURE = { context: { skipErrorHandler: true } };
