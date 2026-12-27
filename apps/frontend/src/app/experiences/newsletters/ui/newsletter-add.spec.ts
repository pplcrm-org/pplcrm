import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { TRPCClientError } from '@trpc/client';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { NewsletterAddComponent } from './newsletter-add';
import { peopleLabel } from './newsletter-add.helpers';
import { NewsletterAddAudienceStepComponent } from './parts/newsletter-add-audience-step';
import { NewsletterAddContentStepComponent } from './parts/newsletter-add-content-step';
import { NewsletterAddSaveTemplateDialogComponent } from './parts/newsletter-add-save-template-dialog';
import { NewsletterAddTemplateStepComponent } from './parts/newsletter-add-template-step';
import { NewsletterImageUploadService } from '../services/newsletter-image-upload.service';
import { NewslettersService } from '../services/newsletters-service';
import { VisualNewsletterEditorComponent } from './visual-newsletter-editor';

describe('NewsletterAddComponent', () => {
  let component: NewsletterAddComponent;
  let fixture: ComponentFixture<NewsletterAddComponent>;
  let mockAlertSvc: {
    showSuccess: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    showInfo: ReturnType<typeof vi.fn>;
    showWarn: ReturnType<typeof vi.fn>;
  };
  let mockListsSvc: { getAll: ReturnType<typeof vi.fn> };
  let mockTagsSvc: { getAll: ReturnType<typeof vi.fn> };
  let mockNewslettersSvc: {
    add: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    getById: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
    sendTest: ReturnType<typeof vi.fn>;
    getTemplates: ReturnType<typeof vi.fn>;
    saveTemplate: ReturnType<typeof vi.fn>;
    deleteTemplate: ReturnType<typeof vi.fn>;
    deleteDraft: ReturnType<typeof vi.fn>;
  };
  let mockRouter: { navigate: ReturnType<typeof vi.fn>; navigateByUrl: ReturnType<typeof vi.fn> };
  let mockActivatedRoute: {
    snapshot: { paramMap: { get: () => string | null }; queryParamMap: { get: (key: string) => string | null } };
  };
  let mockAuthSvc: { getUser: ReturnType<typeof vi.fn>; getUserSignal: () => () => unknown };
  let mockConfirmDlg: { confirm: ReturnType<typeof vi.fn>; choose: ReturnType<typeof vi.fn> };
  let mockSettingsSvc: {
    load: ReturnType<typeof vi.fn>;
    getValue: ReturnType<typeof vi.fn>;
    snapshotSignal: () => Record<string, unknown>;
  };

  // Finished content: the default empty-canvas heading ("Newsletter title") is an unreplaced
  // placeholder, which the send check blocks.
  const validDetails = {
    subject: 'Big News',
    fromName: 'Jane',
    fromAddress: 'jane@example.com',
    htmlContent: '<h1>Spring canvass</h1><p>We start knocking on doors this Saturday at 10.</p>',
    plainTextContent: 'Spring canvass. We start knocking on doors this Saturday at 10.',
  };

  const savedTemplate = {
    id: 'tpl-1',
    name: 'Monthly update',
    html_content: '<!DOCTYPE html><html><body>Saved body<!-- PPLCRM_VISUAL_BLOCKS_DATA: x --></body></html>',
    plain_text_content: 'Saved body',
    updated_at: new Date('2026-07-01T00:00:00Z'),
  };

  /** Patches the signal-form payload the way a user filling the fields would. */
  function patchPayload(
    patch: Partial<{
      subject: string;
      fromName: string;
      fromAddress: string;
      htmlContent: string;
      plainTextContent: string;
      timingMode: 'now' | 'schedule';
      scheduledDate: string;
      scheduledTime: string;
    }>,
  ): void {
    component['regularPayload'].update((p) => ({ ...p, ...patch }));
  }

  /** The template step's own component. It is on screen from the start (the wizard opens on step 1). */
  function templateStep(): NewsletterAddTemplateStepComponent {
    return fixture.debugElement.query(By.directive(NewsletterAddTemplateStepComponent)).componentInstance;
  }

  /** The content step's own component. It exists only while the wizard shows that step, so this goes there. */
  function contentStep(): NewsletterAddContentStepComponent {
    component['currentStep'].set(2);
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(NewsletterAddContentStepComponent)).componentInstance;
  }

  /** The audience step's own component. It exists only while the wizard shows that step, so this goes there. */
  function audienceStep(): NewsletterAddAudienceStepComponent {
    component['currentStep'].set(3);
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(NewsletterAddAudienceStepComponent)).componentInstance;
  }

  /** The save-as-template dialog's own component. It is always rendered, closed until opened. */
  function saveTemplateDialog(): NewsletterAddSaveTemplateDialogComponent {
    return fixture.debugElement.query(By.directive(NewsletterAddSaveTemplateDialogComponent)).componentInstance;
  }

  beforeEach(async () => {
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() };
    mockListsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [{ id: 'l1', name: 'VIP Donors', list_size: 50 }], count: 1 }),
    };
    mockTagsSvc = {
      getAll: vi.fn().mockResolvedValue({
        rows: [{ id: 't1', name: 'volunteer', use_count_people: 10, use_count_households: 5 }],
        count: 1,
      }),
    };
    mockNewslettersSvc = {
      add: vi.fn().mockResolvedValue({ id: 'nl-1' }),
      update: vi.fn().mockResolvedValue({ id: 'nl-1' }),
      getById: vi.fn().mockResolvedValue(null),
      send: vi.fn().mockResolvedValue({ success: true }),
      sendTest: vi.fn().mockResolvedValue({ to: 'me@example.com', delivered: 1 }),
      getTemplates: vi.fn().mockResolvedValue([savedTemplate]),
      saveTemplate: vi.fn().mockResolvedValue({ ...savedTemplate, id: 'tpl-2', name: 'My design' }),
      deleteTemplate: vi.fn().mockResolvedValue(true),
      deleteDraft: vi.fn().mockResolvedValue(undefined),
    };
    mockRouter = { navigate: vi.fn(), navigateByUrl: vi.fn() };
    mockActivatedRoute = { snapshot: { paramMap: { get: () => null }, queryParamMap: { get: () => null } } };
    mockAuthSvc = {
      getUser: vi.fn().mockReturnValue({ email: 'me@example.com' }),
      getUserSignal: () => () => ({ email: 'me@example.com', tenant_demo_mode_at: null }),
    };
    mockConfirmDlg = { confirm: vi.fn().mockResolvedValue(true), choose: vi.fn().mockResolvedValue(null) };
    mockSettingsSvc = {
      load: vi.fn().mockResolvedValue({}),
      getValue: vi.fn((_key: string, fallback: unknown) => fallback),
      // Read by the visual editor, which the content step renders.
      snapshotSignal: () => ({}),
    };

    await TestBed.configureTestingModule({
      imports: [NewsletterAddComponent],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ListsService, useValue: mockListsSvc },
        { provide: TagsService, useValue: mockTagsSvc },
        { provide: NewslettersService, useValue: mockNewslettersSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: ConfirmDialogService, useValue: mockConfirmDlg },
        { provide: SettingsService, useValue: mockSettingsSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(NewsletterAddComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  describe('started from a list ("Send newsletter")', () => {
    async function openFrom(list: string): Promise<void> {
      mockActivatedRoute.snapshot.queryParamMap.get = (key) => (key === 'list' ? list : null);
      fixture = TestBed.createComponent(NewsletterAddComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      // The lists arrive a moment after the page is ready.
      await Promise.resolve();
      fixture.detectChanges();
    }

    it('includes that list, says so, and does not ask to save an untouched draft', async () => {
      await openFrom('l1');

      expect(component['includeListIds']()).toEqual(['l1']);
      expect(fixture.nativeElement.textContent).toContain('VIP Donors');
      expect(component['dirty']()).toBe(false);
    });

    it('stops saying so once the user removes the list', async () => {
      await openFrom('l1');

      component['regularPayload'].update((p) => ({ ...p, includeLists: [] }));
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).not.toContain('Goes to the list');
    });

    it('tells the user when the list is not on offer, such as one of another campaign', async () => {
      await openFrom('99');

      expect(component['includeListIds']()).toEqual([]);
      expect(mockAlertSvc.showInfo).toHaveBeenCalledWith(expect.stringContaining('not in this campaign'));
    });
  });

  it('loads available lists and tags on init', () => {
    // The pickers show every option at once, so they request 1,000 — at 100 a workspace with more
    // lists or tags than that could not target the rest, and was never told.
    expect(mockListsSvc.getAll).toHaveBeenCalledWith({ limit: 1000, startRow: 0 }, { skipErrorHandler: true });
    expect(mockTagsSvc.getAll).toHaveBeenCalledWith({ limit: 1000, startRow: 0 }, { skipErrorHandler: true });
    expect(component['compose'].availableLists()).toEqual([{ id: 'l1', name: 'VIP Donors', size: 50 }]);
    // A tag's usage counts its people only (10), not its households (5) — a newsletter reaches people.
    expect(component['compose'].availableTags()).toEqual([{ id: 't1', name: 'volunteer', usage: 10 }]);
  });

  // C4:MAIL-2: the server reads lists of people only, so excluding one of households excluded nobody.
  it('does not offer lists of households, but still names one that was chosen earlier', async () => {
    mockListsSvc.getAll.mockResolvedValue({
      rows: [
        { id: 'l1', name: 'VIP Donors', object: 'people', list_size: 50 },
        { id: 'l2', name: 'Elm Street', object: 'households', list_size: 9 },
      ],
      count: 2,
    });

    await component['compose'].loadLists();

    expect(component['compose'].availableLists().map((list) => list.name)).toEqual(['VIP Donors']);
    expect(component['compose'].listName('l2')).toBe('Elm Street');
  });

  // C4:MAIL-4: a newsletter stores names without a type, and an included name means the tag.
  it('offers a name once when a tag and an issue share it, with the people of the tag', async () => {
    mockTagsSvc.getAll.mockResolvedValue({
      rows: [
        { id: 't1', name: 'housing', type: 'issue', use_count_people: 40 },
        { id: 't2', name: 'housing', type: 'tag', use_count_people: 10 },
        { id: 't3', name: 'transit', type: 'issue', use_count_people: 5 },
      ],
      count: 3,
    });

    await component['compose'].loadTags();

    expect(component['compose'].availableTags()).toEqual([
      { id: 't2', name: 'housing', usage: 10 },
      { id: 't3', name: 'transit', usage: 5 },
    ]);
  });

  it('lands on the template step with the empty canvas preselected', () => {
    expect(component['currentStep']()).toBe(1);
    expect(component['currentStepId']()).toBe('template');
    expect(component['compose'].selectedTemplate()).toEqual({ kind: 'preset', id: 'empty' });
    // The auto-applied default is not a user edit, so the leave guard stays quiet.
    expect(component['dirty']()).toBe(false);
  });

  it('populates the html/plain text content when a template is selected', async () => {
    await templateStep()['selectTemplate']('event');

    expect(component['compose'].selectedTemplate()).toEqual({ kind: 'preset', id: 'event' });
    expect(component['regularPayload']().htmlContent).toContain('You’re invited');
    expect(component['regularPayload']().plainTextContent).toContain('You’re invited');
  });

  it('exposes sentence-case template names for the review step', async () => {
    await templateStep()['selectTemplate']('welcome');
    expect(component['compose'].selectedTemplateName()).toBe('Welcome email');
  });

  // G8-5: a stored draft does not say which template it was made from.
  it('names no template for a draft that was opened again, until one is chosen', async () => {
    const shown = () => {
      component['goToStep'](4);
      fixture.detectChanges();
      return [...(fixture.nativeElement as HTMLElement).querySelectorAll('dl > div')].map((row) =>
        (row.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
    };
    mockNewslettersSvc.getById.mockResolvedValueOnce({
      id: 'nl-1',
      name: 'Digest',
      status: 'draft',
      subject: 'Digest',
      html_content: '',
    });
    await component['loadDraft']('nl-1');
    expect(shown()).toContain('SubjectDigest');
    expect(shown().filter((row) => row.startsWith('Template'))).toEqual([]);

    component['goToStep'](1);
    fixture.detectChanges();
    expect(templateStep()['isPresetSelected']('empty')).toBe(false);
    await templateStep()['selectTemplate']('welcome');
    expect(shown()).toContain('TemplateWelcome email');
  });

  it('loads saved templates on init', () => {
    expect(mockNewslettersSvc.getTemplates).toHaveBeenCalled();
    expect(component['compose'].savedTemplates()).toEqual([savedTemplate]);
  });

  it('applies a saved template verbatim and shows its name on the review step', async () => {
    await templateStep()['selectSavedTemplate'](savedTemplate);

    expect(component['compose'].selectedTemplate()).toEqual({ kind: 'saved', id: 'tpl-1' });
    expect(component['regularPayload']().htmlContent).toBe(savedTemplate.html_content);
    expect(component['regularPayload']().plainTextContent).toBe(savedTemplate.plain_text_content);
    expect(component['compose'].selectedTemplateName()).toBe('Monthly update');
    expect(component['dirty']()).toBe(true);
  });

  it('compiles preset previews once and caches them', () => {
    const first = templateStep()['presetPreviewHtml']('welcome');
    expect(first).toContain('<!DOCTYPE html>');
    expect(templateStep()['presetPreviewHtml']('welcome')).toBe(first);
  });

  it('saves the current content verbatim as a template and confirms with a toast', async () => {
    patchPayload({ htmlContent: '<html>current</html>', plainTextContent: 'current' });
    component['openSaveTemplate']();
    saveTemplateDialog()['templateNamePayload'].set({ name: 'My design' });

    await saveTemplateDialog()['saveAsTemplate']();

    expect(mockNewslettersSvc.saveTemplate).toHaveBeenCalledWith({
      name: 'My design',
      html_content: '<html>current</html>',
      plain_text_content: 'current',
    });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Template saved');
    expect(saveTemplateDialog()['saveTemplateOpen']()).toBe(false);
    expect(component['compose'].savedTemplates().some((t) => t.name === 'My design')).toBe(true);
  });

  it('does not save a template without a name', async () => {
    component['openSaveTemplate']();

    await saveTemplateDialog()['saveAsTemplate']();

    expect(mockNewslettersSvc.saveTemplate).not.toHaveBeenCalled();
    expect(saveTemplateDialog()['saveTemplateOpen']()).toBe(true);
  });

  it('deletes a saved template behind the danger confirm, naming the template', async () => {
    await templateStep()['deleteSavedTemplate'](savedTemplate);

    expect(mockConfirmDlg.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete template "Monthly update"?',
        variant: 'danger',
        confirmText: 'Delete template',
      }),
    );
    expect(mockNewslettersSvc.deleteTemplate).toHaveBeenCalledWith('tpl-1');
    expect(component['compose'].savedTemplates()).toEqual([]);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Deleted template "Monthly update"');
  });

  it('keeps a saved template when the danger confirm is cancelled', async () => {
    mockConfirmDlg.confirm.mockResolvedValueOnce(false);

    await templateStep()['deleteSavedTemplate'](savedTemplate);

    expect(mockNewslettersSvc.deleteTemplate).not.toHaveBeenCalled();
    expect(component['compose'].savedTemplates()).toEqual([savedTemplate]);
  });

  const pageText = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const timesOnPage = (sentence: string): number => pageText().split(sentence).length - 1;

  it('does not advance past step 3 when required detail fields are invalid, and says so once', () => {
    component['currentStep'].set(3);

    component['handleNext']();

    expect(component['currentStep']()).toBe(3);
    expect(audienceStep()['isInvalid']('subject')).toBe(true);
    fixture.detectChanges();
    expect(timesOnPage('Add a subject line.')).toBe(1);
    expect(timesOnPage('Enter the sender name people will see in their inbox.')).toBe(1);
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  it('asks for a subject only until there is one', () => {
    audienceStep();
    expect(pageText()).toContain('Add a subject line.');
    patchPayload({ subject: 'Big News' });
    fixture.detectChanges();
    expect(pageText()).not.toContain('Add a subject line.');
  });

  it('opens the audience step on the empty field when Send finds the sender name missing', async () => {
    component['currentStep'].set(4);
    patchPayload({ ...validDetails, fromName: '' });
    fixture.detectChanges();
    await component['sendRegular']();
    fixture.detectChanges();

    expect(component['currentStep']()).toBe(3);
    expect(document.activeElement?.getAttribute('placeholder')).toBe('Who is sending');
    expect(timesOnPage('Enter the sender name people will see in their inbox.')).toBe(1);
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  describe('while the workspace settings are not known', () => {
    async function openWith(settings: Promise<unknown>): Promise<void> {
      mockSettingsSvc.load.mockReturnValue(settings);
      fixture = TestBed.createComponent(NewsletterAddComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('says it is checking them, not that the mailing address is missing', async () => {
      await openWith(new Promise(() => undefined));
      expect(component['sendBlockedTooltip']()).toContain('Checking');
      audienceStep();
      expect(pageText()).not.toContain('There is no address to choose from');
    });

    it('leaves the check to the server when they could not be read, and offers to read the addresses again', async () => {
      await openWith(Promise.reject(new Error('offline')));
      expect(component['sendBlockedTooltip']()).toBeNull();
      audienceStep();
      expect(pageText()).toContain('We couldn’t load your sending addresses.');
      expect(pageText()).not.toContain('There is no address to choose from');

      mockSettingsSvc.load.mockResolvedValue({});
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === 'Try again')
        ?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(pageText()).toContain('There is no address to choose from');
    });

    it('control: names the missing mailing address once they are read', () => {
      expect(component['sendBlockedTooltip']()).toContain('mailing address');
    });
  });

  it('advances to step 4 once required detail fields are valid', () => {
    component['currentStep'].set(3);
    patchPayload(validDetails);

    component['handleNext']();

    expect(component['currentStep']()).toBe(4);
  });

  /**
   * Re-runs the wizard's settings prefill with a given communications snapshot, the way a
   * workspace's real settings would arrive.
   */
  async function withCommsSettings(values: Record<string, unknown>): Promise<void> {
    mockSettingsSvc.getValue.mockImplementation((key: string, fallback: unknown) =>
      key in values ? values[key] : fallback,
    );
    await component['loadCommsDefaults']();
  }

  it('passes the details step with no From address when the workspace offers none to choose', () => {
    // A workspace that has verified a domain but no individual address has an empty From picker.
    // Demanding a value the wizard never shows would make this step impossible to finish.
    component['currentStep'].set(3);
    patchPayload({ subject: 'Big News', fromName: 'Jane', fromAddress: '' });
    fixture.detectChanges();

    // The step renders the "no address to choose from" explainer instead of a picker.
    expect(fixture.nativeElement.textContent).toContain('Set up a sending address');
    component['handleNext']();

    expect(component['fromOptions']()).toEqual([]);
    expect(component['currentStep']()).toBe(4);
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    // Stored with no From address, so the send falls back to the workspace default.
    expect(component['buildPayload']('draft').from_email).toBeNull();
  });

  it('offers only addresses on a verified domain, plus the workspace pplCRM address', async () => {
    await withCommsSettings({
      'communications.verified_emails': ['jane@gmail.com', 'news@vote-jane.org'],
      'communications.verified_domains': [
        { domain: 'vote-jane.org', status: 'verified' },
        { domain: 'later.example', status: 'pending' },
      ],
      'communications.platform_from_email': 'riverside@send.pplcrm.com',
    });

    // jane@gmail.com is click-verified but its domain is not one we can DKIM-sign, so the server
    // refuses it at send time — the picker must not offer it.
    expect(component['fromOptions']()).toEqual(['news@vote-jane.org', 'riverside@send.pplcrm.com']);
  });

  it('requires a From address once there is a picker to choose from', async () => {
    await withCommsSettings({
      'communications.verified_emails': ['news@vote-jane.org'],
      'communications.verified_domains': [{ domain: 'vote-jane.org', status: 'verified' }],
    });
    component['currentStep'].set(3);
    patchPayload({ subject: 'Big News', fromName: 'Jane', fromAddress: '' });

    component['handleNext']();
    fixture.detectChanges();

    expect(component['currentStep']()).toBe(3);
    expect(timesOnPage('Choose a verified sender address.')).toBe(1);
  });

  it('only lets you jump to steps you have reached, never one you have not', () => {
    component['handleNext'](); // template -> content

    component['goToStep'](4); // never reached
    expect(component['currentStep']()).toBe(2);

    component['goToStep'](1); // completed step
    expect(component['currentStep']()).toBe(1);
  });

  it('keeps a step reachable after stepping back off it', () => {
    patchPayload(validDetails);
    component['handleNext'](); // -> content
    component['handleNext'](); // -> audience
    component['handleBack'](); // back to content

    expect(component['currentStep']()).toBe(2);
    expect(component['canReachStep'](3)).toBe(true);

    component['goToStep'](3);
    expect(component['currentStep']()).toBe(3);
  });

  it('unlocks every step when an existing draft is reopened for editing', async () => {
    mockNewslettersSvc.getById.mockResolvedValueOnce({
      id: 'nl-1',
      name: 'Spring update',
      status: 'draft',
      subject: 'Spring update',
      html_content: '<p>hi</p>',
    });

    await component['loadDraft']('nl-1');

    expect(component['currentStep']()).toBe(2);
    expect(component['canReachStep'](3)).toBe(true);
    expect(component['canReachStep'](4)).toBe(true);
  });

  it('adds and removes included lists, refreshing the audience estimate', () => {
    const audience = audienceStep();
    audience['addIncludeList']('l1');
    expect(component['includeListIds']()).toEqual(['l1']);
    expect(component['estimatedAudienceCount']()).toBe(50);

    audience['removeIncludeList']('l1');
    expect(component['includeListIds']()).toEqual([]);
    expect(component['estimatedAudienceCount']()).toBe(0);
  });

  it('subtracts an excluded tag’s people count from the estimated audience', () => {
    const audience = audienceStep();
    audience['addIncludeList']('l1');
    audience['addExcludeTag']('volunteer');

    // include list (50) - the excluded tag's people (10). The tag's 5 households are not
    // subtracted: a newsletter is sent to people, so households were never in the estimate.
    expect(component['estimatedAudienceCount']()).toBe(40);
  });

  it('does not offer the same list as both an include and exclude suggestion', () => {
    const audience = audienceStep();
    audience['addIncludeList']('l1');

    expect(audience['includeListSuggestions']().some((l) => l.id === 'l1')).toBe(false);
    // moving it to exclude removes it from includes
    audience['addExcludeList']('l1');
    expect(component['includeListIds']()).toEqual([]);
    expect(component['excludeListIds']()).toEqual(['l1']);
  });

  it('resolves list names and sizes for chips', () => {
    const audience = audienceStep();
    expect(audience['listName']('l1')).toBe('VIP Donors');
    expect(audience['listSize']('l1')).toBe(50);
    expect(audience['listName']('unknown')).toBe('List');
  });

  it('formats an honest people label', () => {
    expect(peopleLabel(1)).toBe('1 person');
    expect(peopleLabel(1312)).toBe('1,312 people');
  });

  it('blocks send when required detail fields are missing and returns to step 3', async () => {
    component['currentStep'].set(4);

    await component['sendRegular']();

    expect(mockConfirmDlg.confirm).not.toHaveBeenCalled();
    expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
    expect(component['currentStep']()).toBe(3);
  });

  it('runs a send preflight and, on confirm, saves then sends immediately for "now"', async () => {
    patchPayload({ ...validDetails, timingMode: 'now' });

    await component['sendRegular']();

    expect(mockConfirmDlg.confirm).toHaveBeenCalled();
    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Big News', status: 'draft' }),
    );
    expect(mockNewslettersSvc.send).toHaveBeenCalledWith('nl-1');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Queued "Big News"'));
    expect(mockRouter.navigate).toHaveBeenCalled();
  });

  // G8-4: the number adds up lists and tags, which can hold people who are not subscribed.
  it('never says that a newsletter goes to everybody in the chosen lists', async () => {
    audienceStep()['addIncludeList']('l1');
    fixture.detectChanges();
    const text = () => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    const onlySubscribed = 'Only people who are subscribed in this newsletter’s campaign receive it';
    expect(text()).toMatch(/People chosen ?about 50 people/);
    expect(text()).toContain(onlySubscribed);

    patchPayload({ ...validDetails, timingMode: 'now' });
    component['sendQuota'].set({ cap: 100, used: 90, remaining: 10, resetsAt: null, subscriberCapBlock: null });
    component['currentStep'].set(4);
    fixture.detectChanges();
    expect(text()).toMatch(/People chosen ?about 50 people/);
    expect(text()).toContain(onlySubscribed);
    expect(text()).toContain('can include people who are not subscribed');
    expect(text()).toContain('Send newsletter');
    expect(text()).not.toContain('to about 50 people');
    patchPayload({ timingMode: 'schedule' });
    fixture.detectChanges();
    expect(text()).toContain('Schedule newsletter');
    patchPayload({ timingMode: 'now' });

    await component['sendRegular']();
    const dialog = mockConfirmDlg.confirm.mock.calls[0]?.[0];
    expect(dialog.confirmText).toBe('Send newsletter');
    expect(dialog.message).toContain('You chose about 50 people.');
    expect(dialog.message).toContain(onlySubscribed);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Queued "Big News", sending now');
  });

  it('does not send when the preflight is cancelled', async () => {
    mockConfirmDlg.confirm.mockResolvedValueOnce(false);
    patchPayload({ ...validDetails, timingMode: 'now' });

    await component['sendRegular']();

    expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
    expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
  });

  it('schedules (status scheduled, no immediate send) with a valid date/time', async () => {
    patchPayload({
      ...validDetails,
      timingMode: 'schedule',
      scheduledDate: '2026-12-01',
      scheduledTime: '09:00',
    });

    await component['sendRegular']();

    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(expect.objectContaining({ status: 'scheduled' }));
    expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
  });

  it('sends once when Send is pressed again before the first one has ended', async () => {
    patchPayload({ ...validDetails, timingMode: 'now' });

    await Promise.all([component['sendRegular'](), component['sendRegular']()]);

    expect(mockConfirmDlg.confirm).toHaveBeenCalledTimes(1);
    expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
    expect(mockNewslettersSvc.send.mock.calls).toEqual([['nl-1']]);
  });

  it('sends a stored draft to the lists and tags it was saved with, and leaves out the same ones', async () => {
    const audience = {
      target_lists: { include: ['l1'], exclude: ['l2'] },
      segments: { include: ['volunteer'], exclude: ['staff'] },
    };
    component['editId'].set('nl-9');
    mockNewslettersSvc.getById.mockResolvedValueOnce({
      id: 'nl-9',
      name: 'Spring update',
      status: 'draft',
      subject: 'Spring update',
      target_lists: JSON.stringify(audience.target_lists),
      segments: JSON.stringify(audience.segments),
    });
    await component['loadDraft']('nl-9');
    patchPayload({ ...validDetails, timingMode: 'now' });

    await component['sendRegular']();

    expect(mockNewslettersSvc.update).toHaveBeenCalledTimes(1);
    const [id, saved] = mockNewslettersSvc.update.mock.calls[0] ?? [];
    expect(id).toBe('nl-9');
    expect({ target_lists: JSON.parse(saved.target_lists), segments: JSON.parse(saved.segments) }).toEqual(audience);
    expect(mockNewslettersSvc.send.mock.calls).toEqual([['nl-9']]);
  });

  it('writes nothing over a stored draft that has not been read yet', async () => {
    mockActivatedRoute.snapshot.paramMap = { get: () => 'nl-9' };
    mockNewslettersSvc.getById.mockReturnValue(new Promise(() => undefined)); // no answer yet
    component = TestBed.createComponent(NewsletterAddComponent).componentInstance;
    component.ngOnInit();
    patchPayload({ ...validDetails, timingMode: 'now' });

    await component['saveDraft']();
    await component['sendRegular']();

    expect(mockNewslettersSvc.update).not.toHaveBeenCalled();
    expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
  });

  describe('the Send button', () => {
    const capBlock = { emailableCount: 700, cap: 500 };
    const address = { 'organization.address': '1 Main St' };

    /** Opens the review step of a new wizard and gives its Send (or Schedule) button. */
    async function sendButton(
      settings: Record<string, unknown>,
      demoSince: Date | null,
      block: typeof capBlock | null,
      timingMode: 'now' | 'schedule',
    ): Promise<HTMLButtonElement> {
      mockSettingsSvc.snapshotSignal = () => settings;
      const user = { email: 'me@example.com', tenant_demo_mode_at: demoSince };
      mockAuthSvc.getUserSignal = () => () => user;
      fixture = TestBed.createComponent(NewsletterAddComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      component['sendQuota'].set({ cap: 500, used: 0, remaining: 500, resetsAt: null, subscriberCapBlock: block });
      patchPayload({ ...validDetails, timingMode });
      component['currentStep'].set(4);
      fixture.detectChanges();
      const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('footer button')];
      const button = buttons.find((item) => /(Send|Schedule) newsletter/.test(item.textContent ?? ''));
      if (!button) throw new Error('The review step shows no Send button.');
      return button;
    }

    const reason = (button: HTMLButtonElement) => button.parentElement?.getAttribute('data-tip') ?? '';

    it.each(['now', 'schedule'] as const)('control: sends when nothing stands in the way (%s)', async (timing) => {
      const button = await sendButton(address, null, null, timing);
      expect(button.disabled).toBe(false);
      expect(reason(button)).toBe('');
    });

    it('is off, and says why, while the organization has no mailing address', async () => {
      const button = await sendButton({ 'organization.address': '  ' }, null, null, 'schedule');
      expect(button.disabled).toBe(true);
      expect(reason(button)).toContain('mailing address');
    });

    it('is off, and says why, while the workspace holds demo data', async () => {
      const button = await sendButton(address, new Date('2026-07-01T00:00:00Z'), null, 'schedule');
      expect(button.disabled).toBe(true);
      expect(reason(button)).toContain('demo data');
    });

    it('is off for a workspace with too many subscribers for its plan, but it can still schedule', async () => {
      const button = await sendButton(address, null, capBlock, 'now');
      expect(button.disabled).toBe(true);
      expect(reason(button)).toContain('700 emailable subscribers');
      patchPayload({ timingMode: 'schedule' });
      fixture.detectChanges();
      expect(button.disabled).toBe(false);
    });
  });

  it('requires a schedule date/time before sending a scheduled newsletter', async () => {
    patchPayload({ ...validDetails, timingMode: 'schedule' });

    await component['sendRegular']();

    expect(mockConfirmDlg.confirm).not.toHaveBeenCalled();
    expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
    component['currentStep'].set(4);
    fixture.detectChanges();
    expect(timesOnPage('Pick a send date and time')).toBe(1);
  });

  it('saves a draft and exits with a toast', async () => {
    patchPayload(validDetails);

    await component['saveDraft']();

    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }), {
      silent: false,
    });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Saved draft "Big News". Find it in Newsletters');
    expect(mockRouter.navigate).toHaveBeenCalled();
  });

  // Item 314 of the browser test: the message said "Untitled draft", the list "Unnamed Newsletter".
  it('names a draft without a subject as the list of newsletters does', async () => {
    patchPayload({ ...validDetails, subject: '' });

    await component['saveDraft']();

    const { name } = mockNewslettersSvc.add.mock.calls[0][0];
    expect(name).toBe('Untitled newsletter');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(`Saved draft "${name}". Find it in Newsletters`);
  });

  // Item 315 of the browser test: a tab opened before the newsletter was scheduled turned it back into a
  // draft, and the only message was "Saved draft".
  it.each(['Save draft', 'leaving the page and choosing Save changes'])(
    'says that the schedule was cancelled by %s',
    async (action) => {
      patchPayload(validDetails);
      component['editId'].set('nl-1');
      mockNewslettersSvc.update.mockResolvedValue({ id: 'nl-1', schedule_cancelled: true });

      if (action === 'Save draft') {
        await component['saveDraft']();
      } else {
        mockConfirmDlg.choose.mockResolvedValue('save');
        component['dirty'].set(true);
        expect(await component.canDeactivate()).toBe(true);
      }

      expect(mockAlertSvc.showWarn).toHaveBeenCalledExactlyOnceWith(
        'Its schedule was cancelled, so this newsletter will not be sent. ' +
          'It is saved as the draft "Big News". Schedule or send it when it is ready.',
      );
      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
    },
  );

  it('also says so when Send now saved the draft but then could not send it', async () => {
    patchPayload(validDetails);
    component['editId'].set('nl-1');
    mockNewslettersSvc.update.mockResolvedValue({ id: 'nl-1', schedule_cancelled: true });
    mockNewslettersSvc.send.mockRejectedValue(new Error('refused'));

    await component['sendRegular']();

    expect(mockAlertSvc.showError).toHaveBeenCalledExactlyOnceWith('refused');
    expect(mockAlertSvc.showWarn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Its schedule was cancelled, so this newsletter will not be sent.'),
    );
  });

  it('does not say that the newsletter will not be sent when Send now got no answer', async () => {
    patchPayload(validDetails);
    component['editId'].set('nl-1');
    mockNewslettersSvc.update.mockResolvedValue({ id: 'nl-1', schedule_cancelled: true });
    mockNewslettersSvc.send.mockRejectedValue(new TRPCClientError('Failed to fetch'));

    await component['sendRegular']();

    expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
    expect(mockAlertSvc.showWarn).not.toHaveBeenCalled();
  });

  it('keeps the planned send date when a draft is saved, without scheduling it', async () => {
    patchPayload({ ...validDetails, timingMode: 'schedule', scheduledDate: '2027-03-01', scheduledTime: '09:00' });

    await component['saveDraft']();

    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'draft', send_date: new Date('2027-03-01T09:00') }),
      { silent: false },
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Saved draft "Big News". Find it in Newsletters');
  });

  it('drops a previously picked date when the draft is switched back to "Send now"', async () => {
    patchPayload({ ...validDetails, timingMode: 'now', scheduledDate: '2027-03-01', scheduledTime: '09:00' });

    await component['saveDraft']();

    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft', send_date: null }), {
      silent: false,
    });
  });

  it('says the send time was not saved when only the date was picked', async () => {
    patchPayload({ ...validDetails, timingMode: 'schedule', scheduledDate: '2027-03-01', scheduledTime: '' });

    await component['saveDraft']();

    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('needs both a date and a time'));
  });

  it('sends a test email to the current user and confirms the recipient', async () => {
    patchPayload({ subject: 'Big News' });

    await contentStep()['sendTestEmail']();

    expect(mockNewslettersSvc.sendTest).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'me@example.com', subject: 'Big News' }),
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Sent a test of "Big News" to me@example.com');
  });

  // UX-44.
  it('sends one test email for a double-click', async () => {
    patchPayload({ subject: 'Big News' });
    const step = contentStep();
    await Promise.all([step['sendTestEmail'](), step['sendTestEmail']()]);
    expect(mockNewslettersSvc.sendTest).toHaveBeenCalledTimes(1);

    await step['sendTestEmail']();
    expect(mockNewslettersSvc.sendTest).toHaveBeenCalledTimes(2);
  });

  it('shows an error when the newsletter fails to save', async () => {
    patchPayload({ ...validDetails, timingMode: 'now' });
    mockNewslettersSvc.add.mockRejectedValueOnce(new Error('Save failed'));

    await component['sendRegular']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Save failed');
  });

  it('lets you leave freely when nothing has changed', async () => {
    await expect(component.canDeactivate()).resolves.toBe(true);
    expect(mockConfirmDlg.choose).not.toHaveBeenCalled();
  });

  it('offers saving, discarding or staying when leaving with an in-progress draft', async () => {
    await templateStep()['selectTemplate']('event'); // a real user edit marks the wizard dirty

    await expect(component.canDeactivate()).resolves.toBe(false); // choose() resolves null = Keep editing

    expect(mockConfirmDlg.choose).toHaveBeenCalledWith(
      expect.objectContaining({
        cancelText: 'Keep editing',
        choices: [
          { label: 'Save draft', value: 'save', variant: 'info' },
          { label: 'Discard draft', value: 'discard', variant: 'warning' },
        ],
      }),
    );
  });

  it('saves the draft and then leaves when you pick Save draft on the way out', async () => {
    patchPayload(validDetails);
    await templateStep()['selectTemplate']('event');
    mockConfirmDlg.choose.mockResolvedValueOnce('save');

    await expect(component.canDeactivate()).resolves.toBe(true);

    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }), {
      silent: false,
    });
    expect(component['dirty']()).toBe(false);
  });

  it('keeps you on the wizard when the leave-time draft save fails', async () => {
    patchPayload(validDetails);
    await templateStep()['selectTemplate']('event');
    mockConfirmDlg.choose.mockResolvedValueOnce('save');
    mockNewslettersSvc.add.mockRejectedValueOnce(new Error('Save failed'));

    await expect(component.canDeactivate()).resolves.toBe(false);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Save failed');
    expect(component['dirty']()).toBe(true);
  });

  it('discards the draft when you pick Discard draft', async () => {
    await templateStep()['selectTemplate']('event');
    mockConfirmDlg.choose.mockResolvedValueOnce('discard');

    await expect(component.canDeactivate()).resolves.toBe(true);

    expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
  });

  it('navigates to the parent route on close', () => {
    component['close']();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['../'], { relativeTo: mockActivatedRoute });
  });

  describe('autosave', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** A user edit: the same path every step takes (it marks the wizard dirty). */
    function edit(subject: string): void {
      patchPayload({ subject });
      component['compose'].markDirty();
      TestBed.tick(); // runs the effect that tells autosave about the change
    }

    function statusText(): string {
      fixture.detectChanges();
      const el: HTMLElement | null = fixture.nativeElement.querySelector('[data-testid="autosave-status"]');
      return el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    }

    it('creates no draft for a wizard that was opened and left unchanged', async () => {
      await vi.advanceTimersByTimeAsync(120_000);

      expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
      expect(statusText()).toBe('');
    });

    it('saves a few seconds after a change, silently and without closing the wizard', async () => {
      edit('Spring update');
      expect(statusText()).toBe('Unsaved changes. Saving in a few seconds.');

      await vi.advanceTimersByTimeAsync(3_000);

      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
      expect(mockNewslettersSvc.add).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'draft', subject: 'Spring update' }),
        { silent: true },
      );
      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
      expect(component['dirty']()).toBe(false);
      expect(statusText()).toMatch(/^Saved at /);
    });

    describe('and Delete draft', () => {
      const LONG_WAIT_MS = 120_000;
      const deleteButton = (): HTMLButtonElement | undefined => {
        fixture.detectChanges();
        return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Delete draft',
        );
      };
      const writes = (): number =>
        mockNewslettersSvc.add.mock.calls.length + mockNewslettersSvc.update.mock.calls.length;

      async function storedDraft(): Promise<void> {
        edit('Spring update');
        await vi.advanceTimersByTimeAsync(3_000);
        mockNewslettersSvc.add.mockClear();
      }

      it('is offered once the draft is stored', async () => {
        expect(deleteButton()).toBeUndefined();
        await storedDraft();
        expect(deleteButton()).toBeDefined();
      });

      it('deletes the draft after a question that names it, and no later save brings it back', async () => {
        await storedDraft();
        edit('Spring update, second try');
        deleteButton()?.click();
        await vi.advanceTimersByTimeAsync(0);

        expect(mockConfirmDlg.confirm).toHaveBeenCalledWith(
          expect.objectContaining({ title: expect.stringContaining('Spring update, second try'), variant: 'danger' }),
        );
        expect(mockNewslettersSvc.deleteDraft).toHaveBeenCalledExactlyOnceWith('nl-1');
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/newsletters']);
        // Leaving asks nothing: there is no draft to save.
        await expect(component.canDeactivate()).resolves.toBe(true);
        expect(mockConfirmDlg.choose).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(LONG_WAIT_MS);
        expect(writes()).toBe(0);
      });

      it('waits for a save that is under way, so that it cannot come after the deletion', async () => {
        await storedDraft();
        let finishSave: (value: unknown) => void = () => undefined;
        mockNewslettersSvc.update.mockReturnValue(new Promise((resolve) => (finishSave = resolve)));
        edit('Spring update 2');
        await vi.advanceTimersByTimeAsync(3_000);
        expect(mockNewslettersSvc.update).toHaveBeenCalledTimes(1);

        deleteButton();
        void component['deleteDraft']();
        await vi.advanceTimersByTimeAsync(0);
        expect(mockNewslettersSvc.deleteDraft).not.toHaveBeenCalled();

        finishSave({ id: 'nl-1' });
        await vi.advanceTimersByTimeAsync(LONG_WAIT_MS);
        expect(mockNewslettersSvc.deleteDraft).toHaveBeenCalledTimes(1);
        expect(writes()).toBe(1);
      });

      it('saves nothing while the question is open, and goes on saving when the draft is kept', async () => {
        await storedDraft();
        edit('Spring update 2');
        let answer: (choice: boolean) => void = () => undefined;
        mockConfirmDlg.confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
        void component['deleteDraft']();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(writes()).toBe(0);

        answer(false);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(mockNewslettersSvc.deleteDraft).not.toHaveBeenCalled();
        expect(mockNewslettersSvc.update).toHaveBeenCalledTimes(1);
      });

      it('goes on saving when the draft could not be deleted, and says why', async () => {
        await storedDraft();
        edit('Spring update 2');
        mockNewslettersSvc.deleteDraft.mockRejectedValue(new Error('“Spring update” is scheduled.'));
        await component['deleteDraft']();

        expect(mockAlertSvc.showError).toHaveBeenCalledWith('“Spring update” is scheduled.');
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(mockNewslettersSvc.update).toHaveBeenCalledTimes(1);
      });
    });

    it('updates the draft it created on every later save instead of creating another', async () => {
      edit('First');
      await vi.advanceTimersByTimeAsync(3_000);
      edit('Second');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
      expect(mockNewslettersSvc.update).toHaveBeenCalledWith('nl-1', expect.objectContaining({ subject: 'Second' }), {
        silent: true,
      });

      // Save draft after an autosave updates the same draft too.
      await component['saveDraft']();
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
      expect(mockNewslettersSvc.update).toHaveBeenCalledTimes(2);
    });

    it('shows a failed autosave in the status line, not as a toast, and tries again', async () => {
      mockNewslettersSvc.add.mockRejectedValueOnce(new Error('The server is not responding.'));
      edit('Spring update');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
      expect(statusText()).toBe('Not saved. The server is not responding. Trying again in 30 seconds.');
      expect(component['dirty']()).toBe(true);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(2);
      expect(component['dirty']()).toBe(false);
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });

    it('says plainly that pplCRM did not answer when the save got no reply', async () => {
      mockNewslettersSvc.add.mockRejectedValueOnce(new TRPCClientError('fetch failed'));
      edit('Spring update');
      await vi.advanceTimersByTimeAsync(3_000);

      expect(statusText()).toBe('Not saved. pplCRM did not answer. Trying again in 30 seconds.');
    });

    it('does not autosave while a send is in progress', async () => {
      patchPayload(validDetails);
      let answer: (value: boolean) => void = () => undefined;
      mockConfirmDlg.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
      component['currentStep'].set(4);
      component['furthestStep'].set(4);

      const sending = component['sendRegular']();
      edit('Big News'); // a change while the send confirm is open
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mockNewslettersSvc.add).not.toHaveBeenCalled();

      answer(false); // Keep editing
      await sending;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
    });

    it('never runs two saves at once', async () => {
      let finish: (value: unknown) => void = () => undefined;
      mockNewslettersSvc.add.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      edit('One');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(statusText()).toBe('Saving…');

      // Save draft pressed while the autosave is still writing waits for it.
      const manual = component['saveDraft']();
      edit('Two');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
      expect(mockNewslettersSvc.update).not.toHaveBeenCalled();

      finish({ id: 'nl-1' });
      await manual;
      // The manual save ran after it, as an update of the draft the autosave created.
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
      expect(mockNewslettersSvc.update).toHaveBeenCalledWith('nl-1', expect.objectContaining({ subject: 'Two' }), {
        silent: false,
      });
    });

    it('keeps a change made during a save marked as unsaved', async () => {
      let finish: (value: unknown) => void = () => undefined;
      mockNewslettersSvc.add.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      edit('One');
      await vi.advanceTimersByTimeAsync(3_000);
      edit('Two');
      finish({ id: 'nl-1' });
      await vi.advanceTimersByTimeAsync(0);

      expect(component['dirty']()).toBe(true);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(mockNewslettersSvc.update).toHaveBeenCalledWith('nl-1', expect.objectContaining({ subject: 'Two' }), {
        silent: true,
      });
      expect(component['dirty']()).toBe(false);
    });

    it('asks the browser to warn before the tab closes only while changes are unsaved', async () => {
      const clean = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(clean);
      expect(clean.defaultPrevented).toBe(false);

      edit('Spring update');
      const dirty = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(dirty);
      expect(dirty.defaultPrevented).toBe(true);

      await vi.advanceTimersByTimeAsync(3_000);
      const saved = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(saved);
      expect(saved.defaultPrevented).toBe(false);
    });

    it('does not autosave while the leave prompt is open, and names the saved draft in it', async () => {
      edit('One');
      await vi.advanceTimersByTimeAsync(3_000); // the draft now exists
      edit('Two');
      let answer: (value: string | null) => void = () => undefined;
      mockConfirmDlg.choose.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

      const leaving = component.canDeactivate();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mockNewslettersSvc.update).not.toHaveBeenCalled();
      expect(mockConfirmDlg.choose).toHaveBeenCalledWith(
        expect.objectContaining({
          choices: [
            { label: 'Save changes', value: 'save', variant: 'info' },
            { label: 'Discard changes', value: 'discard', variant: 'warning' },
          ],
        }),
      );

      answer('discard');
      await expect(leaving).resolves.toBe(true);
    });
  });

  /** A server call that ends when the test says so. */
  function pending<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
    let resolve: (value: T) => void = () => undefined;
    let reject: (reason: unknown) => void = () => undefined;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  // F6:OUT-3. An empty From address reached the server as '', which is not an email address.
  describe('a test email', () => {
    it('control: is sent from the chosen address', async () => {
      patchPayload(validDetails);
      await contentStep()['sendTestEmail']();
      expect(mockNewslettersSvc.sendTest.mock.calls[0]?.[0]).toMatchObject({
        fromName: 'Jane',
        fromEmail: 'jane@example.com',
      });
    });

    it('is sent without a sender before one is chosen, so the server uses the workspace default', async () => {
      patchPayload({ ...validDetails, fromName: '', fromAddress: '' });
      await contentStep()['sendTestEmail']();

      const request = mockNewslettersSvc.sendTest.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(request['fromEmail']).toBeUndefined();
      expect(request['fromName']).toBeUndefined();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalled();
    });
  });

  // F6:OUT-9. Save draft stopped the automatic save although newer text was not in it.
  describe('text typed while Save draft is writing', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    async function typeDuringSave(press: 'Save draft' | 'nothing'): Promise<string[]> {
      patchPayload(validDetails);
      component['compose'].markDirty();
      TestBed.tick();
      const write = pending<{ id: string }>();
      mockNewslettersSvc.add.mockReturnValueOnce(write.promise);
      const manual = press === 'Save draft' ? component['saveDraft']() : undefined;
      await vi.advanceTimersByTimeAsync(manual ? 0 : 3_000);
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);

      patchPayload({ subject: 'Typed during the save' });
      component['compose'].markDirty();
      TestBed.tick();
      write.resolve({ id: 'nl-1' });
      await manual;
      // The router asks before it closes the wizard, and the user picks Keep editing.
      expect(await component.canDeactivate()).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      return mockNewslettersSvc.update.mock.calls.map((call) => (call[1] as { subject: string }).subject);
    }

    it('control: is saved after an automatic save', async () => {
      expect(await typeDuringSave('nothing')).toEqual(['Typed during the save']);
    });

    it('is saved after Save draft', async () => {
      expect(await typeDuringSave('Save draft')).toEqual(['Typed during the save']);
    });
  });

  // G3-3: a colleague's text was replaced by the text this page loaded before.
  describe('for a draft that somebody else can change meanwhile', () => {
    const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 20, 10, minute));
    const loadedAts = (): unknown[] => mockNewslettersSvc.update.mock.calls.map((call: unknown[]) => call[2]);

    beforeEach(async () => {
      component['editId'].set('nl-1');
      mockNewslettersSvc.getById.mockResolvedValueOnce({
        id: 'nl-1',
        name: 'Spring update',
        status: 'draft',
        subject: 'Spring update',
        updated_at: at(0),
      });
      await component['loadDraft']('nl-1');
      patchPayload({ ...validDetails, timingMode: 'now' });
    });

    it('says with every save which stored version it has: the one it loaded, then its own last save', async () => {
      mockNewslettersSvc.update
        .mockResolvedValueOnce({ id: 'nl-1', updated_at: at(1) })
        .mockResolvedValueOnce({ id: 'nl-1', updated_at: at(2) })
        .mockResolvedValueOnce({ id: 'nl-1', updated_at: at(3) });

      component['compose'].markDirty();
      expect(await component['writeDraftSerial']('auto')).toMatchObject({ ok: true });
      expect(await component['persistDraft']()).toBe(true);
      await component['sendRegular']();

      expect(loadedAts()).toEqual([
        { silent: true, loadedAt: at(0) },
        { silent: false, loadedAt: at(1) },
        { loadedAt: at(2), beforeSend: true },
      ]);
      expect(mockNewslettersSvc.send).toHaveBeenCalledWith('nl-1');
    });

    it('shows a refused save, sends nothing and keeps the text', async () => {
      const refusal = 'This newsletter was changed after you opened it here, so your changes were not saved.';
      mockNewslettersSvc.update.mockRejectedValue(new Error(refusal));
      component['compose'].markDirty();
      mockRouter.navigate.mockClear();

      await component['saveDraft']();
      await component['sendRegular']();

      expect(mockAlertSvc.showError.mock.calls).toEqual([[refusal], [refusal]]);
      expect(loadedAts()).toEqual([
        { silent: false, loadedAt: at(0) },
        { loadedAt: at(0), beforeSend: true },
      ]);
      expect(mockNewslettersSvc.send).not.toHaveBeenCalled();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
      expect(component['regularPayload']().subject).toBe('Big News');
      expect(component['dirty']()).toBe(true);
    });
  });

  describe('while a send is running', () => {
    /** Presses Send and stops at the server call that queues the newsletter. */
    async function startSend(): Promise<{ sent: () => Promise<void>; refused: () => Promise<void> }> {
      patchPayload(validDetails);
      component['compose'].markDirty();
      component['currentStep'].set(4);
      const queued = pending<{ success: boolean }>();
      mockNewslettersSvc.send.mockReturnValueOnce(queued.promise);
      const sending = component['sendRegular']();
      await vi.waitFor(() => expect(mockNewslettersSvc.send).toHaveBeenCalledWith('nl-1'));
      fixture.detectChanges();
      return {
        sent: () => {
          queued.resolve({ success: true });
          return sending;
        },
        refused: () => {
          queued.reject(new Error('Refused.'));
          return sending;
        },
      };
    }

    const formIsLocked = (): boolean => fixture.nativeElement.querySelector('form').hasAttribute('inert');

    // F6:OUT-11.
    it('locks the fields, and unlocks them when the send is refused', async () => {
      expect(formIsLocked()).toBe(false);
      const send = await startSend();
      expect(formIsLocked()).toBe(true);

      await send.refused();
      fixture.detectChanges();
      expect(formIsLocked()).toBe(false);
      expect(component['dirty']()).toBe(true);
    });

    it('keeps a change that still arrives, as a new draft, and never writes it to the sent newsletter', async () => {
      const send = await startSend();
      patchPayload({ subject: 'Late correction' });
      component['compose'].markDirty();
      mockRouter.navigate.mockClear();
      await send.sent();

      expect(component['dirty']()).toBe(true);
      expect(mockRouter.navigate).not.toHaveBeenCalled();
      expect(mockAlertSvc.showInfo).toHaveBeenCalledWith(expect.stringContaining('new draft'));

      mockNewslettersSvc.add.mockClear();
      expect(await component['persistDraft']()).toBe(true);
      expect(mockNewslettersSvc.update).not.toHaveBeenCalled();
      expect(mockNewslettersSvc.add).toHaveBeenCalledWith(
        expect.objectContaining({ subject: 'Late correction', status: 'draft' }),
        { silent: false },
      );
    });

    it('control: closes when nothing changed', async () => {
      const send = await startSend();
      await send.sent();
      expect(component['dirty']()).toBe(false);
      expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
      expect(mockAlertSvc.showInfo).not.toHaveBeenCalled();
    });

    // The prompt was opened while the schedule was being written, and answered after it had been stored.
    it('does not turn a scheduled newsletter back into a draft when the leave prompt is answered late', async () => {
      patchPayload({ ...validDetails, timingMode: 'schedule', scheduledDate: '2099-03-15', scheduledTime: '09:30' });
      component['compose'].markDirty();
      const write = pending<{ id: string }>();
      mockNewslettersSvc.add.mockReturnValueOnce(write.promise);
      const scheduling = component['sendRegular']();
      await vi.waitFor(() => expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1));

      let answer: (value: string) => void = () => undefined;
      mockConfirmDlg.choose.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const leaving = component.canDeactivate();
      write.resolve({ id: 'nl-1' });
      await scheduling;
      answer('save');

      expect(await leaving).toBe(true);
      expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1);
      expect(mockNewslettersSvc.add.mock.calls[0]?.[0]).toMatchObject({ status: 'scheduled' });
      expect(mockNewslettersSvc.update).not.toHaveBeenCalled();
    });

    // F6:OUT-10.
    it('does not open another page when the user has already left', async () => {
      const send = await startSend();
      fixture.destroy();
      await send.sent();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Queued'));
    });
  });

  // F6:OUT-10, the same fault for the other calls that end by opening a page.
  it('does not open another page when Save draft ends after the user has left', async () => {
    patchPayload(validDetails);
    component['compose'].markDirty();
    const write = pending<{ id: string }>();
    mockNewslettersSvc.add.mockReturnValueOnce(write.promise);
    const save = component['saveDraft']();
    fixture.destroy();
    write.resolve({ id: 'nl-1' });
    await save;
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it('does not open another page when a draft that cannot be edited arrives after the user has left', async () => {
    const read = pending<unknown>();
    mockNewslettersSvc.getById.mockReturnValueOnce(read.promise);
    const load = component['loadDraft']('nl-7');
    fixture.destroy();
    read.resolve({ id: 'nl-7', status: 'sent', name: 'Sent already' });
    await load;
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  // F6:OUT-5. The finished upload was written to an editor that no longer existed.
  describe('while an image uploads', () => {
    const image = { id: 'img-1', type: 'image', content: '', imageUrl: 'https://example.com/old.png' };
    const uploaded = 'https://example.com/new.png';

    async function startUpload(): Promise<{ finish: () => Promise<void>; editor: VisualNewsletterEditorComponent }> {
      const blocks = encodeURIComponent(JSON.stringify([image]));
      patchPayload({
        ...validDetails,
        htmlContent: `<html><body><!-- PPLCRM_VISUAL_BLOCKS_DATA: ${blocks} --></body></html>`,
      });
      component['furthestStep'].set(4);
      contentStep();
      const editor: VisualNewsletterEditorComponent = fixture.debugElement.query(
        By.directive(VisualNewsletterEditorComponent),
      ).componentInstance;
      const upload = pending<{ ok: true; url: string }>();
      vi.spyOn(TestBed.inject(NewsletterImageUploadService), 'upload').mockReturnValue(upload.promise);
      const input = document.createElement('input');
      input.type = 'file';
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'photo.png')] });
      const block = editor['blocks']()[0];
      if (!block) throw new Error('The editor has no image block.');
      const running = editor['onImageFileSelected'](block, { target: input } as unknown as Event);
      fixture.detectChanges();
      return {
        editor,
        finish: async () => {
          upload.resolve({ ok: true, url: uploaded });
          await running;
          fixture.detectChanges();
        },
      };
    }

    const footerButton = (name: string): HTMLButtonElement => {
      const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('footer button'));
      const match = buttons.find((b) => b.textContent?.trim() === name);
      if (!match) throw new Error(`No ${name} button`);
      return match;
    };

    it.each(['Next', 'Back', 'Save draft'])('%s waits, says why, and works after the upload', async (name) => {
      const { finish } = await startUpload();
      footerButton(name).click();
      await Promise.resolve();
      expect(component['currentStep']()).toBe(2);
      expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
      expect(mockAlertSvc.showInfo).toHaveBeenCalledWith(expect.stringContaining('still uploading'));

      await finish();
      expect(component['regularPayload']().htmlContent).toContain(uploaded);
      footerButton(name).click();
      if (name === 'Save draft') await vi.waitFor(() => expect(mockNewslettersSvc.add).toHaveBeenCalledTimes(1));
      else expect(component['currentStep']()).toBe(name === 'Next' ? 3 : 1);
    });

    it('the step pills wait too', async () => {
      await startUpload();
      component['goToStep'](4);
      expect(component['currentStep']()).toBe(2);
    });

    it('does not hold the user once the image block is deleted', async () => {
      const { editor } = await startUpload();
      editor['deleteBlock']('img-1');
      component['handleNext']();
      expect(component['currentStep']()).toBe(3);
    });

    it('leaving the page asks first, and stays when the user chooses to wait', async () => {
      await startUpload();
      mockConfirmDlg.confirm.mockResolvedValueOnce(false);
      expect(await component.canDeactivate()).toBe(false);
      expect(mockConfirmDlg.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('will not be in') }),
      );

      mockConfirmDlg.confirm.mockResolvedValueOnce(true);
      component['dirty'].set(false);
      expect(await component.canDeactivate()).toBe(true);
    });

    it('asks the browser to warn before the tab closes', async () => {
      await startUpload();
      component['dirty'].set(false);
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
  });
});
