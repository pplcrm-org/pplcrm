import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { Transaction } from 'kysely';

import type {
  IAuthKeyPayload,
  PublicSite,
  SaveSiteType,
  SiteDetail,
  SiteEditorData,
  SiteReadyPlace,
  SiteStatus,
} from '../../../../../../libs/common/src';
import {
  SITE_READY_FORM,
  SITE_READY_FORMS,
  extractNewsletterImagePublicIds,
  isNewsletterImageType,
  newsletterImageUrl,
  normSiteContent,
  siteAccent,
} from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import { readCustomDomain } from '../../lib/custom-domain';
import { hasPlanFeature } from '../../lib/plan-gate';
import { publicOrgName } from '../../lib/public-tenant';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { SitesRepo, type SiteRow } from './repositories/sites.repo';

const NO_SITE_MESSAGE = 'Save your website first.';
/** 24 random bytes: 32 characters in the link, far too many to guess. */
const PREVIEW_TOKEN_BYTES = 24;

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
/** Compared as equal-length digests, so the time it takes says nothing about the stored word. */
const sameToken = (sent: string, stored: string): boolean => timingSafeEqual(digest(sent), digest(stored));

function toDetail(row: SiteRow): SiteDetail {
  return {
    template: row.template,
    accent: siteAccent(row.template, row.accent),
    status: row.status,
    content: normSiteContent(row.content),
    main_form_id: row.main_form_id,
    updates_form_id: row.updates_form_id,
    donation_form_id: row.donation_form_id,
    show_events: row.show_events,
    show_shifts: row.show_shifts,
  };
}

/**
 * The one-page website of an organization, for its owners and Admins. Visitors get it from
 * `getPublic`, through the public route.
 */
export class SitesController {
  private readonly repo = new SitesRepo();
  private readonly activity = new UserActivityRepo();

  /** Null while the workspace has not made a site. */
  public async get(auth: IAuthKeyPayload): Promise<SiteDetail | null> {
    const row = await this.repo.findSite(auth.tenant_id);
    return row ? toDetail(row) : null;
  }

  /** The site with what its editor offers beside it: the organization's name and the forms to choose from. */
  public async getEditor(auth: IAuthKeyPayload): Promise<SiteEditorData> {
    const [row, orgName, forms] = await Promise.all([
      this.repo.findSite(auth.tenant_id),
      publicOrgName(auth.tenant_id),
      this.repo.listFormChoices(auth.tenant_id),
    ]);
    return { site: row ? toDetail(row) : null, orgName, forms, previewToken: row?.preview_token ?? null };
  }

  /**
   * Saves the site. Where it asks for a ready-made form, that form is made in the same step, so a
   * refused save leaves no form behind.
   */
  public async save(input: SaveSiteType, auth: IAuthKeyPayload): Promise<SiteDetail> {
    await this.refuseForeignForms(input, auth.tenant_id);
    await this.refuseForeignPicture(input.content.photo_url, auth.tenant_id);
    const row = await this.repo.transaction().execute(async (trx) => {
      const site = {
        ...input,
        main_form_id: await this.formOf('main', input.main_form_id, input, auth, trx),
        updates_form_id: await this.formOf('updates', input.updates_form_id, input, auth, trx),
      };
      return this.repo.save(auth.tenant_id, auth.user_id, site, trx);
    });
    return toDetail(row);
  }

  /** Saves, and answers with what the editor shows next: the forms now include any that were just made. */
  public async saveFromEditor(input: SaveSiteType, auth: IAuthKeyPayload): Promise<SiteEditorData> {
    await this.save(input, auth);
    return this.getEditor(auth);
  }

  public async publish(auth: IAuthKeyPayload): Promise<SiteDetail> {
    return this.setStatus(auth, 'published');
  }

  public async unpublish(auth: IAuthKeyPayload): Promise<SiteDetail> {
    return this.setStatus(auth, 'draft');
  }

  /**
   * Turns the private preview link on and answers with its word. A link that is already on keeps its
   * word, so a link someone was sent keeps working.
   */
  public async sharePreview(auth: IAuthKeyPayload): Promise<{ previewToken: string }> {
    const current = await this.repo.findSite(auth.tenant_id);
    if (!current) throw new NotFoundError(NO_SITE_MESSAGE);
    if (current.preview_token) return { previewToken: current.preview_token };
    const previewToken = randomBytes(PREVIEW_TOKEN_BYTES).toString('base64url');
    await this.repo.setPreviewToken(auth.tenant_id, auth.user_id, previewToken);
    return { previewToken };
  }

  /** Turns the private preview link off. The old link stops working at once. */
  public async stopPreview(auth: IAuthKeyPayload): Promise<{ previewToken: null }> {
    const row = await this.repo.setPreviewToken(auth.tenant_id, auth.user_id, null);
    if (!row) throw new NotFoundError(NO_SITE_MESSAGE);
    return { previewToken: null };
  }

  /**
   * What a visitor's browser gets. Null when there is nothing to show: no site, a site that is not
   * public, or a plan without forms, where the pages a site is built from are closed as well.
   * A form that is not open is left out instead of shown closed.
   */
  public async getPublic(tenant: { id: string; slug: string }): Promise<PublicSite | null> {
    const row = await this.repo.findSite(tenant.id);
    if (!row || row.status !== 'published') return null;
    return this.toPublic(row, tenant);
  }

  /**
   * The saved site for someone who holds its private preview link, published or not. Null for a
   * wrong or switched-off link, with nothing to tell the two apart.
   */
  public async getPreview(tenant: { id: string; slug: string }, token: string): Promise<PublicSite | null> {
    const row = await this.repo.findSite(tenant.id);
    if (!row?.preview_token || !sameToken(token, row.preview_token)) return null;
    return this.toPublic(row, tenant);
  }

  private async toPublic(row: SiteRow, tenant: { id: string; slug: string }): Promise<PublicSite | null> {
    if (!(await hasPlanFeature(this.repo.db, tenant.id, 'forms'))) return null;

    const ids = [row.main_form_id, row.updates_form_id, row.donation_form_id].filter((id): id is string => id != null);
    const [orgName, forms, ownDomain] = await Promise.all([
      publicOrgName(tenant.id),
      this.repo.findForms(tenant.id, ids),
      readCustomDomain(this.repo.db, tenant.id),
    ]);
    const openSlug = (id: string | null, donation: boolean): string | null => {
      const form = forms.find((candidate) => candidate.id === id);
      return form && form.status === 'published' && form.isDonation === donation ? form.slug : null;
    };

    return {
      orgName,
      tenantSlug: tenant.slug,
      template: row.template,
      accent: siteAccent(row.template, row.accent),
      content: normSiteContent(row.content),
      mainFormSlug: openSlug(row.main_form_id, false),
      updatesFormSlug: openSlug(row.updates_form_id, false),
      donationSlug: openSlug(row.donation_form_id, true),
      showEvents: row.show_events,
      showShifts: row.show_shifts,
      canonicalUrl:
        ownDomain?.status === 'active'
          ? `https://${ownDomain.host}/`
          : `https://${tenant.slug}.${env.publicBaseDomain.toLowerCase()}/`,
    };
  }

  /**
   * The form for a place: the chosen one, or the ready-made one. A ready-made form that the workspace
   * still has is used again, so taking it off the page and putting it back makes no second one.
   */
  private async formOf(
    place: SiteReadyPlace,
    choice: string | null,
    input: SaveSiteType,
    auth: IAuthKeyPayload,
    trx: Transaction<Models>,
  ): Promise<string | null> {
    if (choice !== SITE_READY_FORM) return choice;
    const ready = SITE_READY_FORMS[place];
    const existing = await this.repo.findFormNamed(auth.tenant_id, ready.name, trx);
    if (existing) return existing;

    const campaignId = await this.repo.findFormCampaign(auth.tenant_id, input.campaign_id ?? pinnedCampaignId(), trx);
    if (!campaignId) throw new BadRequestError('Choose a campaign that is not archived, then save again.');
    const id = await this.repo.addReadyForm({ tenantId: auth.tenant_id, userId: auth.user_id, campaignId }, ready, trx);
    await this.activity.log(
      {
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'create',
        entity: 'web_forms',
        entity_id: id,
        quantity: 1,
        metadata: { id, entity_label: ready.name },
      },
      trx,
    );
    return id;
  }

  private async setStatus(auth: IAuthKeyPayload, status: SiteStatus): Promise<SiteDetail> {
    const row = await this.repo.setStatus(auth.tenant_id, auth.user_id, status);
    if (!row) throw new NotFoundError(NO_SITE_MESSAGE);
    return toDetail(row);
  }

  /** A site shows only the workspace's own forms, each in a place that fits its kind. */
  private async refuseForeignForms(input: SaveSiteType, tenantId: string): Promise<void> {
    const shown = [input.main_form_id, input.updates_form_id].filter(
      (id): id is string => id != null && id !== SITE_READY_FORM,
    );
    const ids = [...new Set([...shown, ...(input.donation_form_id ? [input.donation_form_id] : [])])];
    const forms = await this.repo.findForms(tenantId, ids);
    const byId = new Map(forms.map((form) => [form.id, form]));
    for (const id of shown) {
      const form = byId.get(id);
      if (!form) throw new BadRequestError('We couldn’t find that form. It may have been deleted.');
      if (form.isDonation) {
        throw new BadRequestError('A donation page has its own address. Choose it under Giving instead.');
      }
    }
    if (input.donation_form_id) {
      const page = byId.get(input.donation_form_id);
      if (!page) throw new BadRequestError('We couldn’t find that donation page. It may have been deleted.');
      if (!page.isDonation) throw new BadRequestError('Choose a donation page under Giving.');
    }
  }

  /** The picture must be one that this workspace uploaded, at the address the upload returned. */
  private async refuseForeignPicture(photoUrl: string, tenantId: string): Promise<void> {
    if (!photoUrl) return;
    const refusal = new BadRequestError('We couldn’t find that picture. Upload it again.');
    const [publicId, ...others] = extractNewsletterImagePublicIds(photoUrl);
    if (!publicId || others.length > 0) throw refusal;
    const contentType = await this.repo.findImageType(tenantId, publicId);
    if (!isNewsletterImageType(contentType)) throw refusal;
    if (photoUrl !== newsletterImageUrl(env.apiUrl, publicId, contentType)) throw refusal;
  }
}
