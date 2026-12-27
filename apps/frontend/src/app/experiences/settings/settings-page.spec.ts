import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { SettingsService } from './services/settings-service';
import { SETTINGS_SECTIONS } from './settings.config';
import { SettingsPage } from './settings-page';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ReauthService } from '../../auth/reauth/reauth.service';
import { AuthService } from '../../auth/auth-service';
import { UserService } from '../../services/user.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { BoundariesSettingsComponent } from './boundaries/boundaries-settings';
import { BoundariesService } from './boundaries/services/boundaries-service';
import { of } from 'rxjs';

describe('SettingsPage', () => {
  let component: SettingsPage;
  let fixture: ComponentFixture<SettingsPage>;
  let mockSettingsSvc: any;
  let mockAlertSvc: any;
  let mockAuthSvc: any;
  let mockUserService: any;
  let snapshotSignalValue: any;

  beforeEach(async () => {
    snapshotSignalValue = signal<Record<string, unknown>>({
      'organization.name': 'Acme Corp',
      'organization.contact_email': 'hello@acme.com',
      'organization.phone': '(555) 019-2834',
      'organization.address': '456 Oak Ave, Metropolis',
    });

    mockSettingsSvc = {
      snapshotSignal: snapshotSignalValue,
      load: vi.fn().mockResolvedValue(snapshotSignalValue()),
      getValue: vi.fn((key: string, fallback: any) => {
        const val = snapshotSignalValue()[key];
        return val === undefined ? fallback : val;
      }),
      upsert: vi.fn().mockImplementation(async (entries) => {
        const newSnapshot = { ...snapshotSignalValue() };
        for (const entry of entries) {
          newSnapshot[entry.key] = entry.value;
        }
        snapshotSignalValue.set(newSnapshot);
        return newSnapshot;
      }),
      snapshot: vi.fn(() => snapshotSignalValue()),
      pending: vi.fn(() => false),
    };

    // Opening the page reads the settings again; which of the two it calls is not what is tested here.
    mockSettingsSvc.refresh = mockSettingsSvc.load;

    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
      show: vi.fn(),
    };

    const mockAuthUser = {
      id: '123',
      email: 'john@example.com',
      first_name: 'John',
      last_name: 'Doe',
      notification_preferences: {
        mention_in_comment: true,
        mention_in_comment_in_app: true,
        task_assigned: true,
        task_assigned_in_app: true,
        task_due: true,
        task_due_in_app: true,
        person_assigned: true,
        person_assigned_in_app: true,
        export_ready: true,
        export_ready_in_app: true,
        import_summary: true,
        import_summary_in_app: true,
        companion_approval_sms: false,
      },
    };

    mockAuthSvc = {
      getCurrentUser: vi.fn().mockResolvedValue(mockAuthUser),
      getUserSignal: vi.fn().mockReturnValue(signal(null)),
    };

    mockUserService = {
      getProfileById: vi.fn().mockResolvedValue(mockAuthUser),
      updateUserProfile: vi.fn().mockResolvedValue(mockAuthUser),
    };

    const mockActivatedRoute = {
      queryParams: of({}),
      snapshot: {
        data: {
          mode: 'workspace',
        },
        queryParamMap: {
          get: vi.fn().mockReturnValue(null),
        },
      },
    };

    const mockRouter = {
      navigate: vi.fn().mockResolvedValue(true),
    };

    await TestBed.configureTestingModule({
      imports: [SettingsPage],
      providers: [
        { provide: SettingsService, useValue: mockSettingsSvc },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: Router, useValue: mockRouter },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: UserService, useValue: mockUserService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SettingsPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('should initialize and build section states', () => {
    expect(component).toBeTruthy();
    expect(component['hasLoaded']()).toBe(true);
    expect(component['sectionStates'].length).toBeGreaterThan(0);

    // Verify first section form is populated
    const orgSection = component['sectionStates'].find((s) => s.config.id === 'organization');
    expect(orgSection).toBeTruthy();
    expect(orgSection?.payload()['organization_name']).toBe('Acme Corp');
    expect(orgSection?.payload()['organization_contact_email']).toBe('hello@acme.com');
  });

  it('says when the settings could not load, and loads them on Try again', async () => {
    mockSettingsSvc.load.mockRejectedValueOnce(new Error('lost'));
    const failing = TestBed.createComponent(SettingsPage);
    failing.detectChanges();
    await failing.whenStable();
    failing.detectChanges();
    const page: HTMLElement = failing.nativeElement;
    expect(page.textContent).toContain('We couldn’t load your workspace settings.');
    expect(page.textContent).not.toContain('Loading your settings…');

    const retry = [...page.querySelectorAll('button')].find((b) => b.textContent?.includes('Try again'));
    retry?.click();
    await failing.whenStable();
    failing.detectChanges();
    expect(failing.componentInstance['hasLoaded']()).toBe(true);
    expect(page.textContent).not.toContain('We couldn’t load your workspace settings.');
  });

  it('should allow switching between sections', () => {
    expect(component['selectedSectionId']()).toBe('organization');

    const router = TestBed.inject(Router);
    component['selectSection']('notifications');
    // Query params are preserved so a go-live `?setup` hop between sections keeps its way back. Only
    // the campaign of a "Reconnect a mailbox" link goes.
    expect(router.navigate).toHaveBeenCalledWith(['/', 'workspace', 'notifications'], {
      queryParams: { campaign: null },
      queryParamsHandling: 'merge',
    });

    fixture.componentRef.setInput('section', 'notifications');
    fixture.detectChanges();

    expect(component['selectedSectionId']()).toBe('notifications');
    expect(component['isSelected']('notifications')).toBe(true);
    expect(component['isSelected']('organization')).toBe(false);
  });

  // /workspace (no section in the URL) is the section index. Below md the page renders it as a
  // list screen and hides the section content; at md and up it still opens on Organization, so
  // the desktop layout is unchanged from when the route redirected to /workspace/organization.
  it('treats a URL with no section as the index, and one with a section as not the index', () => {
    expect(component['isIndex']()).toBe(true);
    // The index still resolves to Organization, which is what the desktop sidebar layout shows.
    expect(component['selectedSectionId']()).toBe('organization');

    fixture.componentRef.setInput('section', 'billing');
    fixture.detectChanges();

    expect(component['isIndex']()).toBe(false);
  });

  it('navigates back to the section index preserving query params', () => {
    const router = TestBed.inject(Router);
    component['backToIndex']();
    expect(router.navigate).toHaveBeenCalledWith(['/', 'workspace'], { queryParamsHandling: 'preserve' });
  });

  it('should mark form as dirty when field value changes', () => {
    const orgSection = component['sectionStates'].find((s) => s.config.id === 'organization');
    expect(orgSection).toBeTruthy();
    expect(component['isSectionDirty'](orgSection!)).toBe(false);

    // Change a value via DOM element
    const input = fixture.nativeElement.querySelector('#organization_name input');
    expect(input).toBeTruthy();
    input.value = 'New Acme Name';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(component['isSectionDirty'](orgSection!)).toBe(true);
  });

  it('should validate email field and set invalid state', () => {
    const orgSection = component['sectionStates'].find((s) => s.config.id === 'organization');
    expect(orgSection).toBeTruthy();
    expect(orgSection!.form().invalid()).toBe(false);

    // Set invalid email via DOM
    const emailInput = fixture.nativeElement.querySelector('#organization_contact_email input');
    expect(emailInput).toBeTruthy();
    emailInput.value = 'invalid-email';
    emailInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(orgSection!.form().invalid()).toBe(true);
  });

  it('asks for the working hours in time fields, and refuses an empty one', async () => {
    snapshotSignalValue.set({ ...snapshotSignalValue(), 'sla.working_hours_start': '9:00' });
    fixture = TestBed.createComponent(SettingsPage);
    fixture.componentRef.setInput('section', 'sla');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const start: HTMLInputElement = fixture.nativeElement.querySelector('#sla_working_hours_start input');
    expect(start.type).toBe('time');
    // A time field shows nothing for "9:00".
    expect(start.value).toBe('09:00');
    expect(fixture.nativeElement.querySelector('#sla_working_hours_end input').value).toBe('17:00');

    start.value = '';
    start.dispatchEvent(new Event('input'));
    start.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(start.closest('pc-input')?.textContent).toContain('Enter a time.');
  });

  it('should reset section fields back to original settings', () => {
    const orgSection = component['sectionStates'].find((s) => s.config.id === 'organization');
    expect(orgSection).toBeTruthy();

    const input = fixture.nativeElement.querySelector('#organization_name input');
    input.value = 'Temporary Name';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component['isSectionDirty'](orgSection!)).toBe(true);

    component['resetSection'](orgSection!);
    fixture.detectChanges();

    expect(orgSection?.payload()['organization_name']).toBe('Acme Corp');
    expect(component['isSectionDirty'](orgSection!)).toBe(false);
  });

  it('should save modified fields via SettingsService.upsert', async () => {
    const orgSection = component['sectionStates'].find((s) => s.config.id === 'organization');
    expect(orgSection).toBeTruthy();

    const nameInput = fixture.nativeElement.querySelector('#organization_name input');
    nameInput.value = 'Acme Corp V2';
    nameInput.dispatchEvent(new Event('input'));

    const phoneInput = fixture.nativeElement.querySelector('#organization_phone input');
    phoneInput.value = '(555) 123-4567';
    phoneInput.dispatchEvent(new Event('input'));

    fixture.detectChanges();
    expect(component['isSectionDirty'](orgSection!)).toBe(true);

    await component['saveSection'](orgSection!);

    expect(mockSettingsSvc.upsert).toHaveBeenCalledWith([
      { key: 'organization.name', value: 'Acme Corp V2' },
      { key: 'organization.phone', value: '(555) 123-4567' },
    ]);
    expect(component['isSectionDirty'](orgSection!)).toBe(false);
    expect(snapshotSignalValue()['organization.name']).toBe('Acme Corp V2');
  });

  // F1:ADM-9
  it('keeps text typed while the section is saving, and saves it next', async () => {
    const orgSection = component['sectionStates'].find((s) => s.config.id === 'organization');
    if (!orgSection) throw new Error('No organization section.');
    const type = (id: string, value: string) => {
      const input: HTMLInputElement = fixture.nativeElement.querySelector(id);
      expect(input.disabled).toBe(false);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const store = mockSettingsSvc.upsert.getMockImplementation();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    mockSettingsSvc.upsert.mockImplementationOnce(async (entries: unknown) => {
      const stored = await store(entries);
      await held;
      return stored;
    });
    type('#organization_name input', 'New name');
    const saving = component['saveSection'](orgSection);
    type('#organization_name input', 'Newer name');
    type('#organization_phone input', '(555) 000-1111');
    await component['saveSection'](orgSection); // Enter in a field while the save is running
    expect(mockSettingsSvc.upsert).toHaveBeenCalledTimes(1);
    answer();
    await saving;
    fixture.detectChanges();

    expect(snapshotSignalValue()['organization.name']).toBe('New name');
    expect(orgSection.payload()['organization_name']).toBe('Newer name');
    expect(orgSection.payload()['organization_phone']).toBe('(555) 000-1111');
    expect(component['isSectionDirty'](orgSection)).toBe(true);

    await component['saveSection'](orgSection);
    expect(mockSettingsSvc.upsert).toHaveBeenLastCalledWith([
      { key: 'organization.name', value: 'Newer name' },
      { key: 'organization.phone', value: '(555) 000-1111' },
    ]);
    expect(component['isSectionDirty'](orgSection)).toBe(false);
  });

  describe('turning off the MFA requirement', () => {
    const MFA_KEY = 'access.mfa_required';
    const PROOF = { method: 'password' as const, password: 'a password' };

    const setMfa = (value: boolean) => {
      const section = component['sectionStates'].find((s) => s.config.fields.some((f) => f.key === MFA_KEY))!;
      const field = section.fields.find((f) => f.config.key === MFA_KEY)!;
      const state = section.form[field.controlName]();
      state.value.set(value);
      state.markAsDirty();
      return section;
    };
    const confirmed = () => vi.spyOn(TestBed.inject(ReauthService), 'confirm');

    it('asks for a password or passkey and sends it with the change', async () => {
      snapshotSignalValue.update((s: Record<string, unknown>) => ({ ...s, [MFA_KEY]: true }));
      const confirm = confirmed().mockImplementation((_prompt, action) => action(PROOF));
      await component['saveSection'](setMfa(false));
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ purpose: 'turn-off-workspace-two-factor' }),
        expect.any(Function),
      );
      expect(mockSettingsSvc.upsert).toHaveBeenCalledWith([{ key: MFA_KEY, value: false }], PROOF);
      expect(mockAlertSvc.showSuccess).toHaveBeenCalled();
    });

    it('saves nothing when the person closes the dialog, and keeps the edit', async () => {
      snapshotSignalValue.update((s: Record<string, unknown>) => ({ ...s, [MFA_KEY]: true }));
      confirmed().mockResolvedValue(null);
      const section = setMfa(false);
      await component['saveSection'](section);
      expect(mockSettingsSvc.upsert).not.toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
      expect(component['isSectionDirty'](section)).toBe(true);
      expect(component['savingSectionId']()).toBeNull();
    });

    it('asks for nothing when turning it on', async () => {
      const confirm = confirmed();
      await component['saveSection'](setMfa(true));
      expect(confirm).not.toHaveBeenCalled();
      expect(mockSettingsSvc.upsert).toHaveBeenCalledWith([{ key: MFA_KEY, value: true }]);
    });
  });

  it('no longer carries personal sections — those moved to the avatar-menu dialog', () => {
    // Notifications and passkeys are the dialog's job; appearance's two keys are tenant
    // defaults and moved into Workspace → Organization. A section here that renders nowhere
    // is exactly how the unreachable 'data' block happened.
    const ids = component['sectionStates'].map((state) => state.config.id);
    expect(ids).not.toContain('notifications');
    expect(ids).not.toContain('appearance');
    expect(component['visibleSections'].length).toBe(component['sectionStates'].length);
  });

  it('keeps the tenant appearance defaults on the Organization section', () => {
    const organization = component['sectionStates'].find((s) => s.config.id === 'organization');
    const keys = organization?.fields.map((f) => f.config.key) ?? [];
    expect(keys).toContain('appearance.theme');
    expect(keys).toContain('appearance.date_format');
    expect(keys).toContain('organization.timezone');
    expect(keys).toContain('organization.currency');
  });

  it('should initialize correctly under billing mode', async () => {
    const mockRoute = TestBed.inject(ActivatedRoute);
    mockRoute.snapshot.data = { mode: 'workspace' };

    const newFixture = TestBed.createComponent(SettingsPage);
    const newComponent = newFixture.componentInstance;
    newFixture.componentRef.setInput('section', 'billing');
    newFixture.detectChanges();
    await newFixture.whenStable();
    newFixture.detectChanges();

    expect(newComponent['currentMode']).toBe('workspace');
    expect(newComponent['selectedSectionId']()).toBe('billing');
  });

  /**
   * The From picker must offer exactly what the server will accept. Bulk mail needs DMARC
   * alignment, which is a property of the DOMAIN, so a verified single address on an unverified
   * domain is a reply-to and nothing more. Offering it as a From address would be offering a
   * choice that saves and then fails at send time.
   */
  describe('sending identity', () => {
    const withSnapshot = async (extra: Record<string, unknown>) => {
      snapshotSignalValue.set({ ...snapshotSignalValue(), ...extra });
      fixture.detectChanges();
      await fixture.whenStable();
    };

    it('offers only addresses on a verified domain as From addresses', async () => {
      await withSnapshot({
        'communications.verified_emails': ['news@vote-jane.org', 'someone@gmail.com'],
        'communications.verified_domains': [{ domain: 'vote-jane.org', status: 'verified' }],
      });

      expect(component['sendableFromAddresses']()).toEqual(['news@vote-jane.org']);
      // ...and names the one it left out, rather than silently dropping it.
      expect(component['unusableFromAddresses']()).toEqual(['someone@gmail.com']);
    });

    it('treats a pending domain as not verified', async () => {
      await withSnapshot({
        'communications.verified_emails': ['news@vote-jane.org'],
        'communications.verified_domains': [{ domain: 'vote-jane.org', status: 'pending' }],
      });

      expect(component['sendableFromAddresses']()).toEqual([]);
    });

    it('surfaces the platform address when the server supplies one', async () => {
      await withSnapshot({ 'communications.platform_from_email': 'riverside@send.pplcrm.com' });

      expect(component['platformFromEmail']()).toBe('riverside@send.pplcrm.com');

      const comms = component['sectionStates'].find((s: any) => s.config.id === 'communications');
      const fromField = comms.config.fields.find((f: any) => f.key === 'communications.default_from_email');
      expect(fromField.options.some((o: any) => o.value === 'riverside@send.pplcrm.com')).toBe(true);
    });

    it('offers no platform address when the feature is off', async () => {
      await withSnapshot({ 'communications.platform_from_email': null });
      expect(component['platformFromEmail']()).toBeNull();
    });

    // The send guard refuses this combination; the page has to say so at the point of choice.
    it('flags a missing reply-to only while the platform address is selected', async () => {
      const platform = 'riverside@send.pplcrm.com';
      const warning = "your newsletters won't send";
      const pageText = () => String(fixture.nativeElement.textContent).replace(/\s+/g, ' ');
      fixture.componentRef.setInput('section', 'communications');
      await withSnapshot({
        'communications.platform_from_email': platform,
        'communications.verified_emails': ['news@vote-jane.org', 'office@x.org'],
        'communications.verified_domains': [{ domain: 'vote-jane.org', status: 'verified' }],
        'communications.default_from_email': platform,
      });
      const comms: any = component['sectionStates'].find((s: any) => s.config.id === 'communications');
      const choose = (control: string, value: string) => {
        comms.form[control]().value.set(value);
        comms.form[control]().markAsDirty();
        fixture.detectChanges();
      };
      fixture.detectChanges();
      expect(pageText()).toContain(warning);

      choose('communications_reply_to', 'office@x.org');
      expect(pageText()).not.toContain(warning);
      expect(pageText()).toContain('replies go to office@x.org');

      // Sending from your own domain carries its own identity, so no reply-to is required.
      choose('communications_reply_to', '');
      expect(pageText()).toContain(warning);
      choose('communications_default_from_email', 'news@vote-jane.org');
      expect(pageText()).not.toContain(warning);
    });

    // frontend-a-2: the picker offered the pplCRM address but the validator refused it, which
    // disabled Save for the whole section.
    it('can save a reply-to while the pplCRM address is the From address', async () => {
      const platform = 'riverside@send.pplcrm.com';
      fixture.componentRef.setInput('section', 'communications');
      await withSnapshot({
        'communications.platform_from_email': platform,
        'communications.verified_emails': ['office@x.org'],
        'communications.default_from_email': platform,
      });
      const comms: any = component['sectionStates'].find((s: any) => s.config.id === 'communications');
      const fromControl = comms.form.communications_default_from_email;
      const replyControl = comms.form.communications_reply_to;
      expect(fromControl().value()).toBe(platform);

      replyControl().value.set('office@x.org');
      replyControl().markAsDirty();
      fixture.detectChanges();

      expect(fromControl().invalid()).toBe(false);
      const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
      const save = buttons.find((b) => b.textContent?.includes('Save settings'));
      expect(save?.disabled).toBe(false);
      save?.click();
      await fixture.whenStable();
      expect(mockSettingsSvc.upsert).toHaveBeenCalledExactlyOnceWith([
        { key: 'communications.reply_to', value: 'office@x.org' },
      ]);

      // The server refuses the pplCRM address as a reply-to, so the page must too.
      replyControl().value.set(platform);
      expect(replyControl().invalid()).toBe(true);
    });

    // frontend-a-7: on a browser reload the stored values arrive before the picker options were
    // built, so both pickers showed "not set".
    it('shows the stored From and Reply-to addresses after a cold load', async () => {
      const stored = {
        'communications.verified_emails': ['news@vote-jane.org', 'office@x.org'],
        'communications.verified_domains': [{ domain: 'vote-jane.org', status: 'verified' }],
        'communications.default_from_email': 'news@vote-jane.org',
        'communications.reply_to': 'office@x.org',
      };
      // The section list is shared by every instance of the page. A browser reload starts it empty.
      for (const field of SETTINGS_SECTIONS.find((s) => s.id === 'communications')?.fields ?? []) {
        if (field.type === 'select') field.options = [];
      }
      snapshotSignalValue.set({});
      mockSettingsSvc.load.mockImplementation(async () => {
        await Promise.resolve();
        snapshotSignalValue.set(stored);
        return stored;
      });
      const cold = TestBed.createComponent(SettingsPage);
      cold.componentRef.setInput('section', 'communications');
      cold.detectChanges();
      await vi.waitFor(() => expect(cold.componentInstance['hasLoaded']()).toBe(true));
      cold.detectChanges();

      const comms: any = cold.componentInstance['sectionStates'].find((s: any) => s.config.id === 'communications');
      expect(comms.payload().communications_default_from_email).toBe('news@vote-jane.org');
      expect(comms.payload().communications_reply_to).toBe('office@x.org');
      expect(comms.form().dirty()).toBe(false);
      const page: HTMLElement = cold.nativeElement;
      expect(page.querySelector<HTMLSelectElement>('#communications_default_from_email select')?.value).toBe(
        'news@vote-jane.org',
      );
      expect(page.querySelector<HTMLSelectElement>('#communications_reply_to select')?.value).toBe('office@x.org');
    });
  });

  // The form library reads a date or time field again when it first appears, and marks it as edited.
  describe('an area drawn on a boundary map that has no name yet', () => {
    let boundaries: BoundariesSettingsComponent;
    let confirm: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      const service = TestBed.inject(BoundariesService);
      vi.spyOn(service, 'listSets').mockResolvedValue([]);
      confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm');
      fixture.componentRef.setInput('section', 'boundaries');
      fixture.detectChanges();
      boundaries = fixture.debugElement.query(By.directive(BoundariesSettingsComponent)).componentInstance;
      boundaries['state'].pendingPath.set([{ lat: 45.4, lng: -75.7 }]);
    });

    it('is asked about before the page is left, and is kept when the person stays', async () => {
      confirm.mockResolvedValue(false);
      await expect(component.canDeactivate()).resolves.toBe(false);
      expect(confirm).toHaveBeenCalledOnce();
      expect(boundaries.hasUnsavedChanges()).toBe(true);
    });

    it('is dropped once the person agrees, so that the next question is not about it', async () => {
      confirm.mockResolvedValue(true);
      await expect(component.canDeactivate()).resolves.toBe(true);
      expect(boundaries.hasUnsavedChanges()).toBe(false);
      await expect(component.canDeactivate()).resolves.toBe(true);
      expect(confirm).toHaveBeenCalledOnce();
    });

    it('is asked about before the tab closes', () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
  });

  describe('Service levels, which has time fields', () => {
    const start = (): HTMLInputElement => fixture.nativeElement.querySelector('#sla_working_hours_start input');
    const isUnsaved = (): boolean => component['isSectionDirty'](sla());
    const sla = () => component['sectionStates'].find((s) => s.config.id === 'sla')!;

    /** What the browser does when the field is shown for the first time, and when it becomes readable or not. */
    function validityAnimation(name: 'ng-valid' | 'ng-invalid'): void {
      const event = new Event('animationstart');
      Object.defineProperty(event, 'animationName', { value: name });
      start().dispatchEvent(event);
      fixture.detectChanges();
    }

    function type(value: string): void {
      start().value = value;
      start().dispatchEvent(new Event('input'));
      fixture.detectChanges();
    }

    beforeEach(() => {
      fixture.componentRef.setInput('section', 'sla');
      fixture.detectChanges();
      validityAnimation('ng-valid');
    });

    it('opens without unsaved changes, and can be left without a question', async () => {
      expect(isUnsaved()).toBe(false);
      await expect(component.canDeactivate()).resolves.toBe(true);
    });

    it('takes over a value stored later, as for any field that was not edited', () => {
      snapshotSignalValue.set({ 'sla.working_hours_start': '08:00' });
      fixture.detectChanges();
      expect(start().value).toBe('08:00');
      expect(isUnsaved()).toBe(false);
    });

    it('counts a new time as unsaved and saves only that', async () => {
      type('08:30');
      expect(isUnsaved()).toBe(true);
      await component['saveSection'](sla());
      expect(mockSettingsSvc.upsert.mock.calls[0][0]).toEqual([{ key: 'sla.working_hours_start', value: '08:30' }]);
      expect(isUnsaved()).toBe(false);
    });

    it('counts a time that cannot be read as unsaved, and does not save it', async () => {
      Object.defineProperty(start(), 'validity', { value: { badInput: true }, configurable: true });
      start().value = '';
      validityAnimation('ng-invalid');
      expect(isUnsaved()).toBe(true);
      await component['saveSection'](sla());
      expect(mockSettingsSvc.upsert).not.toHaveBeenCalled();
    });
  });
});
