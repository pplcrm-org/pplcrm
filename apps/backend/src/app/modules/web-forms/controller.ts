import type {
  AddWebFormType,
  CreateFormType,
  FormField,
  FormType,
  IAuthKeyPayload,
  TemplateFieldsType,
  UpdateFormType,
  UpdateWebFormType,
} from '../../../../../../libs/common/src';
import {
  FORM_TEMPLATES,
  fieldsForTemplate,
  isSafeRedirectUrl,
  normForm,
  slugifyRecordName,
} from '../../../../../../libs/common/src';
import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { logger } from '../../logger';
import { newPreviewToken } from '../../lib/preview-link';
import { uniqueSlug } from '../../lib/slug';
import { WebFormsRepo } from './repositories/web-forms.repo';
import { PublicSubmissionRepo } from './repositories/public-submission.repo';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { TRPCError } from '@trpc/server';
import type { PublicTenant } from '../../lib/public-tenant';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { PublicSubmissionService, type PublicSubmitOptions } from './services/public-submission.service';
import { normalizeForm, safeJson } from './services/web-forms-shared';

export { WORKSPACE_DAILY_SUBMISSION_LIMIT } from './services/public-submission.service';

/** No name: the reader may not be allowed to open the campaign of the list. */
const OTHER_CAMPAIGN_LIST =
  'One of the lists belongs to another campaign. Remove it, and choose a list of the campaign that this form belongs to.';

/** Why a draft whose sign-up sheet still has entries for staff to decide on cannot be deleted. */
function sheetEntriesWaitingMessage(waiting: number): string {
  const entries = waiting === 1 ? '1 sign-up sheet entry that waits' : `${waiting} sign-up sheet entries that wait`;
  return `This form has ${entries} for review, and deleting the form would delete ${waiting === 1 ? 'it' : 'them'}. Accept or discard ${waiting === 1 ? 'it' : 'them'} first, or archive the form instead; archiving is reversible.`;
}

export class WebFormsController extends BaseController<'web_forms', WebFormsRepo> {
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly submissionRepo = new PublicSubmissionRepo();

  private readonly publicSubmission: PublicSubmissionService;

  constructor() {
    super(new WebFormsRepo());
    this.publicSubmission = new PublicSubmissionService({ repo: this.getRepo(), submissionRepo: this.submissionRepo });
  }

  public override async getOneById(input: { tenant_id: string; id: string }) {
    const form = await super.getOneById(input);
    if (!form) return form;
    return this.resolveCreatorAndUpdater(input.tenant_id, form);
  }

  public async getDonationFormPublic(tenantId: string, slug: string) {
    return this.publicSubmission.getDonationFormPublic(tenantId, slug);
  }

  public isClosedToVisitors(form: { tenant_id: string; campaign_id: string }): Promise<boolean> {
    return this.publicSubmission.isClosedToVisitors(form);
  }

  public async submitFormPublic(
    tenant: PublicTenant,
    slug: string,
    rawBody: unknown,
    clientIp: string,
    opts?: PublicSubmitOptions,
  ): Promise<{ redirect_url?: string | null }> {
    return this.publicSubmission.submitFormPublic(tenant, slug, rawBody, clientIp, opts);
  }

  public async confirmSubscription(token: string): Promise<{ success: boolean; orgName: string | null }> {
    return this.publicSubmission.confirmSubscription(token);
  }

  public async getPublicFormBySlug(slug: string, tenantId: string, previewToken: string | null = null) {
    return this.publicSubmission.getPublicFormBySlug(slug, tenantId, previewToken);
  }

  /**
   * The value to store in `web_forms.redirect_url`, or a rejection.
   *
   * `redirectUrlSchema` already refuses anything that is not http/https on every tRPC input, so
   * this is the second wall: it catches a caller that reaches a controller method without going
   * through that schema. Writes reject loudly; the matching read-side guard (`safeRedirectUrl`)
   * drops quietly instead, because a public page must not fail to load over a bad stored config.
   */
  private assertSafeRedirectUrl(value: string | null | undefined): string | null {
    if (value == null || value.trim() === '') return null;
    if (!isSafeRedirectUrl(value)) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'The redirect address must start with http:// or https://.',
      });
    }
    return value.trim();
  }

  public async addForm(payload: AddWebFormType, auth: IAuthKeyPayload) {
    const row = {
      tenant_id: auth.tenant_id,
      campaign_id: await this.campaignsRepo.resolveForWrite({
        tenant_id: auth.tenant_id,
        campaign_id: payload.campaign_id,
      }),
      slug: await this.uniqueSlug(auth.tenant_id, payload.name),
      name: payload.name,
      description: payload.description ?? null,
      redirect_url: this.assertSafeRedirectUrl(payload.redirect_url),
      target_tags: payload.target_tags ? JSON.stringify(payload.target_tags) : null,
      target_lists: payload.target_lists ? JSON.stringify(payload.target_lists) : null,
      fields: payload.fields ? JSON.stringify(payload.fields) : null,
      status: this.mapLegacyStatus(payload.status),
      send_confirmation: payload.send_confirmation ?? true,
      send_alert: payload.send_alert ?? true,
      form_type: payload.form_type ?? 'standard',
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    };
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const created = await this.add(row, trx);
        if (payload.target_lists?.length) {
          await this.syncTargetLists(trx, auth, String(created.id), payload.target_lists);
        }
        return created;
      });
  }

  public async updateForm(id: string, payload: UpdateWebFormType, auth: IAuthKeyPayload) {
    const existing = await this.getOneById({ tenant_id: auth.tenant_id, id });
    if (!existing) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'We couldn’t find that form. It may have been deleted.',
      });
    }

    const row: OperationDataType<'web_forms', 'update'> = {
      updatedby_id: auth.user_id,
      updated_at: new Date(),
    };
    if (payload.name !== undefined) row.name = payload.name;
    if (payload.description !== undefined) row.description = payload.description;
    if (payload.redirect_url !== undefined) row.redirect_url = this.assertSafeRedirectUrl(payload.redirect_url);
    if (payload.target_tags !== undefined)
      row.target_tags = payload.target_tags ? JSON.stringify(payload.target_tags) : null;
    if (payload.target_lists !== undefined)
      row.target_lists = payload.target_lists ? JSON.stringify(payload.target_lists) : null;
    if (payload.fields !== undefined) row.fields = payload.fields ? JSON.stringify(payload.fields) : null;
    if (payload.status !== undefined) row.status = this.mapLegacyStatus(payload.status);
    if (payload.send_confirmation !== undefined) row.send_confirmation = payload.send_confirmation;
    if (payload.send_alert !== undefined) row.send_alert = payload.send_alert;

    const rawPayload = payload as Record<string, unknown>;
    if (rawPayload['form_type'] !== undefined && rawPayload['form_type'] !== existing.form_type) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'The type of a form can’t be changed after the form has been created.',
      });
    }

    return this.updateWithTargetLists(id, row, payload.target_lists, auth);
  }

  public async getSubmissionsCount(formId: string, tenantId: string): Promise<number> {
    await this.getRepo().assertWithinPin({ tenant_id: tenantId, ids: [formId] });
    return this.getRepo().countSubmissions(tenantId, formId);
  }

  // ---------------------------------------------------------------------------
  // North Star "living funnel" lifecycle (new Forms experience).
  // ---------------------------------------------------------------------------

  /** All non-donation forms as cards for the browse page, fields normalized for the preview. */
  public async listForms(tenantId: string, options?: { campaignId?: string }) {
    const rows = await this.getRepo().listForms(tenantId, options);
    return rows.map((row) => normalizeForm(row));
  }

  /** Single form, fields normalized — used by the editor + preview. */
  public async getFormForEdit(id: string, tenantId: string) {
    const form = await this.getRepo().getOneById({ id, tenant_id: tenantId });
    if (!form) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that form. It may have been deleted.' });
    }
    return normalizeForm(form);
  }

  /**
   * The campaign's staff-configured issue list (`campaigns.canvass_issues`). Empty for the
   * office context or a campaign that has not set any, in which case the form template's own
   * starter list is used.
   */
  private async campaignIssues(tenantId: string, campaignId: string | null): Promise<string[]> {
    if (!campaignId) return [];
    const row = await this.submissionRepo.findCampaignIssues({ tenant_id: tenantId, id: campaignId });
    return Array.isArray(row?.canvass_issues) ? row.canvass_issues.map(String) : [];
  }

  /**
   * The fields a draft of this template starts with in this campaign: what `createForm` stores.
   * A survey's issue checklist is the campaign's own issue list rather than the template literal, so
   * Forms and the Canvass Companion ask about the same things.
   */
  private async draftFields(tenantId: string, type: FormType, campaignId: string): Promise<FormField[]> {
    return fieldsForTemplate(type, await this.campaignIssues(tenantId, campaignId));
  }

  /** What `createForm` would store as the fields, for the preview shown before the draft exists. */
  public async templateFields(payload: TemplateFieldsType, auth: IAuthKeyPayload): Promise<FormField[]> {
    const campaignId = await this.campaignsRepo.resolveForRead({
      tenant_id: auth.tenant_id,
      campaign_id: payload.campaign_id,
    });
    return this.draftFields(auth.tenant_id, payload.type, campaignId);
  }

  /** Create a draft from a template. Lands the user in edit mode (frontend). */
  public async createForm(payload: CreateFormType, auth: IAuthKeyPayload) {
    const template = FORM_TEMPLATES[payload.type];
    const slug = await this.uniqueSlug(auth.tenant_id, payload.name);
    // A form collects consent for exactly one campaign (§15).
    const campaignId = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: payload.campaign_id,
    });
    const fields = await this.draftFields(auth.tenant_id, payload.type, campaignId);
    const row = {
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
      name: payload.name,
      description: template.description,
      redirect_url: null,
      target_tags: JSON.stringify([]),
      target_lists: JSON.stringify([]),
      fields: JSON.stringify(fields),
      status: 'draft' as const,
      type: payload.type,
      form_type: 'standard',
      slug,
      submit_label: template.submitLabel,
      thanks_title: 'Thank you!',
      thanks_body: 'Your response has been recorded. Thanks for reaching out.',
      confirm_subject: `Thanks for your ${payload.type}`,
      confirm_body: 'Hi [First name],\n\nThanks for filling out the form. We’ve received your response.',
      send_confirmation: true,
      send_alert: false,
      notify_team_on: false,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    };
    const created = await this.add(row);
    return normalizeForm(created);
  }

  /** Live-edit patch. `normForm` guarantees the email identity-key invariant server-side. */
  public async updateFormLive(id: string, patch: UpdateFormType, auth: IAuthKeyPayload) {
    const existing = await this.getRepo().getOneById({ id, tenant_id: auth.tenant_id });
    if (!existing) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that form. It may have been deleted.' });
    }

    const row: OperationDataType<'web_forms', 'update'> = { updatedby_id: auth.user_id, updated_at: new Date() };
    // Slug intentionally stays stable across renames — a published link must never break.
    if (patch.name !== undefined) row['name'] = patch.name;
    if (patch.description !== undefined) row['description'] = patch.description;
    if (patch.redirect_url !== undefined) row['redirect_url'] = this.assertSafeRedirectUrl(patch.redirect_url);
    if (patch.submit_label !== undefined) row['submit_label'] = patch.submit_label;
    if (patch.thanks_title !== undefined) row['thanks_title'] = patch.thanks_title;
    if (patch.thanks_body !== undefined) row['thanks_body'] = patch.thanks_body;
    if (patch.confirm_email_on !== undefined) row['send_confirmation'] = patch.confirm_email_on;
    if (patch.confirm_subject !== undefined) row['confirm_subject'] = patch.confirm_subject;
    if (patch.confirm_body !== undefined) row['confirm_body'] = patch.confirm_body;
    if (patch.notify_team_on !== undefined) {
      row['notify_team_on'] = patch.notify_team_on;
      // The column the email job reads.
      row['send_alert'] = patch.notify_team_on;
    }
    if (patch.target_tags !== undefined) row['target_tags'] = JSON.stringify(patch.target_tags);
    if (patch.target_lists !== undefined) row['target_lists'] = JSON.stringify(patch.target_lists);
    if (patch.fields !== undefined) {
      row['fields'] = JSON.stringify(normForm(patch.fields));
    }

    return normalizeForm(await this.updateWithTargetLists(id, row, patch.target_lists, auth));
  }

  /**
   * Save a form and, when `listIds` is given, the lists it adds people to, as one step: a submission
   * that arrives during the save sees the lists before it or after it, never none.
   */
  private updateWithTargetLists(
    id: string,
    row: OperationDataType<'web_forms', 'update'>,
    listIds: string[] | null | undefined,
    auth: IAuthKeyPayload,
  ) {
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.getRepo().lockForm(trx, { tenant_id: auth.tenant_id, id });
        const updated = await this.update({ tenant_id: auth.tenant_id, id, row }, {}, trx);
        if (listIds !== undefined) await this.syncTargetLists(trx, auth, id, listIds ?? []);
        return updated;
      });
  }

  /**
   * Replace the form's map_web_forms_lists rows (the source of truth for list
   * targeting — the JSONB target_lists column is still dual-written during
   * the transition, but nothing reads it for behavior anymore). Ids that
   * don't resolve to a live list in the tenant are dropped.
   *
   * Only a static list of people keeps the people a form adds: the next refresh of a smart list
   * replaces its members, and a list of households shows no person. Another list is refused unless the
   * form already has it, so that such a form can still be saved. The same goes for a list of another
   * campaign than the form's.
   */
  private async syncTargetLists(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    formId: string,
    listIds: string[],
  ): Promise<void> {
    const candidates = [...new Set(listIds.map((id) => String(id)))].filter((id) => /^\d+$/.test(id));
    let liveIds: string[] = [];
    if (candidates.length > 0) {
      const rows = await this.getRepo().findLiveListIds(trx, { tenant_id: auth.tenant_id, ids: candidates });
      const unsuitable = rows.filter((list) => list.is_dynamic || list.object !== 'people');
      const campaignId = await this.getRepo().findCampaignId(trx, { tenant_id: auth.tenant_id, id: formId });
      const foreign = rows.filter((list) => String(list.campaign_id) !== campaignId);
      if (unsuitable.length + foreign.length > 0) {
        const target = { tenant_id: auth.tenant_id, web_form_id: formId };
        const present = new Set((await this.getRepo().findTargetListIds(trx, target)).map((r) => String(r.list_id)));
        const added = unsuitable.find((list) => !present.has(String(list.id)));
        if (added) {
          throw new BadRequestError(
            `Form responses can only be added to a static list of people. Remove "${added.name}", then save again.`,
          );
        }
        if (foreign.some((list) => !present.has(String(list.id)))) throw new BadRequestError(OTHER_CAMPAIGN_LIST);
      }
      liveIds = rows.map((r) => String(r.id));
    }

    await this.getRepo().deleteTargetLists(trx, { tenant_id: auth.tenant_id, web_form_id: formId });

    if (liveIds.length > 0) {
      await this.getRepo().insertTargetLists(trx, {
        tenant_id: auth.tenant_id,
        web_form_id: formId,
        list_ids: liveIds,
        user_id: auth.user_id,
      });
    }
  }

  public publishForm(id: string, auth: IAuthKeyPayload) {
    return this.setStatus(id, auth, 'published', null);
  }

  public unpublishForm(id: string, auth: IAuthKeyPayload) {
    return this.setStatus(id, auth, 'draft', null);
  }

  public archiveForm(id: string, auth: IAuthKeyPayload) {
    return this.setStatus(id, auth, 'archived', new Date());
  }

  /**
   * The private preview link of a draft: whoever has it sees the form before it is published. Asking
   * again gives the same link, so one that was already sent keeps working.
   */
  public async sharePreview(id: string, auth: IAuthKeyPayload) {
    const existing = await this.getRepo().getOneById({ id, tenant_id: auth.tenant_id });
    if (!existing) throw new NotFoundError('We couldn’t find that form. It may have been deleted.');
    if (existing.form_type !== 'standard') {
      throw new BadRequestError('A donation page has no private preview link.');
    }
    if (existing.preview_token) return normalizeForm(existing);
    return this.setPreviewToken(id, auth, newPreviewToken());
  }

  /** Turns the private preview link off. The old link stops working at once. */
  public async stopPreview(id: string, auth: IAuthKeyPayload) {
    const existing = await this.getRepo().getOneById({ id, tenant_id: auth.tenant_id });
    if (!existing) throw new NotFoundError('We couldn’t find that form. It may have been deleted.');
    return this.setPreviewToken(id, auth, null);
  }

  private async setPreviewToken(id: string, auth: IAuthKeyPayload, token: string | null) {
    const updated = await this.update({
      tenant_id: auth.tenant_id,
      id,
      row: { preview_token: token, updatedby_id: auth.user_id, updated_at: new Date() },
    });
    return normalizeForm(updated);
  }

  /** Restore always lands in draft — reopening a public link is a deliberate act. */
  public restoreForm(id: string, auth: IAuthKeyPayload) {
    return this.setStatus(id, auth, 'draft', null);
  }

  /**
   * Hard delete is only allowed for a zero-response draft; everything else must be archived. Entries
   * of a sign-up sheet that wait for a staff decision count as responses here: they are stored with
   * the form and nowhere else. The volunteer gates of the form's sign-up sheet links end with it.
   */
  public async deleteForm(id: string, auth: IAuthKeyPayload): Promise<boolean> {
    const repo = this.getRepo();
    const existing = (await repo.getOneById({ id, tenant_id: auth.tenant_id })) as { status?: string } | undefined;
    if (!existing) throw new NotFoundError('We couldn’t find that form. It may have been deleted.');
    const count = await repo.countSubmissions(auth.tenant_id, id);
    if (existing.status !== 'draft' || count > 0) {
      throw new BadRequestError(
        'Only a draft with no responses can be deleted. Archive it instead; archiving is reversible.',
      );
    }
    const deleted = await repo.transaction().execute(async (trx: Transaction<Models>) => {
      // Counted in the transaction, so an entry a tablet uploads while this runs is not deleted unseen.
      const waiting = await repo.countSheetEntriesWaiting({ tenant_id: auth.tenant_id, form_id: id }, trx);
      if (waiting > 0) throw new BadRequestError(sheetEntriesWaitingMessage(waiting));
      await repo.deleteSheetLinkGates({ tenant_id: auth.tenant_id, form_id: id }, trx);
      return repo.delete({ tenant_id: auth.tenant_id, id }, trx);
    });
    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'delete',
        entity: 'web_forms',
        entity_id: id,
        quantity: 1,
        metadata: { id },
      });
    } catch (err: unknown) {
      logger.error({ err }, 'Failed to log delete activity');
    }
    return deleted;
  }

  public async getFormSubmissions(id: string, tenantId: string, cursor?: number) {
    await this.getRepo().assertWithinPin({ tenant_id: tenantId, ids: [id] });
    const limit = 25;
    const offset = cursor ?? 0;
    const rows = await this.getRepo().getFormSubmissions(tenantId, id, limit + 1, offset);
    const total = await this.getRepo().countSubmissions(tenantId, id);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((row) => {
      const answersRaw = row['answers'];
      const answers =
        typeof answersRaw === 'string' ? safeJson(answersRaw, {}) : ((answersRaw as Record<string, unknown>) ?? {});
      const name = `${row['first_name'] ?? ''} ${row['last_name'] ?? ''}`.trim();
      return {
        id: String(row['id']),
        person_id: String(row['person_id']),
        person_name: name || null,
        answers,
        created_at: row['created_at'] as Date | string,
        source: row['source'] === 'stall' ? ('stall' as const) : ('web' as const),
        submitted_at: (row['submitted_at'] as Date | string | null) ?? null,
      };
    });
    return { items, total, nextCursor: hasMore ? offset + limit : null };
  }

  private async setStatus(
    id: string,
    auth: IAuthKeyPayload,
    status: 'draft' | 'published' | 'archived',
    archivedAt: Date | null,
  ) {
    const existing = await this.getRepo().getOneById({ id, tenant_id: auth.tenant_id });
    if (!existing) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that form. It may have been deleted.' });
    }
    const updated = await this.update({
      tenant_id: auth.tenant_id,
      id,
      row: { status, archived_at: archivedAt, updatedby_id: auth.user_id, updated_at: new Date() },
    });
    return normalizeForm(updated);
  }

  private uniqueSlug(tenantId: string, name: string, excludeId?: string): Promise<string> {
    // Shared slug strategy (lib/slug.ts) — same base + collision suffixes as
    // persons/households/companies record slugs.
    return uniqueSlug(slugifyRecordName(name, 'form'), (candidate) =>
      this.getRepo().slugExists(tenantId, candidate, excludeId),
    );
  }

  /** Legacy add/update path accepts 'active'; the DB only knows the lifecycle statuses. */
  private mapLegacyStatus(status: string | undefined): 'draft' | 'published' | 'archived' {
    if (status === 'archived') return 'archived';
    if (status === 'draft') return 'draft';
    return 'published';
  }
}
