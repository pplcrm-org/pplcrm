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
import { NewslettersService } from '../services/newsletters-service';

describe('NewsletterAddComponent', () => {
  let component: NewsletterAddComponent;
  let fixture: ComponentFixture<NewsletterAddComponent>;
  let mockAlertSvc: { showSuccess: ReturnType<typeof vi.fn>; showError: ReturnType<typeof vi.fn> };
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
  };
  let mockRouter: { navigate: ReturnType<typeof vi.fn>; navigateByUrl: ReturnType<typeof vi.fn> };
  let mockActivatedRoute: unknown;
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
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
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

  it('loads available lists and tags on init', () => {
    // The pickers show every option at once, so they request 1,000 — at 100 a workspace with more
    // lists or tags than that could not target the rest, and was never told.
    expect(mockListsSvc.getAll).toHaveBeenCalledWith({ limit: 1000, startRow: 0 });
    expect(mockTagsSvc.getAll).toHaveBeenCalledWith({ limit: 1000, startRow: 0 });
    expect(component['compose'].availableLists()).toEqual([{ id: 'l1', name: 'VIP Donors', size: 50 }]);
    // A tag's usage counts its people only (10), not its households (5) — a newsletter reaches people.
    expect(component['compose'].availableTags()).toEqual([{ id: 't1', name: 'volunteer', usage: 10 }]);
  });

  it('lands on the template step with the empty canvas preselected', () => {
    expect(component['currentStep']()).toBe(1);
    expect(component['currentStepId']()).toBe('template');
    expect(component['compose'].selectedTemplate()).toEqual({ kind: 'preset', id: 'empty' });
    // The auto-applied default is not a user edit, so the leave guard stays quiet.
    expect(component['dirty']()).toBe(false);
  });

  it('populates the html/plain text content when a template is selected', () => {
    templateStep()['selectTemplate']('event');

    expect(component['compose'].selectedTemplate()).toEqual({ kind: 'preset', id: 'event' });
    expect(component['regularPayload']().htmlContent).toContain('You’re invited');
    expect(component['regularPayload']().plainTextContent).toContain('You’re invited');
  });

  it('exposes sentence-case template names for the review step', () => {
    templateStep()['selectTemplate']('welcome');
    expect(component['compose'].selectedTemplateName()).toBe('Welcome email');
  });

  it('loads saved templates on init', () => {
    expect(mockNewslettersSvc.getTemplates).toHaveBeenCalled();
    expect(component['compose'].savedTemplates()).toEqual([savedTemplate]);
  });

  it('applies a saved template verbatim and shows its name on the review step', () => {
    templateStep()['selectSavedTemplate'](savedTemplate);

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

  it('does not advance past step 3 when required detail fields are invalid, and coaches', () => {
    component['currentStep'].set(3);

    component['handleNext']();

    expect(component['currentStep']()).toBe(3);
    expect(audienceStep()['isInvalid']('subject')).toBe(true);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(component['subjectCoach']);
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

    expect(component['currentStep']()).toBe(3);
    expect(mockAlertSvc.showError).toHaveBeenCalled();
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

  it('requires a schedule date/time before sending a scheduled newsletter', async () => {
    patchPayload({ ...validDetails, timingMode: 'schedule' });

    await component['sendRegular']();

    expect(mockConfirmDlg.confirm).not.toHaveBeenCalled();
    expect(mockNewslettersSvc.add).not.toHaveBeenCalled();
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(component['scheduleCoach']);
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
    templateStep()['selectTemplate']('event'); // a real user edit marks the wizard dirty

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
    templateStep()['selectTemplate']('event');
    mockConfirmDlg.choose.mockResolvedValueOnce('save');

    await expect(component.canDeactivate()).resolves.toBe(true);

    expect(mockNewslettersSvc.add).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }), {
      silent: false,
    });
    expect(component['dirty']()).toBe(false);
  });

  it('keeps you on the wizard when the leave-time draft save fails', async () => {
    patchPayload(validDetails);
    templateStep()['selectTemplate']('event');
    mockConfirmDlg.choose.mockResolvedValueOnce('save');
    mockNewslettersSvc.add.mockRejectedValueOnce(new Error('Save failed'));

    await expect(component.canDeactivate()).resolves.toBe(false);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Save failed');
    expect(component['dirty']()).toBe(true);
  });

  it('discards the draft when you pick Discard draft', async () => {
    templateStep()['selectTemplate']('event');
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
});
