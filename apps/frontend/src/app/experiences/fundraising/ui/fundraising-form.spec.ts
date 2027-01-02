import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { MANY_LISTS, answerWithManyLists } from '@frontend/testing/many-lists';
import { FormsService } from '@experiences/forms/services/forms-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from '../../../auth/auth-service';
import { DonationsService } from '../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { TagPaletteService } from '@experiences/tags/ui/tag-palette.service';
import { FundraisingFormComponent } from './fundraising-form';

describe('FundraisingFormComponent', () => {
  let component: FundraisingFormComponent;
  let fixture: ComponentFixture<FundraisingFormComponent>;
  let mockFormsSvc: any;
  let mockListsSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockActivatedRoute: any;
  let mockConfirmDialogSvc: any;
  let mockSettingsSvc: any;

  beforeEach(async () => {
    mockFormsSvc = {
      getById: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
      // The page deletes through the draft-only guarded verb, which refuses a published or
      // already-answered page, not the generic CRUD delete.
      deleteDraft: vi.fn(),
      archive: vi.fn(),
      getSubmissionsCount: vi.fn().mockResolvedValue(0),
      triggerRefresh: vi.fn(),
    };

    mockListsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [{ id: 'l1', name: 'Newsletter' }], count: 1 }),
    };

    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockRouter = { navigate: vi.fn().mockResolvedValue(true) };

    mockActivatedRoute = {
      snapshot: {
        paramMap: { get: vi.fn().mockReturnValue('add') },
      },
    };

    mockConfirmDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    // `snapshotSignal` is what WorkspaceCurrencyService reads to resolve the workspace currency;
    // the component names that currency on the amount fields. Left empty here, so the currency
    // falls back to the project default (CAD).
    mockSettingsSvc = {
      getValue: vi.fn().mockReturnValue(''),
      load: vi.fn().mockResolvedValue({}),
      snapshotSignal: signal<Record<string, unknown>>({}),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function createComponent() {
    await TestBed.configureTestingModule({
      imports: [FundraisingFormComponent],
      providers: [
        { provide: FormsService, useValue: mockFormsSvc },
        { provide: ListsService, useValue: mockListsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        // A real request fails here and reports a late error of its own, so nothing on the page may make one.
        {
          provide: DonationsService,
          useValue: { getResidencyContext: vi.fn().mockRejectedValue(new Error('offline')) },
        },
        { provide: TagOptionsService, useValue: { getTagNames: () => Promise.resolve([]) } },
        { provide: TagPaletteService, useValue: { palette: signal({}), colorFor: () => null } },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: ConfirmDialogService, useValue: mockConfirmDialogSvc },
        { provide: SettingsService, useValue: mockSettingsSvc },
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ tenant_slug: 'testorg' }) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FundraisingFormComponent);
    component = fixture.componentInstance;
  }

  /**
   * `ngOnInit` kicks off two independently-awaited chains (`loadLists` -> `loadPageDetails`
   * and `loadResidencyContext`). A single `whenStable()` only drains the first microtask hop;
   * give the nested awaits an extra tick to fully settle.
   */
  async function flush() {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  it('should initialize as a new donation page with default values', async () => {
    await createComponent();
    fixture.detectChanges();
    await flush();

    expect(component['isNew']()).toBe(true);
    expect(mockFormsSvc.getById).not.toHaveBeenCalled();
    expect(component['payload']()).toEqual({
      name: '',
      description: '',
      redirect_url: '',
      status: 'active',
      send_confirmation: true,
      send_alert: true,
      form_type: 'donation',
    });
  });

  // The server gives a donor the chosen tags and the tag with the page name. "Donor" is not a tag.
  it('names only the tag that is really added by itself', async () => {
    await createComponent();
    fixture.detectChanges();
    await flush();
    const page = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(page).toContain('Source: [Page Name]');
    expect(page).not.toContain('Donor will also be');
  });

  it('should load an existing donation page in edit mode', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({
      id: 'page-123',
      name: 'Annual Gala',
      description: 'Yearly fundraiser',
      redirect_url: 'https://example.com/thanks',
      status: 'published',
      send_confirmation: true,
      send_alert: false,
      form_type: 'recurring_donation',
      target_tags: ['donor'],
      target_lists: ['l1'],
      fields: ['first_name', 'last_name', 'email'],
    });

    await createComponent();
    fixture.detectChanges();
    await flush();

    expect(component['isNew']()).toBe(false);
    expect(mockFormsSvc.getById).toHaveBeenCalledWith('page-123', { skipErrorHandler: true });
    expect(component['payload']()).toEqual({
      name: 'Annual Gala',
      description: 'Yearly fundraiser',
      redirect_url: 'https://example.com/thanks',
      status: 'active',
      send_confirmation: true,
      send_alert: false,
      form_type: 'recurring_donation',
    });
    expect(component['selectedTags']()).toEqual(['donor']);
    expect(component['selectedLists']()).toEqual(['l1']);
    expect(component['isRecurring']()).toBe(true);
  });

  // money2-9: the database stores 'published', which is not one of the choices.
  it.each([
    ['published', 'active', 'Published'],
    ['active', 'active', 'Published'],
    ['archived', 'archived', 'Archived'],
    ['draft', 'draft', 'Draft'],
  ])('shows the status of a %s page, and nothing as changed', async (stored, value, label) => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Annual Gala', status: stored });
    await createComponent();
    fixture.detectChanges();
    await flush();

    const select = Array.from<HTMLSelectElement>(fixture.nativeElement.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((option) => option.value === 'archived'),
    );
    expect(select?.value).toBe(value);
    expect(select?.selectedOptions[0]?.textContent?.trim()).toBe(label);
    // A page that was published is not turned back into a draft here.
    expect(Array.from(select?.options ?? []).some((option) => option.value === 'draft')).toBe(stored === 'draft');
    expect(component['form']().dirty()).toBe(false);
    expect(await component.canDeactivate()).toBe(true);
    expect(mockConfirmDialogSvc.confirm).not.toHaveBeenCalled();
  });

  it('should reject saving when the name field is blank', async () => {
    await createComponent();
    fixture.detectChanges();
    await flush();

    expect(component['form']().invalid()).toBe(true);

    await component['save']();

    expect(mockFormsSvc.add).not.toHaveBeenCalled();
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Check the highlighted fields before saving.');
  });

  it('should create a new donation page and navigate to it on success', async () => {
    mockFormsSvc.add.mockResolvedValue({ id: 'new-page-id' });

    await createComponent();
    fixture.detectChanges();
    await flush();

    component['payload'].set({
      name: 'Spring Fundraiser',
      description: '',
      redirect_url: '',
      status: 'active',
      send_confirmation: true,
      send_alert: true,
      form_type: 'donation',
    });

    expect(component['form']().invalid()).toBe(false);

    await component['save']();

    expect(mockFormsSvc.add).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Spring Fundraiser', form_type: 'donation' }),
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Donation page created');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/donation-pages', 'new-page-id']);
  });

  it('creates a page for monthly gifts when that is chosen, and keeps the choice when it is refused', async () => {
    mockFormsSvc.add.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ id: 'new-page-id' });
    await createComponent();
    fixture.detectChanges();
    await flush();
    const page = fixture.nativeElement as HTMLElement;
    const kind = Array.from(page.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('every month until they cancel'),
    );
    kind?.querySelector('input')?.click();
    component['payload'].update((p) => ({ ...p, name: 'Friends' }));
    await flush();

    for (const tries of [1, 2]) {
      page.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      expect(mockFormsSvc.add).toHaveBeenCalledTimes(tries);
      expect(mockFormsSvc.add).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'Friends', form_type: 'recurring_donation' }),
      );
    }
    expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
  });

  it('should update an existing donation page and show a success alert', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({
      id: 'page-123',
      name: 'Annual Gala',
      form_type: 'donation',
    });
    mockFormsSvc.update.mockResolvedValue({ id: 'page-123' });

    await createComponent();
    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, name: 'Annual Gala Updated' }));

    await component['save']();

    expect(mockFormsSvc.update).toHaveBeenCalledWith(
      'page-123',
      expect.objectContaining({ name: 'Annual Gala Updated' }),
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Donation page saved');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/donation-pages', 'page-123']);
  });

  it('should surface a save error and keep saving state consistent', async () => {
    mockFormsSvc.add.mockRejectedValue(new Error('Stripe key missing'));

    await createComponent();
    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, name: 'Broken Page' }));
    await component['save']();

    expect(component['error']()).toBe('Stripe key missing');
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Stripe key missing');
    expect(component['saving']()).toBe(false);
  });

  it('should confirm, delete, and navigate back on deleteForm', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Annual Gala', form_type: 'donation' });
    mockFormsSvc.deleteDraft.mockResolvedValue(true);

    await createComponent();
    fixture.detectChanges();
    await flush();

    await component['deleteForm']();

    expect(mockConfirmDialogSvc.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger' }));
    expect(mockFormsSvc.deleteDraft).toHaveBeenCalledWith('page-123');
    expect(mockFormsSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Donation page deleted');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/donations', 'pages']);
  });

  it('should not delete when the confirmation dialog is rejected', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Annual Gala', form_type: 'donation' });
    mockConfirmDialogSvc.confirm.mockResolvedValue(false);

    await createComponent();
    fixture.detectChanges();
    await flush();

    await component['deleteForm']();

    expect(mockFormsSvc.deleteDraft).not.toHaveBeenCalled();
  });

  it('should generate a recurring-donation embed snippet with a monthly pledge field once an id is known', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({
      id: 'page-123',
      name: 'Monthly Giving',
      slug: 'monthly-giving',
      form_type: 'recurring_donation',
    });

    await createComponent();
    fixture.detectChanges();
    await flush();

    const snippet = component['embedSnippet']();
    // The amount label names the workspace currency, so a donor is never asked for an amount
    // under one currency and then charged in another.
    expect(snippet).toContain('Monthly amount (CAD)');
    expect(snippet).toContain('Give monthly');
    expect(snippet).toContain('name="monthly_amount" min="5" max="10000" step="0.01"');
    expect(snippet).toContain(`/api/forms/submit/monthly-giving?t=testorg`);
  });

  it('should generate a one-time donation embed snippet by default', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({
      id: 'page-123',
      name: 'One Time',
      slug: 'one-time',
      form_type: 'donation',
    });

    await createComponent();
    fixture.detectChanges();
    await flush();

    const snippet = component['embedSnippet']();
    expect(snippet).toContain('Donation amount (CAD)');
    expect(snippet).toContain('>Donate</button>');
    expect(snippet).toContain('name="amount" min="5" max="10000" step="0.01"');
    expect(fixture.nativeElement.textContent).toContain('Give between $5.00 and $10,000.00 CAD.');
  });

  it('should add and remove target lists', async () => {
    await createComponent();
    fixture.detectChanges();
    await flush();

    const select = { value: 'l1' } as unknown as HTMLSelectElement;
    component['handleListSelect']({ target: select } as unknown as Event);
    expect(component['selectedLists']()).toEqual(['l1']);

    component['removeList']('l1');
    expect(component['selectedLists']()).toEqual([]);
  });

  it('offers only the lists that form responses can be added to', async () => {
    mockListsSvc.getAll.mockResolvedValue({
      rows: [
        { id: 'l1', name: 'Newsletter', object: 'people', is_dynamic: false },
        { id: 'l2', name: 'Recent donors', object: 'people', is_dynamic: true },
        { id: 'l3', name: 'Lawn sign homes', object: 'households', is_dynamic: false },
      ],
      count: 3,
    });
    await createComponent();
    fixture.detectChanges();
    await flush();
    // A list saved on the page earlier keeps its name, so that it can be recognised and removed.
    component['selectedLists'].set(['l2']);
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const options = [...root.querySelectorAll('option')].map((option) => option.textContent?.trim());
    expect(options).toContain('Newsletter');
    expect(options).not.toContain('Recent donors');
    expect(options).not.toContain('Lawn sign homes');
    expect(root.querySelector('pc-tagitem')?.textContent).toContain('Recent donors');
  });

  it('lets a donor from every country the workspace can accept name it in the pasted HTML', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Gala', slug: 'gala', form_type: 'donation' });
    await createComponent();
    fixture.detectChanges();
    await flush();
    const snippet = component['embedSnippet']();
    expect(snippet).toContain('<option value="CA">Canada</option>');
    expect(snippet).toContain('<option value="IE">Ireland</option>');
    expect(snippet).toContain('<option value="IN">India</option>');
  });

  describe('the private preview link of a draft', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const row = () => (fixture.nativeElement as HTMLElement).querySelector('[data-testid="private-link"]');

    async function open(record: object): Promise<void> {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, writable: true });
      writeText.mockClear();
      mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
      mockFormsSvc.getById.mockResolvedValue({
        id: 'page-123',
        name: 'Gala',
        slug: 'gala',
        form_type: 'donation',
        ...record,
      });
      await createComponent();
      fixture.detectChanges();
      await flush();
    }

    it('is not offered for a published page', async () => {
      await open({ status: 'published' });
      expect(row()).toBeNull();
    });

    it('makes the link, copies it with its word, and offers to turn it off', async () => {
      mockFormsSvc.sharePreview = vi.fn().mockResolvedValue({ preview_token: 'a secret/word' });
      await open({ status: 'draft', preview_token: null });
      expect(row()?.textContent).not.toContain('Turn link off');

      await component['copyPreviewLink']();
      fixture.detectChanges();

      expect(mockFormsSvc.sharePreview).toHaveBeenCalledWith('page-123');
      expect(writeText.mock.calls[0]?.[0]).toMatch(/gala(\?t=testorg&|\?)preview=a%20secret%2Fword$/);
      expect(row()?.textContent).toContain('Turn link off');
    });

    it('turns the link off only after a yes', async () => {
      mockFormsSvc.stopPreview = vi.fn().mockResolvedValue({ preview_token: null });
      await open({ status: 'draft', preview_token: 'kept' });

      mockConfirmDialogSvc.confirm.mockResolvedValueOnce(false);
      await component['stopPreviewLink']();
      expect(mockFormsSvc.stopPreview).not.toHaveBeenCalled();

      await component['stopPreviewLink']();
      fixture.detectChanges();
      expect(mockFormsSvc.stopPreview).toHaveBeenCalledWith('page-123');
      expect(row()?.textContent).not.toContain('Turn link off');
    });
  });

  it('copies the code for another website', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Gala', slug: 'gala', form_type: 'donation' });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, writable: true });

    await createComponent();
    fixture.detectChanges();
    await flush();

    fixture.detectChanges();
    const press = (name: string): void => {
      const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
      buttons.find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)?.click();
      fixture.detectChanges();
    };
    press('Put it on your website');
    press('Copy code');
    await flush();

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/api/forms/submit/gala'));
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Code copied');
  });

  // P1:FE-4. The pickers asked for the first 100 or 200 lists, and the others could not be chosen.
  it('offers every list of the workspace', async () => {
    mockListsSvc.getAll.mockImplementation(answerWithManyLists);
    await createComponent();
    await component['loadLists']();
    expect(component['availableLists']()).toHaveLength(MANY_LISTS);
  });

  // A04-2: an Admin can open a page of a campaign that is not the selected one.
  it('offers the lists of the campaign that a stored page belongs to', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
    mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Annual Gala', status: 'draft', campaign_id: '7' });
    await createComponent();
    fixture.detectChanges();
    await flush();
    expect(mockListsSvc.getAll.mock.calls.map(([options]: [{ campaignId?: string }]) => options.campaignId)).toEqual([
      '7',
    ]);
  });

  describe('an existing page', () => {
    const STORED = {
      id: 'page-1',
      name: 'Annual Gala',
      description: 'Yearly fundraiser',
      redirect_url: 'https://example.com/thanks',
      status: 'archived',
      send_confirmation: true,
      send_alert: false,
      form_type: 'donation',
      target_tags: ['donor'],
      target_lists: ['l1'],
      fields: ['first_name', 'last_name', 'email'],
    };
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const nameBox = (): HTMLInputElement | null =>
      page().querySelector<HTMLInputElement>('input[placeholder="Spring fundraiser"]');

    function button(label: string): HTMLButtonElement {
      const found = Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.includes(label));
      if (!found) throw new Error(`No button "${label}".`);
      return found;
    }

    function typeName(value: string): void {
      const box = nameBox();
      if (!box) throw new Error('No name field.');
      box.value = value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    }

    async function open(): Promise<void> {
      mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-1');
      await createComponent();
      fixture.detectChanges();
      await flush();
      await flush();
    }

    beforeEach(() => {
      mockFormsSvc.getById.mockResolvedValue(STORED);
      mockFormsSvc.update.mockResolvedValue({});
      mockConfirmDialogSvc.choose = vi.fn().mockResolvedValue('discard');
    });

    // F2:OPS-1
    it.each([
      ['the request failed', () => mockFormsSvc.getById.mockRejectedValue(new Error('offline'))],
      ['nothing came back', () => mockFormsSvc.getById.mockResolvedValue(undefined)],
      ['its fields cannot be read', () => mockFormsSvc.getById.mockResolvedValue({ ...STORED, fields: '{' })],
    ])('cannot be overwritten with defaults when %s, and can be read again', async (_reason, fail) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      fail();
      await open();
      expect(nameBox()).toBeNull();
      expect(page().textContent).not.toContain('Save donation page');
      component['payload'].update((p) => ({ ...p, name: 'Annual Gala' }));
      expect(await component['save']()).toBe(false);
      expect(mockFormsSvc.update).not.toHaveBeenCalled();

      mockFormsSvc.getById.mockResolvedValue(STORED);
      button('Try again').click();
      await flush();
      await flush();
      expect(nameBox()?.value).toBe('Annual Gala');
      typeName('Annual Gala 2027');
      expect(button('Save donation page').disabled).toBe(false);
    });

    // F2:OPS-1
    it('keeps its lists and its other values when the lists of the workspace cannot be read', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockListsSvc.getAll.mockRejectedValue(new Error('offline'));
      await open();
      expect(page().textContent).not.toContain('No lists created yet');
      expect(page().textContent).toContain('We couldn’t load your lists');
      typeName('Annual Gala 2027');
      expect(await component['save']()).toBe(true);
      expect(mockFormsSvc.update).toHaveBeenCalledExactlyOnceWith('page-1', { name: 'Annual Gala 2027' });

      // Saving again sends what changed since then: the lists that were removed, and the name put back.
      component['selectedLists'].set([]);
      typeName('Annual Gala');
      expect(await component['save']()).toBe(true);
      expect(mockFormsSvc.update).toHaveBeenLastCalledWith('page-1', { name: 'Annual Gala', target_lists: null });
    });

    // F2:OPS-1: a slow list request does not hold the page back.
    it('is shown before the lists of the workspace have arrived', async () => {
      mockListsSvc.getAll.mockReturnValue(new Promise(() => undefined));
      await open();
      expect(nameBox()?.value).toBe('Annual Gala');
      expect(page().textContent).not.toContain('No lists created yet');
    });

    // F2:OPS-4
    it.each([
      ['lists', () => component['removeList']('l1')],
      ['tags', () => component['handleTagsChange'](['donor', 'gala'])],
      ['form fields', () => component['selectedFields'].set(['email'])],
    ])('can be saved when only its %s changed', async (what, change) => {
      await open();
      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
      change();
      fixture.detectChanges();

      await component.canDeactivate();
      expect(mockConfirmDialogSvc.choose).toHaveBeenCalledWith(
        expect.objectContaining({ message: `Your changes to Annual Gala (${what}) are not saved yet.` }),
      );
      expect(await component['save']()).toBe(true);
      expect(mockFormsSvc.update).toHaveBeenCalledOnce();
      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
    });
  });

  describe('taking a page away', () => {
    const items = (): string[] =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('pc-detail-header li button')).map(
        (b) => b.textContent?.trim() ?? '',
      );

    async function open(status: string, responses: number | Error): Promise<void> {
      mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('page-123');
      mockFormsSvc.getById.mockResolvedValue({ id: 'page-123', name: 'Annual Gala', form_type: 'donation', status });
      if (responses instanceof Error) mockFormsSvc.getSubmissionsCount.mockRejectedValue(responses);
      else mockFormsSvc.getSubmissionsCount.mockResolvedValue(responses);
      await createComponent();
      fixture.detectChanges();
      await flush();
      await vi.waitFor(() => expect(component['pageState']()).toBe('loaded'));
      fixture.detectChanges();
    }

    it.each([
      ['draft', 0, ['Delete donation page']],
      ['draft', 2, ['Archive donation page']],
      ['draft', new Error('not read'), ['Archive donation page']],
      ['published', 0, ['Archive donation page']],
      ['archived', 3, []],
    ])('offers for a %s page with %s gifts: %j', async (status, responses, expected) => {
      await open(status, responses);
      expect(items()).toEqual(expected);
    });

    it('archives the page and goes to it', async () => {
      await open('published', 4);
      mockFormsSvc.archive.mockResolvedValue({ id: 'page-123', name: 'Annual Gala' });
      await component['archivePage']();
      expect(mockFormsSvc.archive).toHaveBeenCalledWith('page-123');
      expect(mockFormsSvc.deleteDraft).not.toHaveBeenCalled();
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/donation-pages', 'page-123']);
    });
  });
});
