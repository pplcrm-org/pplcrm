import { Service, inject } from '@angular/core';
import {
  AddWebFormType,
  CreateFormType,
  ExportCsvInputType,
  ExportCsvResponseType,
  FormField,
  FormStatus,
  FormType,
  UpdateFormType,
  UpdateWebFormType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

/** A form as consumed by the new Forms experience (fields normalized to objects by the server). */
export interface FormDetail {
  id: string;
  name: string;
  description: string | null;
  redirect_url: string | null;
  status: FormStatus;
  type: FormType | null;
  /** Distinguishes living-funnel forms from the Stripe-backed donation forms; `type` is null for the latter. */
  form_type: 'standard' | 'donation' | 'recurring_donation';
  slug: string | null;
  submit_label: string | null;
  thanks_title: string | null;
  thanks_body: string | null;
  send_confirmation: boolean;
  confirm_subject: string | null;
  confirm_body: string | null;
  notify_team_on: boolean;
  target_tags: string[];
  target_lists: string[];
  fields: FormField[];
  /** The word of the draft's private preview link, or null when the link is off. */
  preview_token: string | null;
  submission_count: number;
  updated_at: Date | string;
  created_at: Date | string;
}

export interface FormSubmissionRow {
  id: string;
  person_id: string;
  person_name: string | null;
  answers: Record<string, unknown>;
  created_at: Date | string;
  /** `stall`: signed on a volunteer's tablet in sign-up sheet mode. */
  source: 'web' | 'stall';
  /** For a sign-up sheet entry, when the person signed on the tablet. Null for a web response. */
  submitted_at: Date | string | null;
}

/** For the calls whose failure every page that makes one shows itself. */
const CALLER_SHOWS_FAILURE = { context: { skipErrorHandler: true } };

@Service()
export class FormsService extends AbstractAPIService<'web_forms', AddWebFormType | UpdateWebFormType> {
  protected override readonly endpointName = 'webForms';

  private readonly campaignContext = inject(CampaignContextService);

  public async add(row: AddWebFormType) {
    // A donation page raises money for the campaign the user is working in (§15): its gifts, consent
    // and contribution limits are that campaign's. The backend falls back to the office.
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    return this.api.webForms.add.mutate(campaignId ? { ...row, campaign_id: campaignId } : row, CALLER_SHOWS_FAILURE);
  }

  public addMany(_rows: AddWebFormType[]) {
    return Promise.resolve([]);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return Promise.resolve(0);
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }

  /**
   * Campaigns §15 — the forms page shows the active context's forms. `allCampaigns`: for a page about the
   * whole workspace; the server still answers someone limited to one campaign with that campaign's forms only.
   */
  public async getAll(options?: getAllOptionsType, read?: { allCampaigns?: boolean }) {
    const signal = this.ac.signal;
    const campaignId = read?.allCampaigns ? undefined : await selectedCampaignId(this.campaignContext);
    const scoped = campaignId ? { ...(options ?? {}), campaignId } : options;
    const result = await this.api.webForms.getAllWithCounts.query(scoped, { signal });
    const rows = (result?.rows ?? []).map((row) => this.normalize(row));
    const count = result?.count != null ? Number(result.count) : rows.length;
    return { rows, count };
  }

  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }

  public async getById(id: string, context?: { skipErrorHandler: boolean }) {
    const record = await (context
      ? this.api.webForms.getById.query(id, { context })
      : this.api.webForms.getById.query(id));
    return record && this.normalize(record);
  }

  public async getTags(_id: string) {
    return [];
  }

  public update(id: string, data: UpdateWebFormType) {
    return this.api.webForms.update.mutate({ id, data }, CALLER_SHOWS_FAILURE);
  }

  public getSubmissionsCount(id: string): Promise<number> {
    return this.api.webForms.getSubmissionsCount.query(id, CALLER_SHOWS_FAILURE);
  }

  // --- North Star lifecycle endpoints (new Forms experience) ---

  /** Campaigns §15 — the forms and donation pages of the active context. */
  public async listForms(): Promise<FormDetail[]> {
    const signal = this.ac.signal;
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    return this.api.webForms.list.query(campaignId ? { campaignId } : undefined, {
      signal,
      ...CALLER_SHOWS_FAILURE,
    }) as Promise<FormDetail[]>;
  }

  public getForEdit(id: string): Promise<FormDetail> {
    return this.api.webForms.getForEdit.query(id) as Promise<FormDetail>;
  }

  public async createForm(input: CreateFormType): Promise<FormDetail> {
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    const stamped = campaignId ? { ...input, campaign_id: campaignId } : input;
    return this.api.webForms.create.mutate(stamped, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  /** The fields a draft of this template would start with in the campaign the person is working in. */
  public async templateFields(type: FormType): Promise<FormField[]> {
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    // The preview keeps the template's own fields when this cannot be read.
    return this.api.webForms.templateFields.query(
      campaignId ? { type, campaign_id: campaignId } : { type },
      CALLER_SHOWS_FAILURE,
    );
  }

  public updateLive(id: string, data: UpdateFormType): Promise<FormDetail> {
    return this.api.webForms.updateLive.mutate({ id, data }, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  public publish(id: string): Promise<FormDetail> {
    return this.api.webForms.publish.mutate(id, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  public unpublish(id: string): Promise<FormDetail> {
    return this.api.webForms.unpublish.mutate(id, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  /** Makes the private preview link of a draft, or returns the one it has. */
  public sharePreview(id: string): Promise<FormDetail> {
    return this.api.webForms.sharePreview.mutate(id, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  public stopPreview(id: string): Promise<FormDetail> {
    return this.api.webForms.stopPreview.mutate(id, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  public archive(id: string): Promise<FormDetail> {
    return this.api.webForms.archive.mutate(id, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  public restore(id: string): Promise<FormDetail> {
    return this.api.webForms.restore.mutate(id, CALLER_SHOWS_FAILURE) as Promise<FormDetail>;
  }

  public deleteDraft(id: string): Promise<unknown> {
    return this.api.webForms.deleteDraft.mutate(id, CALLER_SHOWS_FAILURE);
  }

  public getSubmissions(
    id: string,
    cursor?: number,
  ): Promise<{ items: FormSubmissionRow[]; total: number; nextCursor: number | null }> {
    return this.api.webForms.submissions.query({ id, cursor }, CALLER_SHOWS_FAILURE) as Promise<{
      items: FormSubmissionRow[];
      total: number;
      nextCursor: number | null;
    }>;
  }

  public exportCsv(_input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return Promise.reject(new Error('Export CSV not supported for forms.'));
  }

  private normalize<R extends object>(record: R) {
    const row = { ...record } as Record<string, unknown>;
    const asDate = (value: unknown) => {
      if (!value) return null;
      if (value instanceof Date) return value;
      const date = new Date(value as string);
      return Number.isNaN(date.getTime()) ? null : date;
    };
    return {
      ...record,
      tenant_id: row['tenant_id'] != null ? String(row['tenant_id']) : row['tenant_id'],
      createdby_id: row['createdby_id'] != null ? String(row['createdby_id']) : row['createdby_id'],
      updatedby_id: row['updatedby_id'] != null ? String(row['updatedby_id']) : row['updatedby_id'],
      created_at: asDate(row['created_at']) ?? new Date(),
      updated_at: asDate(row['updated_at']) ?? new Date(),
      target_tags: Array.isArray(row['target_tags']) ? row['target_tags'] : [],
      target_lists: Array.isArray(row['target_lists']) ? row['target_lists'] : [],
    };
  }
}
