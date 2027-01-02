import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';
import { vi, describe, afterEach, beforeEach, it, expect } from 'vitest';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { FormField } from '../../../../../../../libs/common/src';
import { ListsService } from '@experiences/lists/services/lists-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from '../../../auth/auth-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import type { FormDetail } from '../services/forms-service';
import { FormsService } from '../services/forms-service';
import { CachedPageShownService } from '../../../routing/cached-page-shown.service';
import { FormsPageComponent } from './forms-page';

function field(key: string, overrides: Partial<FormField> = {}): FormField {
  return {
    key,
    label: key,
    type: 'text',
    on: true,
    required: false,
    ...overrides,
  } as FormField;
}

function formDetail(fields: FormField[]): FormDetail {
  return {
    id: 'form-1',
    name: 'June signup',
    description: null,
    redirect_url: null,
    status: 'draft',
    type: 'signup',
    form_type: 'standard',
    slug: 'june-signup',
    submit_label: null,
    thanks_title: null,
    thanks_body: null,
    send_confirmation: false,
    confirm_subject: null,
    confirm_body: null,
    notify_team_on: false,
    target_tags: [],
    target_lists: [],
    fields,
    preview_token: null,
    submission_count: 0,
    updated_at: new Date('2026-07-01T00:00:00Z'),
    created_at: new Date('2026-07-01T00:00:00Z'),
  };
}

describe('FormsPageComponent — field reorder', () => {
  let component: FormsPageComponent;
  let fixture: ComponentFixture<FormsPageComponent>;
  let mockFormsSvc: any;

  beforeEach(async () => {
    mockFormsSvc = {
      refreshCount: signal(0),
      getSubmissions: vi.fn(),
      listForms: vi.fn().mockResolvedValue([]),
      getById: vi.fn().mockResolvedValue(null),
      updateLive: vi.fn().mockImplementation((_id: string, patch: unknown): Promise<unknown> => Promise.resolve(patch)),
    };

    await TestBed.configureTestingModule({
      imports: [FormsPageComponent],
      providers: [
        { provide: FormsService, useValue: mockFormsSvc },
        { provide: ListsService, useValue: { getAllWithCounts: vi.fn().mockResolvedValue({ rows: [] }) } },
        {
          provide: SettingsService,
          useValue: { load: vi.fn().mockResolvedValue(undefined), getValue: vi.fn(), snapshotSignal: signal({}) },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ tenant_slug: 'acme' }) } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/forms' } },
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FormsPageComponent);
    component = fixture.componentInstance;
  });

  function seed(fields: FormField[]): void {
    const c = component as any;
    c.forms.set([formDetail(fields)]);
    c.selectedId.set('form-1');
  }

  it('leaves donation pages out, and sends their old addresses on to Donations', async () => {
    const signup = formDetail([]);
    const donation = { ...formDetail([]), id: 'form-2', name: 'Spring appeal', form_type: 'donation' } as FormDetail;
    mockFormsSvc.listForms.mockResolvedValue([signup, donation]);
    const navigate = TestBed.inject(Router).navigate as ReturnType<typeof vi.fn>;
    fixture.detectChanges();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    fixture.detectChanges();

    // Donation pages are listed in Donations, so the first form is the signup.
    expect(navigate).toHaveBeenCalledWith(['/forms', 'form-1'], { replaceUrl: true });
    const text = String((fixture.nativeElement as HTMLElement).textContent);
    expect(text).toContain('1 form');
    expect(text).toContain('June signup');
    expect(text).not.toContain('Spring appeal');

    // The old addresses go on to where the donation pages are now.
    navigate.mockClear();
    fixture.componentRef.setInput('formId', 'form-2');
    await (component as any).reconcileUrlWithLoadedForms((component as any).forms());
    expect(navigate).toHaveBeenCalledWith(['/donation-pages', 'form-2'], { replaceUrl: true });
    fixture.componentRef.setInput('show', 'donation-pages');
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/donations', 'pages'], { replaceUrl: true });
  });

  it('shows every answer under its question, and says when there are none', () => {
    const c = component as any;
    seed([
      field('email'),
      field('availability', { label: 'When can you help?', type: 'checks' }),
      field('yard_sign', { label: 'I’d like a yard sign', type: 'checkbox' }),
    ]);
    c.submissions.set([
      { id: '1', answers: { email: 'a@b.ca', old_question: 'Red', yard_sign: 'yes', availability: ['Mon', 'Tue'] } },
      { id: '2', answers: { email: 'c@d.ca', full_name: 'Jo Lee', availability: '' } },
    ]);

    const [first, second] = c.responseRows();
    expect(first.answers).toEqual([
      { question: 'When can you help?', text: 'Mon, Tue' },
      { question: 'I’d like a yard sign', text: 'Yes' },
      { question: 'Old question', text: 'Red' },
    ]);
    expect(second.answers).toEqual([]);
  });

  describe('on a narrow screen', () => {
    let widen: (event: { matches: boolean }) => void;
    const navigate = () => TestBed.inject(Router).navigate as ReturnType<typeof vi.fn>;
    const text = () => String((fixture.nativeElement as HTMLElement).textContent);
    const buttons = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));

    beforeEach(async () => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn().mockReturnValue({
          matches: false,
          addEventListener: (_type: string, listener: typeof widen) => (widen = listener),
          removeEventListener: vi.fn(),
        }),
      );
      mockFormsSvc.listForms.mockResolvedValue([
        formDetail([]),
        { ...formDetail([]), id: 'form-2', name: 'Issues survey' },
      ]);
      // The page made for the other tests has the wide layout.
      fixture.destroy();
      fixture = TestBed.createComponent(FormsPageComponent);
      fixture.detectChanges();
      await vi.waitFor(() => expect((fixture.componentInstance as any).forms()).toHaveLength(2));
      fixture.detectChanges();
    });

    afterEach(() => vi.unstubAllGlobals());

    it('shows the list first, and one form alone once it is tapped', () => {
      expect(navigate()).not.toHaveBeenCalled();
      expect(text()).toContain('Issues survey');
      expect(text()).not.toContain('Public link');

      buttons()
        .find((button) => button.textContent?.includes('Issues survey'))
        ?.click();
      expect(navigate()).toHaveBeenCalledWith(['/forms', 'form-2'], { replaceUrl: false });

      fixture.componentRef.setInput('formId', 'form-2');
      fixture.detectChanges();
      expect(text()).toContain('Public link');
      expect(text()).not.toContain('June signup');

      // Back at the list, the same form can be opened again.
      fixture.componentRef.setInput('formId', undefined);
      fixture.detectChanges();
      navigate().mockClear();
      buttons()
        .find((button) => button.textContent?.includes('Issues survey'))
        ?.click();
      expect(navigate()).toHaveBeenCalledTimes(1);
    });

    it('opens the first form once the window has room for it', async () => {
      widen({ matches: true });
      await vi.waitFor(() => expect(navigate()).toHaveBeenCalledWith(['/forms', 'form-1'], { replaceUrl: true }));
    });
  });

  it('moves a field and queues the reordered array to persist', async () => {
    seed([field('full_name'), field('email', { required: true }), field('mobile')]);

    // Drag "mobile" (index 2) to the top (index 0).
    (component as any).reorderField({ previousIndex: 2, currentIndex: 0 });

    // Optimistic local update is immediate.
    const optimistic = (component as any).selected().fields.map((f: FormField) => f.key);
    expect(optimistic).toEqual(['mobile', 'full_name', 'email']);

    // Flushing the debounced patch persists the same order through the existing update path.
    await (component as any).flushPatch();
    expect(mockFormsSvc.updateLive).toHaveBeenCalledTimes(1);
    const [, patch] = mockFormsSvc.updateLive.mock.calls[0];
    expect(patch.fields.map((f: FormField) => f.key)).toEqual(['mobile', 'full_name', 'email']);
  });

  it('lets the email field be reordered while keeping it on and required (invariant preserved)', () => {
    seed([field('full_name'), field('email', { required: true }), field('mobile')]);

    // Drag email (index 1) to the end (index 2).
    (component as any).reorderField({ previousIndex: 1, currentIndex: 2 });

    const fields: FormField[] = (component as any).selected().fields;
    expect(fields.map((f) => f.key)).toEqual(['full_name', 'mobile', 'email']);
    const email = fields.find((f) => f.key === 'email');
    expect(email?.on).toBe(true);
    expect(email?.required).toBe(true);
  });

  it('does not change any field on/required state when reordering (toggles unaffected)', () => {
    seed([
      field('full_name', { on: true, required: true }),
      field('email', { required: true }),
      field('mobile', { on: false, required: false }),
    ]);

    (component as any).reorderField({ previousIndex: 0, currentIndex: 2 });

    const byKey = new Map<string, FormField>((component as any).selected().fields.map((f: FormField) => [f.key, f]));
    expect(byKey.get('full_name')?.on).toBe(true);
    expect(byKey.get('full_name')?.required).toBe(true);
    expect(byKey.get('mobile')?.on).toBe(false);
    expect(byKey.get('mobile')?.required).toBe(false);
  });

  it('is a no-op when dropped in the same position', () => {
    seed([field('full_name'), field('email', { required: true }), field('mobile')]);

    (component as any).reorderField({ previousIndex: 1, currentIndex: 1 });

    expect((component as any).selected().fields.map((f: FormField) => f.key)).toEqual(['full_name', 'email', 'mobile']);
    expect(Object.keys((component as any).pendingPatch)).toHaveLength(0);
  });

  describe('the private preview link of a draft', () => {
    const confirm = () => TestBed.inject(ConfirmDialogService).confirm as ReturnType<typeof vi.fn>;
    const copied = vi.fn();
    const shared = (): FormDetail => ({
      ...formDetail([field('email', { required: true })]),
      preview_token: 'a-secret-word',
    });
    const panel = (): HTMLElement | null =>
      (fixture.nativeElement as HTMLElement).querySelector('[data-testid="private-link"]');

    beforeEach(() => {
      copied.mockReset().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
      mockFormsSvc.sharePreview = vi.fn().mockResolvedValue(shared());
      mockFormsSvc.stopPreview = vi.fn().mockResolvedValue(formDetail([field('email', { required: true })]));
      seed([field('email', { required: true })]);
    });

    it('is made on the first copy, and is the form’s own address with the word', async () => {
      await (component as any).copyPreviewLink();
      expect(mockFormsSvc.sharePreview.mock.calls).toEqual([['form-1']]);
      expect(copied).toHaveBeenCalledWith(
        expect.stringMatching(/^https:\/\/acme\.[a-z.]+\/f\/june-signup\?preview=a-secret-word$/),
      );

      await (component as any).copyPreviewLink();
      expect(mockFormsSvc.sharePreview).toHaveBeenCalledTimes(1);
      expect(copied).toHaveBeenCalledTimes(2);
    });

    it('is turned off only after a yes', async () => {
      (component as any).forms.set([shared()]);
      confirm().mockResolvedValueOnce(false).mockResolvedValue(true);
      await (component as any).stopPreviewLink();
      expect(mockFormsSvc.stopPreview).not.toHaveBeenCalled();

      await (component as any).stopPreviewLink();
      expect(mockFormsSvc.stopPreview.mock.calls).toEqual([['form-1']]);
      expect((component as any).selected().preview_token).toBeNull();
    });

    it('is offered for a draft only', async () => {
      const show = async (form: FormDetail): Promise<void> => {
        (component as any).forms.set([form]);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      };
      mockFormsSvc.listForms.mockResolvedValue([formDetail([field('email', { required: true })])]);
      fixture.detectChanges();
      await vi.waitFor(() => expect((component as any).loaded()).toBe(true));
      await show(formDetail([field('email', { required: true })]));
      expect(panel()?.textContent).toContain('Copy private preview link');
      expect(panel()?.textContent).not.toContain('Turn link off');

      await show(shared());
      expect(panel()?.textContent).toContain('Turn link off');

      await show({ ...shared(), status: 'published' });
      expect(panel()).toBeNull();
    });
  });

  describe('deleting a draft', () => {
    const confirm = () => TestBed.inject(ConfirmDialogService).confirm as ReturnType<typeof vi.fn>;
    const alerts = () => TestBed.inject(AlertService) as unknown as Record<string, ReturnType<typeof vi.fn>>;

    beforeEach(() => {
      mockFormsSvc.deleteDraft = vi.fn().mockResolvedValue(true);
      seed([field('email', { required: true })]);
    });

    it('deletes the open draft after a yes, and only then takes it off the page', async () => {
      confirm().mockResolvedValue(true);
      await (component as any).deleteDraft();
      expect(mockFormsSvc.deleteDraft.mock.calls).toEqual([['form-1']]);
      expect((component as any).forms()).toEqual([]);
      expect(alerts()['showSuccess']).toHaveBeenCalledWith('Deleted “June signup”.');
    });

    it('keeps it when the user says no, and when the server refuses', async () => {
      confirm().mockResolvedValueOnce(false).mockResolvedValue(true);
      await (component as any).deleteDraft();
      expect(mockFormsSvc.deleteDraft).not.toHaveBeenCalled();

      mockFormsSvc.deleteDraft.mockRejectedValue(new Error('A response has just arrived.'));
      await (component as any).deleteDraft();
      expect(alerts()['showError']).toHaveBeenCalledWith('A response has just arrived.');
      expect(alerts()['showSuccess']).not.toHaveBeenCalled();
      expect((component as any).forms()).toHaveLength(1);
    });

    it.each([
      ['has a response', { submission_count: 1 }],
      ['is published', { status: 'published' }],
    ])('does not even ask for a form that %s', async (_name, change) => {
      confirm().mockResolvedValue(true);
      (component as any).forms.update((forms: FormDetail[]) => forms.map((form) => ({ ...form, ...change })));
      await (component as any).deleteDraft();
      expect(confirm()).not.toHaveBeenCalled();
      expect(mockFormsSvc.deleteDraft).not.toHaveBeenCalled();
    });
  });

  it('creates one form on a double click, and keeps the typed name when the server refuses it', async () => {
    mockFormsSvc.createForm = vi.fn().mockRejectedValue(new Error('This name is in use.'));
    (component as any).newForm.name().value.set('June signup');
    await Promise.all([(component as any).createForm(), (component as any).createForm()]);

    expect(mockFormsSvc.createForm).toHaveBeenCalledTimes(1);
    expect(vi.mocked(TestBed.inject(AlertService).showError).mock.calls).toEqual([['This name is in use.']]);
    expect((component as any).newForm.name().value()).toBe('June signup');

    // The page can be used again after the refusal.
    await (component as any).createForm();
    expect(mockFormsSvc.createForm).toHaveBeenCalledTimes(2);
  });

  describe('shown again from the cache', () => {
    const email = field('email', { required: true });
    const other = { ...formDetail([email]), id: 'form-2', name: 'Other form' };

    async function openThenShowAgain(rows: FormDetail[]): Promise<void> {
      mockFormsSvc.listForms.mockResolvedValue(rows);
      TestBed.inject(CachedPageShownService).notify();
      fixture.detectChanges();
      await vi.waitFor(() => expect(mockFormsSvc.listForms).toHaveBeenCalledTimes(2));
      await fixture.whenStable();
    }

    it('shows forms added elsewhere and keeps the open form and its unsaved edit', async () => {
      mockFormsSvc.listForms.mockResolvedValue([formDetail([email])]);
      fixture.detectChanges();
      await fixture.whenStable();
      (component as any).selectedId.set('form-1');
      const navigate = TestBed.inject(Router).navigate as ReturnType<typeof vi.fn>;
      navigate.mockClear();
      (component as any).editName('Unsaved name');

      await openThenShowAgain([other, formDetail([email])]);

      expect((component as any).forms().map((f: FormDetail) => f.id)).toEqual(['form-2', 'form-1']);
      expect((component as any).selected().name).toBe('Unsaved name');
      expect(navigate).not.toHaveBeenCalled();
    });

    it('moves to another form and says so only when the open form is gone', async () => {
      mockFormsSvc.listForms.mockResolvedValue([formDetail([email])]);
      fixture.componentRef.setInput('formId', 'form-1');
      fixture.detectChanges();
      await fixture.whenStable();

      await openThenShowAgain([other]);

      const alerts = TestBed.inject(AlertService) as any;
      expect(alerts.showInfo).toHaveBeenCalledWith('That form no longer exists. Showing your forms instead.');
      expect((component as any).selectedId()).toBe('form-2');
    });

    // A04-13: a link from the activity feed can name a form of a campaign that is not selected.
    it.each([
      [
        'names the campaign of a form that belongs to another one',
        { id: 'form-9', campaign_id: '2' },
        'That form belongs to the campaign “Spring election”. Select that campaign to open it.',
      ],
      [
        'does not say that a form is gone when it cannot ask',
        null,
        'We couldn’t open that form. Showing your forms instead.',
      ],
    ])('%s', async (_what, stored, message) => {
      const context = TestBed.inject(CampaignContextService);
      vi.spyOn(context, 'campaigns').mockReturnValue([{ id: '2', name: 'Spring election' }] as never);
      if (stored) mockFormsSvc.getById.mockResolvedValue(stored);
      else mockFormsSvc.getById.mockRejectedValue(new Error('offline'));
      mockFormsSvc.listForms.mockResolvedValue([other]);
      fixture.componentRef.setInput('formId', 'form-9');
      fixture.detectChanges();
      await fixture.whenStable();

      const alerts = TestBed.inject(AlertService);
      await vi.waitFor(() => expect(alerts.showInfo).toHaveBeenCalledExactlyOnceWith(message));
      expect((component as any).selectedId()).toBe('form-2');
    });

    it('adds new responses without dropping the ones "Load more" added', async () => {
      const c = component as any;
      seed([email]);
      c.submissions.set([{ id: '3' }, { id: '2' }, { id: '1' }]);
      mockFormsSvc.getSubmissions.mockResolvedValue({ items: [{ id: '4' }, { id: '3' }], total: 6, nextCursor: 2 });

      await c.refreshSubmissions();

      expect(c.submissions().map((s: { id: string }) => s.id)).toEqual(['4', '3', '2', '1']);
      expect(c.submissionsCursor()).toBe(4);
      expect(c.submissionsTotal()).toBe(6);
    });
  });

  describe('live-edit patch targeting', () => {
    it('flushes a pending patch to the form it was queued for, never the newly selected form', () => {
      const formA = formDetail([field('email', { required: true })]);
      const formB = { ...formDetail([field('email', { required: true })]), id: 'form-2', name: 'Other form' };
      (component as any).forms.set([formA, formB]);
      (component as any).selectedId.set('form-1');

      // Queue a debounced edit on form-1, then switch to form-2 before the 400ms flush.
      (component as any).editName('Renamed A');
      (component as any).select('form-2');

      expect(mockFormsSvc.updateLive).toHaveBeenCalledTimes(1);
      expect(mockFormsSvc.updateLive).toHaveBeenCalledWith('form-1', { name: 'Renamed A' });
      expect(Object.keys((component as any).pendingPatch)).toHaveLength(0);
    });

    it('restores the un-flushed patch under the captured id and toasts when the flush fails', async () => {
      seed([field('email', { required: true })]);
      (component as any).editName('New name');
      mockFormsSvc.updateLive.mockRejectedValueOnce(new Error('network down'));

      await (component as any).flushPatch();

      const alerts = TestBed.inject(AlertService) as any;
      expect(alerts.showError).toHaveBeenCalled();
      expect((component as any).pendingPatch).toEqual({ name: 'New name' });
      expect((component as any).pendingPatchId).toBe('form-1');

      // The next flush retries the restored patch against the same form.
      await (component as any).flushPatch();
      expect(mockFormsSvc.updateLive).toHaveBeenLastCalledWith('form-1', { name: 'New name' });
    });

    it('saves the other edits when one value would be refused, and keeps that value on screen', async () => {
      seed([field('email', { required: true })]);
      mockFormsSvc.updateLive.mockImplementation((id: string, patch: object) =>
        Promise.resolve({ ...(component as any).selected(), redirect_url: null, id, ...patch }),
      );
      (component as any).editRedirect('not an address');
      (component as any).editName('New name');

      await (component as any).flushPatch();

      expect(mockFormsSvc.updateLive).toHaveBeenCalledExactlyOnceWith('form-1', { name: 'New name' });
      expect((TestBed.inject(AlertService) as any).showError).toHaveBeenCalledWith(
        'Enter a full redirect address, such as https://example.org/thanks',
      );
      expect((component as any).selected().redirect_url).toBe('not an address');
      expect((component as any).pendingPatch).toEqual({ redirect_url: 'not an address' });
    });
  });

  // UX-58. A pause while typing an address showed an error message.
  describe('checking a value when its field is left', () => {
    const page = () => fixture.nativeElement as HTMLElement;
    const alerts = () => TestBed.inject(AlertService) as any;

    async function openEditor(): Promise<HTMLInputElement> {
      mockFormsSvc.listForms.mockResolvedValue([formDetail([field('full_name'), field('email'), field('mobile')])]);
      mockFormsSvc.updateLive.mockImplementation((_id: string, patch: object) =>
        Promise.resolve({ ...(component as any).selected(), ...patch }),
      );
      fixture.componentRef.setInput('formId', 'form-1');
      fixture.componentRef.setInput('formMode', 'edit');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const input = page().querySelector<HTMLInputElement>('#form-edit-redirect');
      if (!input) throw new Error('The editor is not open');
      return input;
    }

    function type(input: HTMLInputElement, value: string): void {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    }

    const problem = () => page().querySelector('#form-edit-redirect-error')?.textContent ?? null;

    it('shows nothing while typing, and the message under the field on leaving it', async () => {
      const input = await openEditor();
      vi.useFakeTimers();
      try {
        type(input, 'example');
        await vi.advanceTimersByTimeAsync(1000);
        expect(alerts().showError).not.toHaveBeenCalled();
        expect(problem()).toBeNull();

        input.dispatchEvent(new Event('blur'));
        fixture.detectChanges();
        expect(problem()).toContain('Enter a full web address');
        expect(input.getAttribute('aria-describedby')).toContain('form-edit-redirect-error');

        // Another change is saved without the refused value, and without a message on top.
        (component as any).editDescription('About');
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockFormsSvc.updateLive).toHaveBeenCalledExactlyOnceWith('form-1', { description: 'About' });
        expect(alerts().showError).not.toHaveBeenCalled();

        type(input, 'https://example.org/thanks');
        expect(problem()).toBeNull();
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockFormsSvc.updateLive).toHaveBeenLastCalledWith('form-1', {
          redirect_url: 'https://example.org/thanks',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('accepts an empty address, and not an empty name', async () => {
      const input = await openEditor();
      input.dispatchEvent(new Event('blur'));
      const name = page().querySelector<HTMLInputElement>('#form-edit-name');
      if (!name) throw new Error('No name field');
      type(name, '');
      name.dispatchEvent(new Event('blur'));
      fixture.detectChanges();
      expect(problem()).toBeNull();
      expect(page().querySelector('#form-edit-name-error')?.textContent).toBe('Enter a name for this form.');
    });

    it('moves a field with its Move up button and saves the new order', async () => {
      await openEditor();
      page().querySelector<HTMLButtonElement>('button[aria-label="Move mobile up"]')?.click();
      await (component as any).flushPatch();
      const [, patch] = mockFormsSvc.updateLive.mock.calls[0];
      expect(patch.fields.map((f: FormField) => f.key)).toEqual(['full_name', 'mobile', 'email']);
    });
  });

  /** A server that stores what it is sent, and answers a save only when the test says so. */
  function slowServer(form: FormDetail) {
    let stored = form;
    const answers: { send: () => void; refuse: () => void }[] = [];
    mockFormsSvc.updateLive.mockImplementation(
      (_id: string, patch: { confirm_email_on?: boolean }) =>
        new Promise((resolve, reject) => {
          answers.push({
            send: () => {
              const { confirm_email_on, ...rest } = patch;
              stored = { ...stored, ...rest, send_confirmation: confirm_email_on ?? stored.send_confirmation };
              resolve(stored);
            },
            refuse: () => reject(new Error('network down')),
          });
        }),
    );
    mockFormsSvc.publish = vi.fn(() => Promise.resolve((stored = { ...stored, status: 'published' })));
    mockFormsSvc.listForms.mockImplementation(() => Promise.resolve([stored]));
    const settled = () => new Promise((done) => setTimeout(done, 0));
    return {
      stored: () => stored,
      answer: async (index: number) => {
        answers[index]?.send();
        await settled();
      },
      refuse: async (index: number) => {
        answers[index]?.refuse();
        await settled();
      },
    };
  }

  // F6:OUT-2, P1:FE-1. Two saves of one form could overlap, and the older answer undid the newer edit.
  describe('one save at a time', () => {
    const off = (key: string) => field(key, { on: false });
    const patches = () => mockFormsSvc.updateLive.mock.calls.map(([, patch]: [string, object]) => patch);

    it('waits for the answer, then sends the later edits together, and shows them all the time', async () => {
      const c = component as any;
      seed([field('email')]);
      const server = slowServer(c.selected());
      c.editName('First');
      void c.flushPatch();
      c.editName('Second');
      void c.flushPatch();
      c.editDescription('About');
      void c.flushPatch();
      expect(patches()).toEqual([{ name: 'First' }]);

      await server.answer(0);
      expect(c.selected()).toMatchObject({ name: 'Second', description: 'About' });
      expect(patches()).toEqual([{ name: 'First' }, { name: 'Second', description: 'About' }]);
      await server.answer(1);
      expect(server.stored()).toMatchObject({ name: 'Second', description: 'About' });
      expect(c.selected()).toMatchObject({ name: 'Second', description: 'About' });
    });

    it('keeps every field that was switched on one after the other', async () => {
      const c = component as any;
      seed([field('email'), off('a'), off('b'), off('c')]);
      const server = slowServer(c.selected());
      c.toggleField('a', true);
      void c.flushPatch();
      c.toggleField('b', true);
      void c.flushPatch();
      await server.answer(0);
      c.toggleField('c', true);
      void c.flushPatch();
      await server.answer(1);
      await server.answer(2);
      expect(
        server
          .stored()
          .fields.filter((f) => f.on)
          .map((f) => f.key),
      ).toEqual(['email', 'a', 'b', 'c']);
    });

    it('keeps the edits of both saves when the first one fails, the newer value on top', async () => {
      const c = component as any;
      seed([field('email')]);
      const server = slowServer(c.selected());
      c.editName('First');
      c.editDescription('About');
      void c.flushPatch();
      c.editName('Second');
      void c.flushPatch();
      await server.refuse(0);
      expect(c.pendingPatch).toEqual({ name: 'Second', description: 'About' });
      expect(c.selected()).toMatchObject({ name: 'Second', description: 'About' });
      void c.flushPatch();
      await server.answer(1);
      expect(server.stored()).toMatchObject({ name: 'Second', description: 'About' });
    });

    it('does not make another form wait', () => {
      const c = component as any;
      seed([field('email')]);
      c.forms.update((forms: FormDetail[]) => [...forms, { ...formDetail([field('email')]), id: 'form-2' }]);
      slowServer(c.selected());
      c.editName('First');
      void c.flushPatch();
      c.selectedId.set('form-2');
      c.editName('Other');
      void c.flushPatch();
      expect(mockFormsSvc.updateLive.mock.calls.map(([id]: [string]) => id)).toEqual(['form-1', 'form-2']);
    });
  });

  // F6:OUT-15. Publishing did not wait for the edits, and its answer put the old values on screen.
  describe('publishing right after an edit', () => {
    it('saves the edit first, and keeps it on screen', async () => {
      const c = component as any;
      seed([field('email')]);
      const server = slowServer(c.selected());
      c.editName('Being saved');
      void c.flushPatch();
      c.editName('New name');
      const published = c.publish();
      await server.answer(0);
      expect(mockFormsSvc.publish).not.toHaveBeenCalled();
      await server.answer(1);
      await published;
      expect(mockFormsSvc.publish).toHaveBeenCalledExactlyOnceWith('form-1');
      expect(c.selected()).toMatchObject({ name: 'New name', status: 'published' });
      expect(mockFormsSvc.updateLive).toHaveBeenCalledTimes(2);
    });

    it('is not done while an edit cannot be saved, and says why', async () => {
      const c = component as any;
      seed([field('email')]);
      slowServer(c.selected());
      c.editRedirect('not an address');
      await c.publish();
      expect(mockFormsSvc.publish).not.toHaveBeenCalled();
      expect((TestBed.inject(AlertService) as any).showError).toHaveBeenLastCalledWith(
        '“June signup” was not published, because your last change is not saved.',
      );
      expect(c.mutating()).toBe(false);
      expect(c.selected().redirect_url).toBe('not an address');
    });

    it('does not stop the archiving, which keeps the refused edit on screen', async () => {
      const c = component as any;
      seed([field('email')]);
      mockFormsSvc.archive = vi.fn(() => Promise.resolve({ ...formDetail([field('email')]), status: 'archived' }));
      c.editRedirect('not an address');
      await c.archiveForm();
      expect(mockFormsSvc.archive).toHaveBeenCalledTimes(1);
      expect(c.selected()).toMatchObject({ status: 'archived', redirect_url: 'not an address' });
    });
  });

  // F6:OUT-14. The edit is called confirm_email_on and the form that is shown calls it send_confirmation.
  it('shows the confirmation email as switched on at once, and keeps it while another save is answered', async () => {
    const c = component as any;
    seed([field('email')]);
    const server = slowServer(c.selected());
    c.editName('First');
    void c.flushPatch();
    c.toggleConfirmEmail(true);
    expect(c.selected().send_confirmation).toBe(true);
    await server.answer(0);
    expect(c.selected().send_confirmation).toBe(true);
    c.toggleConfirmEmail(false);
    expect(c.selected().send_confirmation).toBe(false);
  });

  // P1:FE-4. A list request without a limit returns the first 100.
  it('names a target list that is past the first 100', async () => {
    const all = Array.from({ length: 150 }, (_, i) => ({ id: String(i + 1), name: `List ${i + 1}` }));
    const answer = (options?: { startRow?: number; endRow?: number }) =>
      Promise.resolve({ rows: all.slice(options?.startRow ?? 0, options?.endRow ?? 100), count: all.length });
    const lists = TestBed.inject(ListsService) as unknown as {
      getAllWithCounts: ReturnType<typeof vi.fn<typeof answer>>;
    };
    lists.getAllWithCounts.mockImplementation(answer);
    await (component as any).loadLists();
    expect((component as any).listName('150')).toBe('List 150');
    expect((component as any).lists()).toHaveLength(150);
  });

  it('offers only the lists that responses can be added to, and still names the others', async () => {
    const lists = TestBed.inject(ListsService) as unknown as { getAllWithCounts: ReturnType<typeof vi.fn> };
    lists.getAllWithCounts.mockResolvedValue({
      rows: [
        { id: '1', name: 'Newsletter', object: 'people', is_dynamic: false },
        { id: '2', name: 'Recent donors', object: 'people', is_dynamic: true },
        { id: '3', name: 'Lawn sign homes', object: 'households', is_dynamic: false },
      ],
    });
    const c = component as any;
    await c.loadLists();
    expect(c.choosableLists().map((list: { name: string }) => list.name)).toEqual(['Newsletter']);
    expect(c.listName('2')).toBe('Recent donors');
  });

  // X1:FE-10. A browser chooses the first option by itself, so everyone was saved with that answer.
  it('starts a list of choices in the pasted HTML without an answer', () => {
    const c = component as any;
    const choice = (key: string, required: boolean) =>
      field(key, { type: 'select', options: ['Yes', 'No & never'], required });
    c.forms.set([{ ...formDetail([field('email'), choice('must', true), choice('may', false)]), status: 'published' }]);
    c.selectedId.set('form-1');
    const plain = c.embedCodes().find((embed: { label: string }) => embed.label === 'Plain HTML');
    const page = new DOMParser().parseFromString(plain.code, 'text/html');
    for (const name of ['must', 'may']) {
      const select = page.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
      expect(select?.value).toBe('');
      expect(select?.required).toBe(name === 'must');
      expect(Array.from(select?.options ?? []).map((o) => o.value)).toEqual(['', 'Yes', 'No & never']);
    }
  });

  it('puts the field that catches spam programs in the pasted HTML, hidden and empty', () => {
    const c = component as any;
    c.forms.set([{ ...formDetail([field('email')]), status: 'published' }]);
    c.selectedId.set('form-1');
    const plain = c.embedCodes().find((embed: { label: string }) => embed.label === 'Plain HTML');
    const page = new DOMParser().parseFromString(plain.code, 'text/html');
    const trap = page.querySelector<HTMLInputElement>('form input[name="_hp"]');
    expect(trap?.value).toBe('');
    expect(trap?.style.display).toBe('none');
    expect(trap?.tabIndex).toBe(-1);
  });

  it('offers a frame of the public page that fits itself to the form', () => {
    const c = component as any;
    c.forms.set([{ ...formDetail([field('email')]), status: 'published' }]);
    c.selectedId.set('form-1');
    const framed = c.embedCodes().find((embed: { label: string }) => embed.label === 'The form as it is');
    const page = new DOMParser().parseFromString(framed.code, 'text/html');
    expect(page.querySelector('iframe')?.getAttribute('src')).toBe(c.publicUrl());
    expect(page.querySelector('script')?.textContent).toContain('pplcrm:height');
  });

  // C5:FORMS-6. The names have to be the ones that a tag added on a person gets.
  it.each([
    [' Monthly  Donor ', 'monthly  donor'],
    ['Bénévole', 'bénévole'],
    ['متطوع', 'متطوع'],
    ['donor,', 'donor'],
    ['Q&A #1', 'q&a #1'],
  ])('applies the tag “%s” under the same name as on a person', (typed, name) => {
    const c = component as any;
    seed([field('email')]);
    c.addTag(typed);
    expect(c.pendingPatch).toEqual({ target_tags: [name] });
    c.addTag(typed.toUpperCase());
    expect(c.selected().target_tags).toEqual([name]);
  });

  it('adds no tag for a comma or spaces', () => {
    seed([field('email')]);
    for (const typed of ['', '  ', ',']) (component as any).addTag(typed);
    expect((component as any).pendingPatch).toEqual({});
  });

  it('names the New form page once, and asks for a name before it makes a draft', async () => {
    const page = fixture.nativeElement as HTMLElement;
    const press = (name: string) => {
      const button = Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.includes(name));
      if (!button) throw new Error(`No button “${name}”`);
      button.click();
      fixture.detectChanges();
    };
    mockFormsSvc.createForm = vi.fn().mockResolvedValue(formDetail([field('email')]));
    fixture.componentRef.setInput('formMode', 'new');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(Array.from(page.querySelectorAll('h1')).map((h) => h.textContent?.trim())).toEqual(['New form']);

    // The three that are not forms are links to their own module, not template cards.
    const elsewhere = Array.from(page.querySelectorAll('section[aria-labelledby="made-elsewhere"] a'));
    expect(elsewhere.map((a) => a.textContent?.trim())).toEqual([
      'Go to Donations →',
      'Go to Events →',
      'Go to Shifts →',
    ]);
    expect(page.querySelector('pc-form-render')).toBeNull();

    // Choosing a card only navigates; the address decides the step.
    press('Survey');
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/forms', 'new'], {
      queryParams: { template: 'survey' },
    });
    fixture.componentRef.setInput('template', 'survey');
    fixture.detectChanges();
    expect(page.querySelector('pc-form-render')?.textContent).toContain('Survey form');

    press('Create draft');
    expect(page.textContent).toContain('Give your form a name so that you can find it later.');
    expect(mockFormsSvc.createForm).not.toHaveBeenCalled();

    const name = page.querySelector<HTMLInputElement>('pc-input input');
    if (!name) throw new Error('No name field');
    name.value = ' Doorstep survey ';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    press('Create draft');
    expect(mockFormsSvc.createForm).toHaveBeenCalledWith({ name: 'Doorstep survey', type: 'survey' });
  });

  it('previews a survey with the issues the server would give the draft', async () => {
    const issues = { ...field('issues'), type: 'checks' as const, options: ['Transit', 'Housing'] };
    mockFormsSvc.templateFields = vi.fn().mockResolvedValue([field('email', { required: true }), issues]);
    fixture.componentRef.setInput('formMode', 'new');
    fixture.componentRef.setInput('template', 'survey');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(mockFormsSvc.templateFields).toHaveBeenCalledWith('survey');
    const preview = (fixture.nativeElement as HTMLElement).querySelector('pc-form-render')?.textContent ?? '';
    expect(preview).toContain('Transit');
    expect(preview).toContain('Housing');
  });

  it('keeps the trail when the editor closes', async () => {
    mockFormsSvc.listForms.mockResolvedValue([formDetail([field('email')])]);
    const trail = () =>
      TestBed.inject(BreadcrumbsService)
        .trail()
        ?.crumbs.map((crumb) => crumb.label);
    fixture.componentRef.setInput('formId', 'form-1');
    fixture.componentRef.setInput('formMode', 'edit');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(trail()).toEqual(['Forms', 'June signup', 'Edit']);

    fixture.componentRef.setInput('formMode', undefined);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(trail()).toEqual(['Forms', 'June signup']);
  });

  it('gives the link and the code only once the form is published', () => {
    const c = component as any;
    seed([field('email')]);
    expect(c.linkUnavailable()).toContain('Publish the form');
    expect(c.embedCodes()).toEqual([]);

    c.forms.update((forms: FormDetail[]) => forms.map((f) => ({ ...f, status: 'published' })));
    expect(c.linkUnavailable()).toBe('');
    expect(c.embedCodes()).toHaveLength(2);
  });

  // Item 311 of the browser test: the page shows the selected campaign only, and said "No forms yet".
  it('says that the selected campaign has no forms', async () => {
    const campaigns = TestBed.inject(CampaignContextService);
    vi.spyOn(campaigns, 'activeCampaign').mockReturnValue({ id: '2', name: 'Ward 4 2027' } as never);
    fixture.detectChanges();
    await vi.waitFor(() => expect((component as any).loaded()).toBe(true));
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No forms in “Ward 4 2027” yet.');
  });
});
