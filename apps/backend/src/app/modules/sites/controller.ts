import type {
  IAuthKeyPayload,
  PublicSite,
  SaveSiteType,
  SiteDetail,
  SiteEditorData,
  SiteStatus,
} from '../../../../../../libs/common/src';
import {
  extractNewsletterImagePublicIds,
  isNewsletterImageType,
  newsletterImageUrl,
  normSiteContent,
  siteAccent,
} from '../../../../../../libs/common/src';
import { env } from '../../../env';
import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import { readCustomDomain } from '../../lib/custom-domain';
import { hasPlanFeature } from '../../lib/plan-gate';
import { publicOrgName } from '../../lib/public-tenant';
import { SitesRepo, type SiteRow } from './repositories/sites.repo';

const NO_SITE_MESSAGE = 'Save your website first.';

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

  /** Null while the workspace has not made a site. */
  public async get(auth: IAuthKeyPayload): Promise<SiteDetail | null> {
    const row = await this.repo.findSite(auth.tenant_id);
    return row ? toDetail(row) : null;
  }

  /** The site with what its editor offers beside it: the organization's name and the forms to choose from. */
  public async getEditor(auth: IAuthKeyPayload): Promise<SiteEditorData> {
    const [site, orgName, forms] = await Promise.all([
      this.get(auth),
      publicOrgName(auth.tenant_id),
      this.repo.listFormChoices(auth.tenant_id),
    ]);
    return { site, orgName, forms };
  }

  public async save(input: SaveSiteType, auth: IAuthKeyPayload): Promise<SiteDetail> {
    await this.refuseForeignForms(input, auth.tenant_id);
    await this.refuseForeignPicture(input.content.photo_url, auth.tenant_id);
    return toDetail(await this.repo.save(auth.tenant_id, auth.user_id, input));
  }

  public async publish(auth: IAuthKeyPayload): Promise<SiteDetail> {
    return this.setStatus(auth, 'published');
  }

  public async unpublish(auth: IAuthKeyPayload): Promise<SiteDetail> {
    return this.setStatus(auth, 'draft');
  }

  /**
   * What a visitor's browser gets. Null when there is nothing to show: no site, a site that is not
   * public, or a plan without forms, where the pages a site is built from are closed as well.
   * A form that is not open is left out instead of shown closed.
   */
  public async getPublic(tenant: { id: string; slug: string }): Promise<PublicSite | null> {
    const row = await this.repo.findSite(tenant.id);
    if (!row || row.status !== 'published') return null;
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

  private async setStatus(auth: IAuthKeyPayload, status: SiteStatus): Promise<SiteDetail> {
    const row = await this.repo.setStatus(auth.tenant_id, auth.user_id, status);
    if (!row) throw new NotFoundError(NO_SITE_MESSAGE);
    return toDetail(row);
  }

  /** A site shows only the workspace's own forms, each in a place that fits its kind. */
  private async refuseForeignForms(input: SaveSiteType, tenantId: string): Promise<void> {
    const shown = [input.main_form_id, input.updates_form_id].filter((id): id is string => id != null);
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
