import {
  SITE_READY_FORM,
  SITE_READY_FORMS,
  SITE_TEMPLATE_INFO,
  SaveSiteObj,
  defaultSiteContent,
  type SiteDetail,
  type SiteFormChoice,
} from '@common';

import {
  DRAFT_ADDRESS,
  FACT_SLOTS,
  POINT_SLOTS,
  previewSite,
  templateForMode,
  toEditorInput,
  toEditorPayload,
  withTemplate,
} from './site-editor-model';

const FORM_ID = '11111111-1111-4111-8111-111111111111';
const GIVE_ID = '22222222-2222-4222-8222-222222222222';
const DRAFT_ID = '33333333-3333-4333-8333-333333333333';

const FORMS: SiteFormChoice[] = [
  { id: FORM_ID, name: 'Plan a visit', slug: 'visit', status: 'published', isDonation: false },
  { id: GIVE_ID, name: 'Building fund', slug: 'give', status: 'published', isDonation: true },
  { id: DRAFT_ID, name: 'Newsletter', slug: 'news', status: 'draft', isDonation: false },
];

function saved(over: Partial<SiteDetail> = {}): SiteDetail {
  return {
    template: 'church',
    accent: '#3B4F8C',
    status: 'draft',
    content: { ...defaultSiteContent('church'), headline: 'Welcome home' },
    main_form_id: FORM_ID,
    updates_form_id: null,
    donation_form_id: GIVE_ID,
    show_events: true,
    show_shifts: false,
    ...over,
  };
}

describe('the website editor’s form', () => {
  it.each([
    ['church', 'church'],
    ['nonprofit', 'community'],
    ['campaign', 'campaign'],
    ['office', 'office'],
  ] as const)('starts a %s workspace on the %s template', (mode, template) => {
    expect(templateForMode(mode)).toBe(template);
  });

  it('starts a new site with the template’s own text and colour, which the server accepts', () => {
    const payload = toEditorPayload(null, 'campaign');
    expect(payload.template).toBe('campaign');
    expect(payload.accent).toBe(SITE_TEMPLATE_INFO.campaign.accents[0]);
    expect(Object.keys(payload.facts)).toEqual([...FACT_SLOTS]);
    expect(Object.keys(payload.points)).toEqual([...POINT_SLOTS]);
    expect(SaveSiteObj.safeParse(toEditorInput(payload)).success).toBe(true);
  });

  it('sends a saved site back as it was saved', () => {
    const site = saved();
    const input = toEditorInput(toEditorPayload(site, 'office'));
    expect(input).toMatchObject({
      template: 'church',
      accent: '#3B4F8C',
      main_form_id: FORM_ID,
      updates_form_id: null,
      donation_form_id: GIVE_ID,
      show_events: true,
      show_shifts: false,
    });
    expect(input.content.headline).toBe('Welcome home');
    expect(input.content.points).toEqual(site.content.points);
  });

  it('leaves out a detail with no value and a point with neither title nor text', () => {
    const payload = toEditorPayload(null, 'church');
    payload.facts['0'] = { label: 'When', value: ' Sundays at 10 ' };
    payload.facts['1'] = { label: 'Where', value: '   ' };
    payload.points['0'] = { title: '', text: '' };
    payload.points['1'] = { title: ' Parking ', text: '' };
    const { content } = toEditorInput(payload);
    expect(content.facts).toEqual([{ label: 'When', value: 'Sundays at 10' }]);
    expect(content.points[0]).toEqual({ title: 'Parking', text: '' });
    expect(content.points.some(({ title, text }) => title === '' && text === '')).toBe(false);
  });

  it('starts a new site with the ready-made forms, and keeps them off a saved site without forms', () => {
    const fresh = toEditorPayload(null, 'church', FORMS);
    expect(fresh).toMatchObject({ main_form_id: SITE_READY_FORM, updates_form_id: SITE_READY_FORM });
    expect(SaveSiteObj.safeParse(toEditorInput(fresh)).success).toBe(true);

    const without = toEditorPayload(saved({ main_form_id: null }), 'church', FORMS);
    expect(toEditorInput(without)).toMatchObject({ main_form_id: null, updates_form_id: null });
  });

  it('uses a ready-made form the workspace already has', () => {
    const made: SiteFormChoice = {
      id: DRAFT_ID,
      name: SITE_READY_FORMS.main.name,
      slug: 'website-contact-form',
      status: 'published',
      isDonation: false,
    };
    expect(toEditorPayload(null, 'church', [made]).main_form_id).toBe(DRAFT_ID);
  });

  it('turns a form that is not chosen into no form', () => {
    const payload = { ...toEditorPayload(saved(), 'church'), main_form_id: '' };
    expect(toEditorInput(payload).main_form_id).toBeNull();
  });
});

describe('choosing another template', () => {
  it('replaces text that was never changed, keeps text that was written, and takes the new template’s colour', () => {
    const before = toEditorPayload(null, 'church');
    const edited = { ...before, headline: 'Our own headline', accent: '#7A3B2E' };
    const after = withTemplate(edited, 'office');

    expect(after.template).toBe('office');
    expect(after.headline).toBe('Our own headline');
    expect(after.intro).toBe(defaultSiteContent('office').intro);
    expect(toEditorInput(after).content.points).toEqual(defaultSiteContent('office').points);
    expect(after.accent).toBe(SITE_TEMPLATE_INFO.office.accents[0]);
    expect(SaveSiteObj.safeParse(toEditorInput(after)).success).toBe(true);
  });

  it('keeps points the organization wrote', () => {
    const before = toEditorPayload(null, 'campaign');
    before.points['0'] = { title: 'Fix the bridge', text: 'It has been closed for two years.' };
    const after = withTemplate(before, 'church');
    expect(after.points['0']).toEqual({ title: 'Fix the bridge', text: 'It has been closed for two years.' });
  });

  it('changes nothing when the template is the one already chosen', () => {
    const payload = toEditorPayload(saved(), 'church');
    expect(withTemplate(payload, 'church')).toBe(payload);
  });
});

describe('the preview', () => {
  it('shows a published form and donation page, as the real page does', () => {
    const site = previewSite(toEditorPayload(saved(), 'church'), FORMS, 'Riverside', 'riverside');
    expect(site).toMatchObject({
      orgName: 'Riverside',
      tenantSlug: 'riverside',
      mainFormSlug: 'visit',
      donationSlug: 'give',
      updatesFormSlug: null,
      showEvents: true,
      showShifts: false,
    });
  });

  it('marks the place of a draft form, and leaves out a form in the place of a donation page', () => {
    const payload = toEditorPayload(saved({ main_form_id: DRAFT_ID, donation_form_id: FORM_ID }), 'church');
    const site = previewSite(payload, FORMS, 'Riverside', 'riverside');
    expect(site.mainFormSlug).toBe(DRAFT_ADDRESS);
    expect(previewSite({ ...payload, main_form_id: '' }, FORMS, 'Riverside', 'riverside').mainFormSlug).toBeNull();
    expect(site.donationSlug).toBeNull();
  });
});
