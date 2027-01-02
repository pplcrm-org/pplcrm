import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  SITE_READY_FORM,
  SITE_READY_FORMS,
  SITE_TEMPLATES,
  SITE_TEMPLATE_INFO,
  defaultSiteContent,
  newsletterImageUrl,
  type IAuthKeyPayload,
  type SaveSiteType,
} from '../../../../../../libs/common/src';
import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import {
  addForm,
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import { SitesController } from './controller';
import sitesPublicRoute from './routes/sites-public.route';

/** The one-page website of an organization: what staff save, and what a visitor is given. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixtures set only the columns the tests are about
const db: any = BaseRepository.dbInstance;
const sites = new SitesController();

describe('the one-page website', () => {
  let w: FormWorkspace;
  let other: FormWorkspace;
  let auth: IAuthKeyPayload;
  let app: FastifyInstance;
  let visitor = 0;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(sitesPublicRoute, { prefix: '/api/site' });
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedFormWorkspace();
    other = await seedFormWorkspace();
    auth = { tenant_id: w.tenantId, user_id: w.userId, name: 'Sam Staff', session_id: 'sites-spec', role: 'owner' };
  });
  afterEach(async () => {
    for (const workspace of [w, other]) {
      for (const table of ['sites', 'newsletter_images', 'files']) {
        await db.deleteFrom(table).where('tenant_id', '=', workspace.tenantId).execute();
      }
      await removeFormWorkspace(workspace);
    }
  });

  const draft = (change: Partial<SaveSiteType> = {}): SaveSiteType => ({
    template: 'church',
    accent: SITE_TEMPLATE_INFO.church.accents[0] ?? '',
    content: { ...defaultSiteContent('church'), name: 'Grace Chapel' },
    main_form_id: null,
    updates_form_id: null,
    donation_form_id: null,
    show_events: true,
    show_shifts: true,
    ...change,
  });
  const visit = (workspace: FormWorkspace = w) => sites.getPublic({ id: workspace.tenantId, slug: workspace.slug });
  const setPlan = (subscription_plan: string, demo_mode_at: Date | null = null) =>
    db.updateTable('tenants').set({ subscription_plan, demo_mode_at }).where('id', '=', w.tenantId).execute();
  const request = async (query: string) => {
    visitor += 1;
    const res = await app.inject({ method: 'GET', url: `/api/site${query}`, remoteAddress: `10.91.0.${visitor}` });
    return { status: res.statusCode, body: res.json() };
  };

  /** A picture the workspace uploaded, as the newsletter image upload stores it. Returns its public address. */
  async function addPicture(workspace: FormWorkspace): Promise<string> {
    const file = await db
      .insertInto('files')
      .values({
        tenant_id: workspace.tenantId,
        filename: 'hall.png',
        mime_type: 'image/png',
        size_bytes: 10,
        storage_key: `uploads/${workspace.tenantId}/${randomId()}_hall.png`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const publicId = `${randomId()}${randomId()}abcdefgh`.slice(0, 22);
    await db
      .insertInto('newsletter_images')
      .values({
        tenant_id: workspace.tenantId,
        public_id: publicId,
        file_id: file.id,
        content_type: 'image/png',
        size_bytes: 10,
      })
      .execute();
    return newsletterImageUrl(env.apiUrl, publicId, 'image/png');
  }

  describe('saving', () => {
    it('has no site until the first save, which makes a draft', async () => {
      expect(await sites.get(auth)).toBeNull();
      const saved = await sites.save(draft(), auth);
      expect(saved).toMatchObject({ template: 'church', status: 'draft' });
      expect(saved.content.name).toBe('Grace Chapel');
      expect(await sites.get(auth)).toEqual(saved);
    });

    it.each(SITE_TEMPLATES)('stores a site of the %s template with the texts of its own', async (template) => {
      const content = {
        ...defaultSiteContent(template),
        quote: 'I learned to read there.',
        quote_by: 'Farah N.',
        directions: 'Bus 4 stops outside.',
      };
      const accent = SITE_TEMPLATE_INFO[template].accents[0] ?? '';
      const saved = await sites.save(draft({ template, accent, content }), auth);
      expect(saved).toMatchObject({ template, accent });
      expect((await sites.get(auth))?.content).toMatchObject({
        quote: 'I learned to read there.',
        quote_by: 'Farah N.',
        directions: 'Bus 4 stops outside.',
      });
    });

    it('keeps one site per workspace, and a save does not take a published site down', async () => {
      await sites.save(draft(), auth);
      await sites.publish(auth);
      const again = await sites.save(
        draft({ template: 'office', accent: SITE_TEMPLATE_INFO.office.accents[1] ?? '' }),
        auth,
      );
      expect(again).toMatchObject({ template: 'office', accent: '#23427A', status: 'published' });
      const rows = await db.selectFrom('sites').select('id').where('tenant_id', '=', w.tenantId).execute();
      expect(rows).toHaveLength(1);
    });

    it('refuses to publish or take down a site that was never saved', async () => {
      await expect(sites.publish(auth)).rejects.toThrow('Save your website first.');
      await expect(sites.unpublish(auth)).rejects.toThrow('Save your website first.');
    });

    it('reads stored text through the shared rules, so a damaged row still gives a whole site', async () => {
      await sites.save(draft(), auth);
      await db
        .updateTable('sites')
        .set({ content: JSON.stringify({ name: 7, facts: 'none', headline: '  Welcome  ' }), accent: '#000000' })
        .where('tenant_id', '=', w.tenantId)
        .execute();
      const read = await sites.get(auth);
      expect(read?.content).toMatchObject({ name: '', facts: [], points: [], headline: 'Welcome' });
      // A colour the template does not offer falls back to its first.
      expect(read?.accent).toBe(SITE_TEMPLATE_INFO.church.accents[0]);
    });
  });

  describe('the forms it shows', () => {
    it('takes its own form and donation page, each in the place for its kind', async () => {
      const visitForm = await addForm(w, 'plan-a-visit');
      const giving = await addForm(w, 'give', { form_type: 'donation' });
      const saved = await sites.save(draft({ main_form_id: visitForm, donation_form_id: giving }), auth);
      expect(saved).toMatchObject({ main_form_id: visitForm, donation_form_id: giving });
    });

    it('refuses a donation page where a form is shown, and a form as the donation page', async () => {
      const form = await addForm(w, 'signup');
      const giving = await addForm(w, 'give', { form_type: 'recurring_donation' });
      await expect(sites.save(draft({ main_form_id: giving }), auth)).rejects.toThrow(/has its own address/);
      await expect(sites.save(draft({ updates_form_id: giving }), auth)).rejects.toThrow(/has its own address/);
      await expect(sites.save(draft({ donation_form_id: form }), auth)).rejects.toThrow(/Choose a donation page/);
      expect(await sites.get(auth)).toBeNull();
    });

    it('refuses the form of another workspace, in every place', async () => {
      const theirs = await addForm(other, 'theirs');
      const theirGiving = await addForm(other, 'their-giving', { form_type: 'donation' });
      await expect(sites.save(draft({ main_form_id: theirs }), auth)).rejects.toThrow(/couldn’t find that form/);
      await expect(sites.save(draft({ updates_form_id: theirs }), auth)).rejects.toThrow(/couldn’t find that form/);
      await expect(sites.save(draft({ donation_form_id: theirGiving }), auth)).rejects.toThrow(
        /couldn’t find that donation page/,
      );
      expect(await sites.get(auth)).toBeNull();
    });

    it('forgets a form that is deleted, and keeps the rest of the site', async () => {
      const form = await addForm(w, 'signup');
      await sites.save(draft({ main_form_id: form }), auth);
      await db.deleteFrom('web_forms').where('id', '=', form).where('tenant_id', '=', w.tenantId).execute();
      expect(await sites.get(auth)).toMatchObject({ main_form_id: null, template: 'church' });
    });
  });

  describe('the ready-made contact form and newsletter sign-up', () => {
    const ready = (change: Partial<SaveSiteType> = {}) =>
      draft({ main_form_id: SITE_READY_FORM, updates_form_id: SITE_READY_FORM, ...change });
    const formsOf = (workspace: FormWorkspace = w) =>
      db.selectFrom('web_forms').selectAll().where('tenant_id', '=', workspace.tenantId).orderBy('name').execute();

    it('are made by the save, and a visitor can send both once the site is published', async () => {
      const saved = await sites.save(ready(), auth);
      await sites.publish(auth);
      const [contact, newsletter] = await formsOf();
      expect(saved).toMatchObject({ main_form_id: contact.id, updates_form_id: newsletter.id });
      // Somebody has to read a message. A sign-up needs no answer.
      expect(contact).toMatchObject({ status: 'published', campaign_id: w.officeId, send_alert: true });
      expect(newsletter).toMatchObject({ status: 'published', campaign_id: w.officeId, send_alert: false });

      const page = await visit();
      expect(page).toMatchObject({ mainFormSlug: contact.slug, updatesFormSlug: newsletter.slug });
      await submitForm(w, contact.slug, {
        full_name: 'Ana Ruiz',
        email: 'ana@example.com',
        notes: 'Is there parking?',
      });
      await submitForm(w, newsletter.slug, { email: 'bo@example.com' });
      const answers = await db
        .selectFrom('form_submissions')
        .select(['form_id', 'answers'])
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(answers).toHaveLength(2);
      expect(answers.find((row: { form_id: string }) => row.form_id === contact.id).answers).toMatchObject({
        notes: 'Is there parking?',
      });
    });

    it('subscribe whoever signs up, and a person with a question only when they tick the box', async () => {
      await sites.save(ready(), auth);
      const [contact, newsletter] = await formsOf();
      const subscribed = async (): Promise<string[]> => {
        const rows = await db
          .selectFrom('campaign_subscriptions')
          .select('email')
          .where('tenant_id', '=', w.tenantId)
          .orderBy('email')
          .execute();
        return rows.map((row: { email: string }) => row.email);
      };
      await submitForm(w, contact.slug, { full_name: 'Ana Ruiz', email: 'ana@example.com' });
      expect(await subscribed()).toEqual([]);
      await submitForm(w, contact.slug, { full_name: 'Bo Li', email: 'bo@example.com', email_updates: 'yes' });
      await submitForm(w, newsletter.slug, { email: 'cy@example.com' });
      expect(await subscribed()).toEqual(['bo@example.com', 'cy@example.com']);

      // Switched off in Forms: the question is gone, and so is the consent, also from an old copy of the form.
      const fields = contact.fields.map((each: { key: string }) =>
        each.key === 'email_updates' ? { ...each, on: false } : each,
      );
      await db
        .updateTable('web_forms')
        .set({ fields: JSON.stringify(fields) })
        .where('id', '=', contact.id)
        .where('tenant_id', '=', w.tenantId)
        .execute();
      await submitForm(w, contact.slug, { full_name: 'Di Oh', email: 'di@example.com' });
      await submitForm(w, contact.slug, { full_name: 'Ed Um', email: 'ed@example.com', email_updates: 'yes' });
      expect(await subscribed()).toEqual(['bo@example.com', 'cy@example.com']);
    });

    it('stay off once taken off, and come back as the same form', async () => {
      const first = await sites.save(ready(), auth);
      const without = await sites.save(draft(), auth);
      expect(without).toMatchObject({ main_form_id: null, updates_form_id: null });
      expect(await sites.save(ready(), auth)).toMatchObject({
        main_form_id: first.main_form_id,
        updates_form_id: first.updates_form_id,
      });
      expect(await formsOf()).toHaveLength(2);
    });

    it('are made anew when the old one is archived, and never taken from another workspace', async () => {
      await addForm(other, 'theirs', { name: SITE_READY_FORMS.main.name });
      await addForm(w, 'old', { name: SITE_READY_FORMS.main.name, status: 'archived' });
      const saved = await sites.save(ready({ updates_form_id: null }), auth);
      const mine = await formsOf();
      expect(mine).toHaveLength(2);
      const made = mine.find((form: { status: string }) => form.status === 'published');
      expect(saved.main_form_id).toBe(made.id);
    });

    it('collect consent for the campaign the person works in, and not for one of another workspace', async () => {
      await expect(sites.save(ready({ campaign_id: other.electionId }), auth)).rejects.toThrow();
      expect(await formsOf()).toHaveLength(0);
      await sites.save(ready({ campaign_id: w.electionId }), auth);
      expect((await formsOf()).map((form: { campaign_id: string }) => form.campaign_id)).toEqual([
        w.electionId,
        w.electionId,
      ]);
    });

    it('leave no form behind when the save is refused', async () => {
      const giving = await addForm(w, 'give', { form_type: 'donation' });
      await expect(sites.save(ready({ updates_form_id: giving }), auth)).rejects.toThrow(/has its own address/);
      // Refused by the database, after the forms were added.
      await expect(sites.save(ready({ accent: 'red' }), auth)).rejects.toThrow();
      expect(await formsOf()).toHaveLength(1);
      expect(await sites.get(auth)).toBeNull();
    });

    it('are among the forms the editor gets back from the save', async () => {
      const { site, forms } = await sites.saveFromEditor(ready(), auth);
      expect(forms.map(({ id }) => id).sort()).toEqual([site?.main_form_id, site?.updates_form_id].sort());
    });
  });

  describe('the private preview link', () => {
    const preview = (token: string, workspace: FormWorkspace = w) =>
      sites.getPreview({ id: workspace.tenantId, slug: workspace.slug }, token);

    it('cannot be made before the site is saved', async () => {
      await expect(sites.sharePreview(auth)).rejects.toThrow(/Save your website first/);
      await expect(sites.stopPreview(auth)).rejects.toThrow(/Save your website first/);
    });

    it('shows a draft to whoever holds it, and to nobody without it', async () => {
      await sites.save(draft(), auth);
      expect((await sites.getEditor(auth)).previewToken).toBeNull();
      const { previewToken } = await sites.sharePreview(auth);
      expect(previewToken.length).toBeGreaterThanOrEqual(32);
      expect((await sites.getEditor(auth)).previewToken).toBe(previewToken);

      // The site is a draft: the address itself shows nothing.
      expect(await visit()).toBeNull();
      expect(await preview(previewToken)).toMatchObject({ template: 'church', tenantSlug: w.slug });
      expect(await preview(`${previewToken}x`)).toBeNull();
      expect(await preview('')).toBeNull();
    });

    it('keeps its word when asked for again, and stops working once turned off', async () => {
      await sites.save(draft(), auth);
      const first = await sites.sharePreview(auth);
      expect(await sites.sharePreview(auth)).toEqual(first);

      expect(await sites.stopPreview(auth)).toEqual({ previewToken: null });
      expect(await preview(first.previewToken)).toBeNull();
      // A new link has a new word; the old one stays dead.
      const second = await sites.sharePreview(auth);
      expect(second.previewToken).not.toBe(first.previewToken);
      expect(await preview(first.previewToken)).toBeNull();
      expect(await preview(second.previewToken)).not.toBeNull();
    });

    it('shows what was last saved, and survives a save and a publish', async () => {
      await sites.save(draft(), auth);
      const { previewToken } = await sites.sharePreview(auth);
      await sites.save(draft({ content: { ...defaultSiteContent('church'), headline: 'A new headline' } }), auth);
      expect((await preview(previewToken))?.content.headline).toBe('A new headline');
      await sites.publish(auth);
      expect(await preview(previewToken)).not.toBeNull();
    });

    it('never opens the site of another workspace, and is closed on Free', async () => {
      await sites.save(draft(), auth);
      const { previewToken } = await sites.sharePreview(auth);
      expect(await preview(previewToken, other)).toBeNull();
      await setPlan('free');
      expect(await preview(previewToken)).toBeNull();
    });

    it('is answered by the public route only with the right word, and never stored or listed', async () => {
      await sites.save(draft(), auth);
      const { previewToken } = await sites.sharePreview(auth);
      const open = await app.inject({ method: 'GET', url: `/api/site?t=${w.slug}&preview=${previewToken}` });
      expect(open.statusCode).toBe(200);
      expect(open.json()).toMatchObject({ template: 'church' });
      expect(open.headers['cache-control']).toBe('no-store');
      expect(open.headers['x-robots-tag']).toBe('noindex');

      expect((await request(`?t=${w.slug}&preview=wrong-word`)).status).toBe(404);
      expect((await request(`?t=${w.slug}&preview=${'x'.repeat(200)}`)).status).toBe(404);
      // Without the word the draft stays closed.
      expect((await request(`?t=${w.slug}`)).status).toBe(404);
    });
  });

  describe('what the editor is given', () => {
    it('offers the workspace’s own forms and donation pages that are not archived, by name', async () => {
      await addForm(w, 'visit', { name: 'Plan a visit' });
      await addForm(w, 'news', { name: 'Newsletter', status: 'draft' });
      await addForm(w, 'give', { name: 'Building fund', form_type: 'donation' });
      await addForm(w, 'old', { name: 'Old survey', status: 'archived' });
      await addForm(other, 'theirs', { name: 'Not ours' });

      const editor = await sites.getEditor(auth);
      expect(editor.site).toBeNull();
      expect(editor.orgName).toBe('Public forms');
      expect(editor.forms.map(({ name, slug, status, isDonation }) => ({ name, slug, status, isDonation }))).toEqual([
        { name: 'Building fund', slug: 'give', status: 'published', isDonation: true },
        { name: 'Newsletter', slug: 'news', status: 'draft', isDonation: false },
        { name: 'Plan a visit', slug: 'visit', status: 'published', isDonation: false },
      ]);
    });
  });

  describe('the picture', () => {
    it('takes a picture the workspace uploaded, at the address the upload gave', async () => {
      const photo_url = await addPicture(w);
      const saved = await sites.save(draft({ content: { ...draft().content, photo_url } }), auth);
      expect(saved.content.photo_url).toBe(photo_url);
    });

    it('refuses the picture of another workspace, and any other address', async () => {
      const theirs = await addPicture(other);
      const mine = await addPicture(w);
      const withPhoto = (photo_url: string): SaveSiteType => draft({ content: { ...draft().content, photo_url } });
      for (const address of [
        theirs,
        'https://example.com/photo.png',
        // Its own picture, but served from somewhere else.
        mine.replace(env.apiUrl.replace(/\/+$/, ''), 'https://example.com'),
        `${mine}?next=${theirs}`,
      ]) {
        await expect(sites.save(withPhoto(address), auth)).rejects.toThrow(/couldn’t find that picture/);
      }
      expect(await sites.get(auth)).toBeNull();
    });
  });

  describe('what a visitor is given', () => {
    it('is nothing for a draft, the site once published, and nothing again once taken down', async () => {
      await sites.save(draft(), auth);
      expect(await visit()).toBeNull();

      await sites.publish(auth);
      const shown = await visit();
      expect(shown).toMatchObject({
        orgName: 'Public forms',
        tenantSlug: w.slug,
        template: 'church',
        accent: '#2F5D4A',
        mainFormSlug: null,
        updatesFormSlug: null,
        donationSlug: null,
        showEvents: true,
        showShifts: true,
      });
      expect(shown?.content.name).toBe('Grace Chapel');
      const { published_at } = await db
        .selectFrom('sites')
        .select('published_at')
        .where('tenant_id', '=', w.tenantId)
        .executeTakeFirstOrThrow();
      expect(published_at).toBeInstanceOf(Date);

      await sites.unpublish(auth);
      expect(await visit()).toBeNull();
    });

    it('names a form by its public address only while the form is published', async () => {
      const open = await addForm(w, 'plan-a-visit');
      const notYet = await addForm(w, 'newsletter', { status: 'draft' });
      const giving = await addForm(w, 'give', { form_type: 'donation' });
      await sites.save(draft({ main_form_id: open, updates_form_id: notYet, donation_form_id: giving }), auth);
      await sites.publish(auth);
      expect(await visit()).toMatchObject({
        mainFormSlug: 'plan-a-visit',
        updatesFormSlug: null,
        donationSlug: 'give',
      });

      await db.updateTable('web_forms').set({ status: 'archived' }).where('id', '=', open).execute();
      await db.updateTable('web_forms').set({ status: 'published' }).where('id', '=', notYet).execute();
      expect(await visit()).toMatchObject({ mainFormSlug: null, updatesFormSlug: 'newsletter' });
    });

    it('is closed on Free, and open again after an upgrade or with the demo data', async () => {
      await sites.save(draft(), auth);
      await sites.publish(auth);
      await setPlan('free');
      expect(await visit()).toBeNull();
      // Staff still see what they made.
      expect((await sites.get(auth))?.status).toBe('published');

      await setPlan('grassroots');
      expect(await visit()).not.toBeNull();
      await setPlan('free', new Date());
      expect(await visit()).not.toBeNull();
    });

    it('never gives one workspace the site of another', async () => {
      await sites.save(draft(), auth);
      await sites.publish(auth);
      expect(await visit(other)).toBeNull();
    });
  });

  describe('the one address search engines list a site under', () => {
    const connect = (status: 'pending' | 'active') =>
      db
        .updateTable('tenants')
        .set({
          custom_domain: `www.${w.slug}.example.org`,
          custom_domain_status: status,
          custom_domain_added_at: new Date(),
        })
        .where('id', '=', w.tenantId)
        .execute();

    beforeEach(async () => {
      await sites.save(draft(), auth);
      await sites.publish(auth);
    });

    it('is the pplforms address of a workspace without a domain of its own', async () => {
      expect((await visit())?.canonicalUrl).toBe(`https://${w.slug}.${env.publicBaseDomain.toLowerCase()}/`);
    });

    it('stays the pplforms address while the workspace’s own domain is not live', async () => {
      await connect('pending');
      expect((await visit())?.canonicalUrl).toBe(`https://${w.slug}.${env.publicBaseDomain.toLowerCase()}/`);
    });

    it('is the workspace’s own domain once that is live', async () => {
      await connect('active');
      expect((await visit())?.canonicalUrl).toBe(`https://www.${w.slug}.example.org/`);
    });
  });

  describe('GET /api/site', () => {
    it('answers 404 without an organization, for an unknown one, and for a site that is not public', async () => {
      const missing = { status: 404, body: { error: 'There is no website at this address.' } };
      expect(await request('')).toEqual(missing);
      expect(await request('?t=no-such-organization')).toEqual(missing);
      await sites.save(draft(), auth);
      expect(await request(`?t=${w.slug}`)).toEqual(missing);
    });

    it('answers with the published site of the organization in the address', async () => {
      await sites.save(draft(), auth);
      await sites.publish(auth);
      const { status, body } = await request(`?t=${w.slug}`);
      expect(status).toBe(200);
      expect(body).toMatchObject({ tenantSlug: w.slug, template: 'church', content: { name: 'Grace Chapel' } });
      // Nothing about who made it or when.
      expect(Object.keys(body).sort()).toEqual(
        [
          'accent',
          'canonicalUrl',
          'content',
          'donationSlug',
          'mainFormSlug',
          'orgName',
          'showEvents',
          'showShifts',
          'template',
          'tenantSlug',
          'updatesFormSlug',
        ].sort(),
      );
      expect((await request(`?t=${other.slug}`)).status).toBe(404);
    });
  });
});
