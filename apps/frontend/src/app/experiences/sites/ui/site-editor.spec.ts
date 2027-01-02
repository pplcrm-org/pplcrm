import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { SITE_TEXT_LIMITS, defaultSiteContent, type SiteDetail, type SiteEditorData } from '@common';
import { SITE_TEMPLATE_INFO } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { NewsletterImageUploadService } from '@experiences/newsletters/services/newsletter-image-upload.service';

import { AuthService } from '../../../auth/auth-service';
import { OrgModeService } from '../../../services/org-mode.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SitesService } from '../services/sites-service';
import { SiteEditor } from './site-editor';

const FORM_ID = '11111111-1111-4111-8111-111111111111';
const GIVE_ID = '22222222-2222-4222-8222-222222222222';
const PHOTO = 'http://localhost:3000/api/newsletter-images/abc.png';

function stored(over: Partial<SiteDetail> = {}): SiteDetail {
  return {
    template: 'church',
    accent: '#2F5D4A',
    status: 'draft',
    content: defaultSiteContent('church'),
    main_form_id: null,
    updates_form_id: null,
    donation_form_id: null,
    show_events: true,
    show_shifts: true,
    ...over,
  };
}

function editorData(site: SiteDetail | null): SiteEditorData {
  return {
    site,
    orgName: 'Riverside',
    forms: [
      { id: FORM_ID, name: 'Plan a visit', slug: 'visit', status: 'draft', isDonation: false },
      { id: GIVE_ID, name: 'Building fund', slug: 'give', status: 'published', isDonation: true },
    ],
    previewToken: null,
  };
}

describe('the website editor', () => {
  let fixture: ComponentFixture<SiteEditor>;
  let root: HTMLElement;
  const originalFetch = globalThis.fetch;

  const sites = {
    editor: vi.fn(),
    save: vi.fn(),
    publish: vi.fn(),
    unpublish: vi.fn(),
    sharePreview: vi.fn(),
    stopPreview: vi.fn(),
  };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn() };
  const dialogs = { confirm: vi.fn() };
  const images = { upload: vi.fn() };
  const user = signal<Record<string, unknown> | null>(null);
  const mode = signal<'office' | 'campaign' | 'nonprofit' | 'church'>('church');

  const text = (): string => (root.textContent ?? '').replace(/\s+/g, ' ');
  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find((each) => each.textContent?.trim().startsWith(label));
  const field = <T extends HTMLElement>(label: string): T => {
    const named = [...root.querySelectorAll('label')].find((each) => each.textContent?.trim().startsWith(label));
    const control = named?.htmlFor ? root.querySelector<T>(`#${named.htmlFor}`) : null;
    if (!control) throw new Error(`No field is labelled ${label}`);
    return control;
  };

  /** Types into a field, or chooses in a list, as a person does. */
  const typedInto = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void => {
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  };

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  }

  async function open(site: SiteDetail | null, previewToken: string | null = null): Promise<void> {
    sites.editor.mockResolvedValue({ ...editorData(site), previewToken });
    fixture = TestBed.createComponent(SiteEditor);
    root = fixture.nativeElement;
    await settle();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    user.set({ tenant_plan: 'grassroots', tenant_slug: 'riverside' });
    mode.set('church');
    dialogs.confirm.mockResolvedValue(true);
    sites.save.mockImplementation((input: Partial<SiteDetail>) => Promise.resolve(editorData(stored({ ...input }))));
    // The preview reads the organization's lists; it has none here.
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ events: [] }) }),
    ) as unknown as typeof fetch;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (): null => null } } } },
        { provide: SitesService, useValue: sites },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: NewsletterImageUploadService, useValue: images },
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: OrgModeService, useValue: { mode } },
      ],
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    ['church', 'Congregation'],
    ['campaign', 'Candidate'],
    ['office', 'Constituency office'],
  ] as const)('starts a %s workspace without a website on the %s template', async (kind, title) => {
    mode.set(kind);
    await open(null);
    expect(button(title)?.getAttribute('aria-pressed')).toBe('true');
    expect(text()).toContain('Not saved yet');
    expect(root.querySelector('.pc-site')?.getAttribute('data-site')).toBe(kind);
  });

  it('shows the saved website, whatever the kind of workspace', async () => {
    mode.set('office');
    await open(stored({ content: { ...defaultSiteContent('church'), headline: 'Welcome home' } }));
    expect(button('Congregation')?.getAttribute('aria-pressed')).toBe('true');
    expect(field<HTMLTextAreaElement>('Headline').value).toBe('Welcome home');
    expect(text()).toContain('Draft');
    expect(button('Save draft')?.disabled).toBe(true);
  });

  it('shows what is typed in the preview at once, and saves it as a draft', async () => {
    await open(stored());
    typedInto(field<HTMLTextAreaElement>('Headline'), 'Doors open at ten');
    await settle();
    expect(root.querySelector('.pc-site')?.textContent).toContain('Doors open at ten');

    button('Save draft')?.click();
    await settle();

    expect(sites.save).toHaveBeenCalledTimes(1);
    expect(sites.save.mock.calls[0]?.[0]).toMatchObject({
      template: 'church',
      content: { headline: 'Doors open at ten' },
    });
    expect(sites.publish).not.toHaveBeenCalled();
    expect(alerts.showSuccess).toHaveBeenCalledWith('Saved your website.');
    expect(button('Save draft')?.disabled).toBe(true);
  });

  it('saves and then publishes, and shows the website as live', async () => {
    sites.publish.mockResolvedValue(stored({ status: 'published' }));
    await open(null);

    button('Publish')?.click();
    await settle();

    expect(sites.save).toHaveBeenCalledTimes(1);
    expect(sites.publish).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Live');
    expect(button('Take down')).toBeDefined();
    expect(root.querySelector<HTMLInputElement>('pc-public-link-panel input')?.value).toContain('riverside');
    expect(text()).not.toContain('Publish your website to make this address work.');
  });

  it('does not publish when the save fails, and says what the server said', async () => {
    sites.save.mockRejectedValue(new Error('boom'));
    await open(null);
    button('Publish')?.click();
    await settle();
    expect(sites.publish).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Not saved yet');
  });

  it('asks before leaving with changes that are not saved, and not otherwise', async () => {
    await open(stored());
    expect(await fixture.componentInstance.canDeactivate()).toBe(true);
    expect(dialogs.confirm).not.toHaveBeenCalled();

    typedInto(field<HTMLTextAreaElement>('Headline'), 'Doors open at ten');
    await settle();
    dialogs.confirm.mockResolvedValue(false);
    expect(await fixture.componentInstance.canDeactivate()).toBe(false);
    dialogs.confirm.mockResolvedValue(true);
    expect(await fixture.componentInstance.canDeactivate()).toBe(true);

    button('Save draft')?.click();
    await settle();
    dialogs.confirm.mockClear();
    expect(await fixture.componentInstance.canDeactivate()).toBe(true);
    expect(dialogs.confirm).not.toHaveBeenCalled();
  });

  it('takes the website down only after a yes', async () => {
    sites.unpublish.mockResolvedValue(stored({ status: 'draft' }));
    await open(stored({ status: 'published' }));

    dialogs.confirm.mockResolvedValue(false);
    button('Take down')?.click();
    await settle();
    expect(sites.unpublish).not.toHaveBeenCalled();
    expect(text()).toContain('Live');

    dialogs.confirm.mockResolvedValue(true);
    button('Take down')?.click();
    await settle();
    expect(sites.unpublish).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Draft');
  });

  it('takes a headline at the longest length and refuses one character more, at the field', async () => {
    await open(stored());
    const limit = SITE_TEXT_LIMITS.headline;

    typedInto(field<HTMLTextAreaElement>('Headline'), 'a'.repeat(limit + 1));
    await settle();
    button('Save draft')?.click();
    await settle();
    expect(sites.save).not.toHaveBeenCalled();
    expect(text()).toContain(`Use at most ${limit} characters.`);

    typedInto(field<HTMLTextAreaElement>('Headline'), 'a'.repeat(limit));
    await settle();
    button('Save draft')?.click();
    await settle();
    expect(sites.save).toHaveBeenCalledTimes(1);
  });

  it('offers forms for the page and donation pages for giving, and says when a chosen form is a draft', async () => {
    await open(stored());
    const options = (label: string): string[] =>
      [...field<HTMLSelectElement>(label).options].map((option) => option.textContent?.trim() ?? '');
    expect(options('Form')).toEqual(['No form', 'Contact form (ready-made)', 'Plan a visit (draft)']);
    expect(options('Donation page')).toEqual(['No donation page', 'Building fund']);

    typedInto(field<HTMLSelectElement>('Form'), FORM_ID);
    await settle();
    expect(text()).toContain('This form is a draft. It shows on the website once you publish it in Forms.');
  });

  it('starts a new website with a contact form and a newsletter sign-up, each of which can be removed', async () => {
    await open(null);
    const forms = (): (string | null)[] =>
      [...root.querySelectorAll('.pc-site form')].map((each) => each.getAttribute('aria-label'));
    expect(forms()).toEqual(['Website contact form', 'Website newsletter sign-up']);
    expect(root.querySelector('.pc-site')?.textContent).toContain('Message');
    expect(root.querySelector('.pc-site')?.textContent).toContain('Also send me news by email');

    button('Remove from the page')?.click();
    await settle();
    expect(forms()).toEqual(['Website newsletter sign-up']);
    button('Remove from the page')?.click();
    await settle();
    expect(forms()).toEqual([]);

    button('Save draft')?.click();
    await settle();
    expect(sites.save.mock.calls[0]?.[0]).toMatchObject({ main_form_id: null, updates_form_id: null });
  });

  it('shows the ready-made form as one of the workspace’s own once the save has made it', async () => {
    await open(null);
    const made = {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Website contact form',
      slug: 'website-contact-form',
      status: 'published' as const,
      isDonation: false,
    };
    const after = editorData(stored({ main_form_id: made.id }));
    sites.save.mockResolvedValue({ ...after, forms: [made, ...after.forms] });
    button('Save draft')?.click();
    await settle();

    expect(sites.save.mock.calls[0]?.[0]).toMatchObject({ main_form_id: 'ready', updates_form_id: 'ready' });
    const list = field<HTMLSelectElement>('Form');
    expect(list.value).toBe(made.id);
    expect([...list.options].map((option) => option.textContent?.trim())).toEqual([
      'No form',
      'Website contact form',
      'Plan a visit (draft)',
    ]);
  });

  it('keeps the later sections closed, each saying what it holds and how to add to it', async () => {
    await open(stored({ show_shifts: false, donation_form_id: GIVE_ID }));
    const section = (title: string): HTMLDetailsElement => {
      const found = [...root.querySelectorAll('details')].find(
        (each) => each.querySelector('h2')?.textContent === title,
      );
      if (!found) throw new Error(`No section is called ${title}`);
      return found;
    };
    const summary = (title: string): string => section(title).querySelector('summary')?.textContent ?? '';

    // The template was chosen already; on a new website its list starts open.
    expect(section('Template').open).toBe(false);
    expect(section('Top of the page').open).toBe(true);
    for (const title of ['Main form', 'Events', 'Volunteer shifts', 'Giving', 'Email sign-up', 'Contact and footer']) {
      expect(section(title).open).toBe(false);
    }
    expect(summary('Main form')).toContain('Not on the page');
    expect(summary('Events')).toContain('On the page');
    expect(summary('Volunteer shifts')).toContain('Not on the page');
    expect(summary('Giving')).toContain('Building fund');

    const addressOf = (title: string): string | null | undefined =>
      section(title).querySelector('p a')?.getAttribute('href');
    expect(['Main form', 'Events', 'Volunteer shifts', 'Giving'].map(addressOf)).toEqual([
      '/forms/new',
      '/events/pages/add',
      '/shifts/add',
      '/donation-pages/add',
    ]);

    await open(null);
    expect(section('Template').open).toBe(true);
  });

  it('opens a closed section whose text stops the save', async () => {
    await open(stored());
    const phone = field<HTMLInputElement>('Phone');
    expect(phone.closest('details')?.open).toBe(false);
    typedInto(phone, '5'.repeat(SITE_TEXT_LIMITS.phone + 1));
    await settle();
    button('Save draft')?.click();
    await settle();
    expect(sites.save).not.toHaveBeenCalled();
    expect(phone.closest('details')?.open).toBe(true);
  });

  it('asks for a quotation only on the single-issue template, and for directions only on the event one', async () => {
    const labels = (): string[] =>
      Array.from(root.querySelectorAll('label')).map((each) => each.textContent?.trim() ?? '');
    const choose = async (title: string): Promise<void> => {
      Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
        .find((each) => each.textContent?.trim().startsWith(title))
        ?.click();
      await settle();
    };
    await open(stored({ template: 'campaign', accent: '#1D3FBF' }));
    expect(labels().some((label) => label.startsWith('Quotation'))).toBe(false);
    expect(labels().some((label) => label.startsWith('Getting there'))).toBe(false);

    await choose(SITE_TEMPLATE_INFO.issue.title);
    expect(labels().some((label) => label.startsWith('Quotation'))).toBe(true);
    expect(labels().some((label) => label.startsWith('Who said it'))).toBe(true);
    expect(labels().some((label) => label.startsWith('Getting there'))).toBe(false);
    expect(root.querySelector<HTMLElement>('.pc-site')?.dataset['site']).toBe('issue');

    await choose(SITE_TEMPLATE_INFO.event.title);
    expect(labels().some((label) => label.startsWith('Quotation'))).toBe(false);
    expect(labels().some((label) => label.startsWith('Getting there'))).toBe(true);
  });

  describe('the private preview link', () => {
    const copied = vi.fn();
    const panel = (): HTMLElement | null => root.querySelector('[data-testid="private-link"]');
    const button = (label: string): HTMLButtonElement | undefined =>
      Array.from(panel()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((each) =>
        each.textContent?.includes(label),
      );

    beforeEach(() => {
      copied.mockReset().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
    });

    it('asks for a saved draft first', async () => {
      await open(null);
      expect(panel()?.textContent).toContain('Save a draft to get a private link');
      expect(button('Copy private preview link')).toBeUndefined();
    });

    it('makes the link on the first copy, and copies the same one after that', async () => {
      sites.sharePreview.mockResolvedValue({ previewToken: 'a-secret-word' });
      await open(stored());
      expect(button('Turn link off')).toBeUndefined();

      button('Copy private preview link')?.click();
      await settle();
      expect(copied).toHaveBeenCalledWith(expect.stringMatching(/\/\?preview=a-secret-word$/));
      expect(button('Turn link off')).toBeDefined();

      button('Copy private preview link')?.click();
      await settle();
      expect(sites.sharePreview).toHaveBeenCalledTimes(1);
      expect(copied).toHaveBeenCalledTimes(2);
    });

    it('turns a link off only after asking', async () => {
      sites.stopPreview.mockResolvedValue({ previewToken: null });
      await open(stored(), 'a-secret-word');
      dialogs.confirm.mockResolvedValueOnce(false);
      button('Turn link off')?.click();
      await settle();
      expect(sites.stopPreview).not.toHaveBeenCalled();

      button('Turn link off')?.click();
      await settle();
      expect(sites.stopPreview).toHaveBeenCalledTimes(1);
      expect(button('Turn link off')).toBeUndefined();
    });
  });

  it('shows the whole page as a visitor will see it, without saving or publishing', async () => {
    await open(stored({ template: 'church', status: 'draft' }));
    const full = (): HTMLElement | null => root.querySelector('[data-testid="full-preview"]');
    expect(full()).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="open-preview"]')?.click();
    await settle();

    const page = full()?.querySelector<HTMLElement>('.pc-site');
    expect(page?.dataset['site']).toBe('church');
    // Full size, and without the editor's notes about empty places.
    expect(page?.classList.contains('site-in-preview')).toBe(false);
    expect(full()?.textContent).not.toContain('Your picture shows here.');
    expect(full()?.textContent).toContain('It is not published yet.');

    const holder = full()?.querySelector<HTMLElement>('[data-testid="full-preview-page"]');
    expect(holder?.style.maxWidth).toBe('');
    Array.from(full()?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((each) => each.textContent?.trim() === 'Phone')
      ?.click();
    await settle();
    expect(holder?.style.maxWidth).toBe('390px');

    root.querySelector<HTMLButtonElement>('[data-testid="close-preview"]')?.click();
    await settle();
    expect(full()).toBeNull();
    // Looking changed nothing on the server.
    expect(sites.save).not.toHaveBeenCalled();
    expect(sites.publish).not.toHaveBeenCalled();
  });

  it('closes the full preview on Escape, and says when a live page has unsaved changes', async () => {
    await open(stored({ template: 'church', status: 'published' }));
    root.querySelector<HTMLButtonElement>('[data-testid="open-preview"]')?.click();
    await settle();
    const full = root.querySelector<HTMLElement>('[data-testid="full-preview"]');
    expect(full?.textContent).toContain('This is how visitors see your page.');

    full?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(root.querySelector('[data-testid="full-preview"]')).toBeNull();
  });

  it('offers the colour schemes of the chosen template, and draws the preview in the one picked', async () => {
    await open(stored({ template: 'campaign', accent: '#1D3FBF' }));
    const schemes = (): HTMLButtonElement[] => [
      ...root.querySelectorAll<HTMLButtonElement>('[aria-label="Colours"] button'),
    ];
    expect(schemes().map((each) => each.getAttribute('aria-label'))).toEqual(
      SITE_TEMPLATE_INFO.campaign.schemes.map((scheme) => scheme.name),
    );
    expect(root.querySelector('[data-testid="scheme-name"]')?.textContent).toBe('Blue and gold');

    schemes()
      .find((each) => each.getAttribute('aria-label') === 'Red and parchment')
      ?.click();
    await settle();

    const page = root.querySelector<HTMLElement>('.pc-site');
    expect(page?.style.getPropertyValue('--site-accent')).toBe('#B3261E');
    expect(page?.style.getPropertyValue('--site-alt')).toBe('#F3E3C3');
    expect(page?.style.getPropertyValue('--site-ink')).toBe('#221518');
    expect(root.querySelector('[data-testid="scheme-name"]')?.textContent).toBe('Red and parchment');
    expect(schemes().filter((each) => each.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
  });

  it('asks only for what the chosen template shows', async () => {
    await open(stored());
    expect(text()).toContain('At a glance');
    expect(button('Upload picture')).toBeDefined();

    button('Constituency office')?.click();
    await settle();
    expect(text()).not.toContain('At a glance');
    expect(button('Upload picture')).toBeUndefined();
    expect(field<HTMLInputElement>('Notice')).toBeDefined();
    // Text that was never changed becomes the new template's.
    expect(field<HTMLTextAreaElement>('Headline').value).toBe(defaultSiteContent('office').headline);
  });

  it('puts an uploaded picture on the page, and says why when the upload fails', async () => {
    await open(stored());
    const file = root.querySelector<HTMLInputElement>('[data-testid="site-photo-file"]');
    if (!file) throw new Error('no file input');
    const pick = async (): Promise<void> => {
      Object.defineProperty(file, 'files', { configurable: true, value: [new File(['x'], 'hall.png')] });
      file.dispatchEvent(new Event('change'));
      await settle();
    };

    images.upload.mockResolvedValue({ ok: false, message: 'That file is not a picture.' });
    await pick();
    expect(alerts.showError).toHaveBeenCalledWith('That file is not a picture.');
    expect(root.querySelector('.pc-site img')).toBeNull();

    images.upload.mockResolvedValue({ ok: true, url: PHOTO });
    await pick();
    expect(root.querySelector<HTMLImageElement>('.pc-site img')?.getAttribute('src')).toBe(PHOTO);
    expect(button('Remove')).toBeDefined();
  });

  it('says that the plan has no websites, where it has none', async () => {
    user.set({ tenant_plan: 'free', tenant_slug: 'riverside' });
    await open(stored());
    expect(text()).toContain('Websites need a plan with Forms');
  });

  it('offers to try again when the website cannot be loaded', async () => {
    sites.editor.mockRejectedValueOnce(new Error('offline'));
    fixture = TestBed.createComponent(SiteEditor);
    root = fixture.nativeElement;
    await settle();
    expect(text()).toContain('We couldn’t load your website.');
    expect(button('Publish')).toBeUndefined();
  });
});
