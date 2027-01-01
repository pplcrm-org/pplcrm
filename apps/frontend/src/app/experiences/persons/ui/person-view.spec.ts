import { PAID, provideCustomFields, RENEWAL, setCustomFields, SHIRT } from '@frontend/testing/custom-fields';
import { DONATION_RECEIPT_STATE_LABELS } from '@common';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { PersonView } from './person-view';
import { UserService } from '../../../services/user.service';
import { CompaniesService } from '../../companies/services/companies-service';
import { PersonsService } from '../services/persons-service';
import { HouseholdsService } from '../../households/services/households-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { dateKeyInDays, dueDateKey } from '@experiences/tasks/services/task-due-date';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { DonationsService } from '../../../services/api/donations-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { AuthService } from '../../../auth/auth-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { signal } from '@angular/core';
import { writeControls } from '../../../testing/write-controls';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

const canWrite = signal(true);
const QUIET = { skipErrorHandler: true };

describe('PersonView', () => {
  let component: PersonView;
  let fixture: ComponentFixture<PersonView>;

  let mockAlertSvc: any;
  let mockUserService: any;
  let mockHouseholdsSvc: any;
  let mockPersonsSvc: any;
  let mockVolunteerSvc: any;
  let mockRoute: any;
  let mockRouter: any;
  let mockActivitySvc: any;
  let mockDonationsSvc: any;
  let tasks: Record<'getForPerson' | 'add' | 'update' | 'triggerRefresh', ReturnType<typeof vi.fn>>;
  let mockTagsSvc: any;
  let mockCampaignContext: any;
  let mockDeliveriesSvc: any;

  const companies = { getById: vi.fn() };

  beforeEach(async () => {
    companies.getById.mockReset().mockResolvedValue({ id: 'c1', name: 'Acme Corp' });
    canWrite.set(true);
    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      showInfo: vi.fn(),
    };

    mockUserService = {
      getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Admin' }]),
    };

    mockHouseholdsSvc = {
      getById: vi.fn().mockResolvedValue({ street_num: '123', street1: 'Main St', city: 'City', state: 'NY' }),
    };

    mockActivitySvc = {
      getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }),
    };

    mockDonationsSvc = {
      getStats: vi.fn().mockResolvedValue({ cumulativeAmount: 100, limitAmount: 500, remainingAmount: 400 }),
      getHistory: vi.fn().mockResolvedValue([{ id: 'd1', amount: 50 }]),
      getPersonPledges: vi.fn().mockResolvedValue([]),
      getPortalLinkStatus: vi
        .fn()
        .mockResolvedValue({ live_count: 0, last_created_at: null, last_used_at: null, expires_at: null }),
    };

    tasks = {
      getForPerson: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      add: vi.fn().mockResolvedValue({ id: 't1' }),
      update: vi.fn().mockResolvedValue({}),
      triggerRefresh: vi.fn(),
    };

    mockTagsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      refreshCount: signal(0),
    };

    mockCampaignContext = {
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      activeCampaignId: () => 'c1',
      activeCampaign: () => ({ id: 'c1', name: 'Office' }),
      isArchivedContext: () => false,
      // Jurisdiction vocabulary resolved from the active campaign's declared office. Components
      // read these to name electoral areas in the campaign's own word.
      seatLabel: () => 'Ward',
      seatLabelPlural: () => 'Wards',
      subdivisionLabel: () => 'Poll',
      subdivisionLabelPlural: () => 'Polls',
    };

    mockDeliveriesSvc = {
      getSignStatus: vi.fn().mockResolvedValue({ request: null, open_in_other_campaign: null }),
      add: vi.fn().mockResolvedValue({ id: 'dr1' }),
      setStatus: vi.fn().mockResolvedValue({ updated: 1 }),
    };

    mockPersonsSvc = {
      getById: vi.fn().mockResolvedValue({
        id: 'p1',
        first_name: 'John',
        middle_names: 'A',
        last_name: 'Doe',
        company_id: 'c1',
        linkedin: 'https://linkedin.com/in/johndoe',
      }),
      getTags: vi.fn().mockImplementation((id, type) => {
        if (type === 'tag') return Promise.resolve(['volunteer', 'donor']);
        return Promise.resolve(['environment']);
      }),
      getActivity: vi.fn().mockResolvedValue({
        emails: [{ id: 'e1', subject: 'Hello', from_email: 'john@example.com', to_email: 'admin@pplcrm.com' }],
        newsletters: [{ id: 'ne1', event_type: 'open', newsletter_subject: 'Newsletter #1' }],
      }),
    };

    mockVolunteerSvc = {
      getVolunteerStats: vi.fn().mockResolvedValue({ shifts_count: 5, total_hours: 15.5 }),
      getHistoryForPerson: vi.fn().mockResolvedValue([{ id: 's1', event_name: 'Cleanup', status: 'attended' }]),
    };

    mockRoute = {
      ...NO_ADDRESS_PARAMS,
      snapshot: {
        paramMap: {
          get: vi.fn((key: string) => (key === 'id' ? 'p1' : null)),
        },
        queryParams: {},
      },
    };

    // Mock clipboard
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });

    await TestBed.configureTestingModule({
      imports: [PersonView],
      providers: [
        provideCustomFields(),
        provideRouter([]),
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: UserService, useValue: mockUserService },
        { provide: HouseholdsService, useValue: mockHouseholdsSvc },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: CompaniesService, useValue: companies },
        { provide: VolunteerService, useValue: mockVolunteerSvc },
        { provide: ActivatedRoute, useValue: mockRoute },
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: DonationsService, useValue: mockDonationsSvc },
        { provide: TagsService, useValue: mockTagsSvc },
        { provide: CampaignContextService, useValue: mockCampaignContext },
        { provide: DeliveriesRequestsService, useValue: mockDeliveriesSvc },
        // The donor-portal panel on the Donations tab reads the demo-mode flag off the auth user.
        { provide: AuthService, useValue: { getUserSignal: () => signal(null), getUser: () => ({ id: '7' }) } },
        { provide: TasksService, useValue: tasks },
      ],
    }).compileComponents();

    mockRouter = TestBed.inject(Router);
    vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true as any);

    fixture = TestBed.createComponent(PersonView);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'p1');
    fixture.detectChanges();
  });

  /**
   * Waits until loadAllData has finished: the person landed (which also starts the sections
   * load, setting sectionsLoading) and every section has been applied (sectionsLoading false).
   */
  async function personLoaded(): Promise<void> {
    await vi.waitFor(() => expect(component['person']()).not.toBeNull());
    await vi.waitFor(() => expect(component['sectionsLoading']()).toBe(false));
  }

  it('shows the custom fields that have a value, and no section when none has', async () => {
    await personLoaded();
    const section = (): string | undefined => {
      fixture.detectChanges();
      return [...(fixture.nativeElement as HTMLElement).querySelectorAll('pc-section')]
        .find((s) => s.querySelector('h2')?.textContent?.includes('Custom fields'))
        ?.textContent?.replace(/\s+/g, ' ')
        .trim();
    };
    setCustomFields([RENEWAL, PAID, SHIRT]);
    expect(section()).toBeUndefined();

    component['person'].update((p) => (p ? { ...p, custom_fields: { '8': '2027-05-31', '10': false } } : p));
    expect(section()).toBe('Custom fieldsRenewal May 31, 2027 Paid No');
  });

  describe('vCard export', () => {
    let saved: Blob[];

    beforeEach(async () => {
      saved = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      URL.createObjectURL = vi.fn((blob: Blob) => {
        saved.push(blob);
        return 'blob:card';
      });
      URL.revokeObjectURL = vi.fn();
      await personLoaded();
    });

    it('names the company, which the person record holds only as an id', async () => {
      await component['exportVCard']();

      expect(companies.getById).toHaveBeenCalledWith('c1', { skipErrorHandler: true });
      expect(saved).toHaveLength(1);
      expect(await saved[0]?.text()).toContain('ORG:Acme Corp');
    });

    it('saves no file without the company when the company cannot be read', async () => {
      companies.getById.mockRejectedValue(new Error('network'));

      await component['exportVCard']();

      expect(saved).toHaveLength(0);
      expect(mockAlertSvc.showError).toHaveBeenCalled();
    });
  });

  describe('a section that did not load', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const failed = (): string[] =>
      [...page().querySelectorAll('pc-load-failed span')].map((s) => s.textContent?.trim() ?? '');
    const tab = (id: string) => component['personTabs']().find((t) => t.id === id);

    beforeEach(async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await personLoaded();
    });

    async function openNext(): Promise<void> {
      mockPersonsSvc.getById.mockResolvedValue({ id: 'p2', first_name: 'Ann', last_name: 'Lee' });
      fixture.componentRef.setInput('id', 'p2');
      fixture.detectChanges();
      await vi.waitFor(() => expect(component['recordId']()).toBe('p2'));
      await personLoaded();
      fixture.detectChanges();
    }

    it('says so instead of "No donations yet", keeps the donor label, and loads only that section again', async () => {
      mockDonationsSvc.getHistory.mockRejectedValueOnce(new Error('down'));
      await openNext();
      component['tabs'].open('donations');
      fixture.detectChanges();

      expect(failed()).toContain('We couldn’t load donations.');
      expect(page().textContent).not.toContain('No donations yet');
      expect(page().textContent).not.toContain('Total given');
      expect(tab('donations')?.badge).toBeUndefined();
      // The yearly total, which did load, shows that this person has given.
      expect(component['statusChip']()).toBe('Donor');

      const readsOfTags = mockPersonsSvc.getTags.mock.calls.length;
      const readsOfGifts = mockDonationsSvc.getHistory.mock.calls.length;
      page().querySelector<HTMLButtonElement>('pc-tab-panel#donations pc-load-failed button')?.click();
      await vi.waitFor(() => expect(tab('donations')?.badge).toBe(1));
      fixture.detectChanges();
      expect(failed()).toEqual([]);
      expect(mockDonationsSvc.getHistory).toHaveBeenCalledTimes(readsOfGifts + 1);
      expect(mockPersonsSvc.getTags).toHaveBeenCalledTimes(readsOfTags);
    });

    it('does not guess whether the person is a donor when nothing about gifts loaded', async () => {
      mockDonationsSvc.getHistory.mockRejectedValueOnce(new Error('down'));
      mockDonationsSvc.getStats.mockRejectedValueOnce(new Error('down'));
      await openNext();
      expect(component['statusChip']()).toBe('Donor status unknown');
    });

    it('says it for every other section, and none of them claims to be empty', async () => {
      const down = new Error('down');
      mockPersonsSvc.getTags.mockRejectedValue(down);
      mockPersonsSvc.getActivity.mockRejectedValue(down);
      mockVolunteerSvc.getHistoryForPerson.mockRejectedValue(down);
      tasks.getForPerson.mockRejectedValue(down);
      await openNext();
      const said = new Set<string>();
      for (const id of ['tasks', 'emails', 'volunteer']) {
        component['tabs'].open(id);
        fixture.detectChanges();
        expect(tab(id)?.badge).toBeUndefined();
        expect(page().textContent).not.toMatch(/No shifts yet|No email with this person yet|No tags yet/);
        failed().forEach((text) => said.add(text));
      }
      expect([...said]).toEqual(
        expect.arrayContaining(
          ['tags', 'issues of interest', 'tasks', 'emails', 'shifts'].map((what) => `We couldn’t load ${what}.`),
        ),
      );
    });

    it('does not say that the person has no address when the household did not load', async () => {
      mockPersonsSvc.getById.mockResolvedValue({ id: 'p2', first_name: 'Ann', household_id: 'h1' });
      mockHouseholdsSvc.getById.mockRejectedValue(new Error('down'));
      fixture.componentRef.setInput('id', 'p2');
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(failed()).toContain('We couldn’t load the address.');
      });
      expect(page().textContent).not.toContain('No Address Assigned');
    });
  });

  describe('tasks', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const button = (text: string): HTMLButtonElement =>
      [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;
    const taskTab = () => component['personTabs']().find((t) => t.id === 'tasks');
    const row = (id: string, status = 'todo') => ({ id, name: `Task ${id}`, status, assigned_to: 'u1' });

    // The work plan's test for this feature: a follow-up for tomorrow, from the person, in three clicks.
    it('creates a task due tomorrow in three clicks and lists it on the page', async () => {
      stubDialogMethods();
      await personLoaded();
      await fixture.whenStable();
      expect(taskTab()?.badge).toBeUndefined();
      tasks.getForPerson.mockResolvedValue({ rows: [row('t1')], count: 1 });

      button('New task').click();
      await fixture.whenStable();
      button('Tomorrow').click();
      button('Create task').click();
      await fixture.whenStable();

      const added = tasks.add.mock.calls[0]?.[0];
      expect(added).toMatchObject({ name: 'Follow up with John A Doe', person_id: 'p1', assigned_to: '7' });
      expect(dueDateKey(added.due_at)).toBe(dateKeyInDays(1));
      await vi.waitFor(() => expect(taskTab()?.badge).toBe(1));
      expect(component['tabs'].tab()).toBe('tasks');
      await fixture.whenStable();
      expect(page().querySelector('a[href="/tasks/t1"]')?.textContent).toContain('Task t1');
    });

    it('counts the open tasks, and reads them again after one is finished', async () => {
      tasks.getForPerson.mockResolvedValue({ rows: [row('1'), row('2', 'done')], count: 2 });
      await component['reloadTasks']();
      expect(tasks.getForPerson).toHaveBeenLastCalledWith('p1');
      component['tabs'].open('tasks');
      await fixture.whenStable();
      expect(taskTab()?.badge).toBe(1);

      tasks.getForPerson.mockResolvedValue({ rows: [row('1', 'done'), row('2', 'done')], count: 2 });
      page().querySelector<HTMLButtonElement>('button[aria-label="Mark as done: Task 1"]')!.click();
      await fixture.whenStable();
      expect(tasks.update).toHaveBeenCalledExactlyOnceWith('1', { status: 'done' });
      await vi.waitFor(() => expect(taskTab()?.badge).toBeUndefined());
    });
  });

  it('should load all details and activities on init', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['id']()).toBe('p1');
    // F5:REC-15: the page reports a failure itself, and only while this record is still wanted.
    expect(mockPersonsSvc.getById).toHaveBeenCalledWith('p1', { skipErrorHandler: true });
    expect(mockPersonsSvc.getTags).toHaveBeenCalledWith('p1', 'tag', QUIET);
    expect(mockPersonsSvc.getTags).toHaveBeenCalledWith('p1', 'issue', QUIET);
    expect(mockPersonsSvc.getActivity).toHaveBeenCalledWith('p1', QUIET);
    expect(mockVolunteerSvc.getHistoryForPerson).toHaveBeenCalledWith('p1', QUIET);

    expect(component['fullName']()).toBe('John A Doe');
    expect(component['tags']()).toContain('volunteer');
    expect(component['issues']()).toContain('environment');
    expect(component['activityData']().emails).toHaveLength(1);
    expect(component['activityData']().newsletters).toHaveLength(1);
  });

  it('moves the badge beside the name when the standing of this person is saved', async () => {
    await fixture.whenStable();
    component['onStandingSaved']({ personId: 'someone-else', change: { do_not_contact: true } });
    expect(component['avatarStatus']()).not.toBe('do-not-contact');

    component['onStandingSaved']({ personId: 'p1', change: { do_not_contact: true } });
    expect(component['avatarStatus']()).toBe('do-not-contact');
  });

  describe('tags and issues', () => {
    const field = (name: string): HTMLInputElement | null =>
      (fixture.nativeElement as HTMLElement).querySelector(`input[aria-label="${name}"]`);
    const add = async (name: string, value: string): Promise<void> => {
      const input = field(name)!;
      input.value = value;
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
      await fixture.whenStable();
    };

    beforeEach(async () => {
      mockPersonsSvc.attachTag = vi.fn().mockResolvedValue({});
      mockPersonsSvc.detachTag = vi.fn().mockResolvedValue({});
      mockPersonsSvc.triggerRefresh = vi.fn();
      await personLoaded();
      await fixture.whenStable();
    });

    it('stores a tag and an issue typed on the page', async () => {
      await add('Add a tag', 'Board');
      await add('Add an issue', 'Housing');

      expect(mockPersonsSvc.attachTag.mock.calls).toEqual([
        ['p1', 'board', 'tag'],
        ['p1', 'housing', 'issue'],
      ]);
      expect(component['tags']()).toContain('board');
      expect(component['issues']()).toContain('housing');
    });

    it('takes a tag back off when it could not be stored, and says so', async () => {
      mockPersonsSvc.attachTag.mockRejectedValue(new Error('refused'));

      await add('Add a tag', 'Board');

      await vi.waitFor(() => expect(component['tags']()).toEqual(['volunteer', 'donor']));
      expect(mockAlertSvc.showError).toHaveBeenCalledWith('refused');
    });

    it('shows a Viewer the names without a field', async () => {
      canWrite.set(false);
      await fixture.whenStable();

      expect(field('Add a tag')).toBeNull();
      expect((fixture.nativeElement as HTMLElement).textContent?.toLowerCase()).toContain('environment');
    });
  });

  describe('links on the Volunteer tab', () => {
    async function volunteerTabLinks(): Promise<(string | null)[]> {
      await personLoaded();
      component['tabs'].open('volunteer');
      fixture.detectChanges();
      const links = (fixture.nativeElement as HTMLElement).querySelectorAll('pc-tab-panel#volunteer a');
      return [...links].map((link) => link.getAttribute('href'));
    }

    it('opens the event a signup belongs to, not a page numbered after the signup', async () => {
      mockVolunteerSvc.getHistoryForPerson.mockResolvedValue([
        { id: 's1', event_id: 'ev9', event_name: 'Cleanup', status: 'attended' },
      ]);
      await component['loadAllData']();
      expect(await volunteerTabLinks()).toEqual(['/shifts/ev9']);
    });

    it('opens the list of shifts when the person has none', async () => {
      mockVolunteerSvc.getHistoryForPerson.mockResolvedValue([]);
      await component['loadAllData']();
      expect(await volunteerTabLinks()).toEqual(['/shifts']);
    });
  });

  it('should copy text to clipboard and show success alert', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['copyToClipboard']('john@example.com', 'Email');
    // copyToClipboard does not return its promise; the success toast is the end of the chain.
    await vi.waitFor(() => expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Email copied to clipboard'));

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('john@example.com');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Email copied to clipboard');
  });

  it('derives donation method from the stored method column and receipt from REAL receipt coverage', () => {
    // The method column is the truth the /donations grid and the donor portal already show;
    // this tab must agree. Legacy rows without a method fall back to the session-id inference.
    expect(component['donationMethod']({ method: 'card', stripe_session_id: 'cs_1', pledge_id: 'pl_1' })).toBe(
      'Card · monthly',
    );
    expect(component['donationMethod']({ method: 'card', pledge_id: null })).toBe('Card');
    expect(component['donationMethod']({ method: 'cash', stripe_session_id: 'cs_1', pledge_id: null })).toBe('Cash');
    expect(component['donationMethod']({ method: 'bank_transfer', pledge_id: null })).toBe('Bank transfer');
    expect(component['donationMethod']({ stripe_session_id: 'cs_1', pledge_id: null })).toBe('Card');
    expect(component['donationMethod']({ stripe_session_id: null, pledge_id: null })).toBe('Manual');

    // A succeeded gift is NOT "Receipted" until a receipt actually covers it.
    expect(component['donationReceipt']({ status: 'succeeded', receipt_status: 'none' })).toEqual({
      label: 'Not sent',
      type: 'ghost',
    });
    expect(
      component['donationReceipt']({
        status: 'succeeded',
        receipt_status: 'receipted',
        receipt_number: 'R-2026-00007',
      }),
    ).toEqual({ label: 'R-2026-00007', type: 'success' });
    expect(component['donationReceipt']({ status: 'succeeded', receipt_status: 'cancelled' })).toEqual({
      label: 'Receipt cancelled',
      type: 'warning',
    });
    expect(component['donationReceipt']({ status: 'succeeded', receipt_status: 'reissue_required' })).toMatchObject({
      label: 'Reissue required',
      type: 'error',
    });
    expect(component['donationReceipt']({ status: 'refunded', receipt_status: 'none' })).toEqual({
      label: 'Refunded',
      type: 'error',
    });
  });

  it('shows a Monthly donor chip when the person has an active pledge', async () => {
    mockDonationsSvc.getPersonPledges.mockResolvedValue([{ status: 'active' }]);
    fixture = TestBed.createComponent(PersonView);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'p1');
    fixture.detectChanges();
    await personLoaded();

    expect(component['hasActivePledge']()).toBe(true);
    expect(component['statusChip']()).toBe('Monthly donor');
  });

  it('derives the Volunteer chip from volunteer_status, not a tag (§15)', async () => {
    mockDonationsSvc.getHistory.mockResolvedValue([]);
    mockDonationsSvc.getPersonPledges.mockResolvedValue([]);
    fixture = TestBed.createComponent(PersonView);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'p1');
    fixture.detectChanges();
    await personLoaded();

    component['person'].set({ volunteer_status: 'active' });
    expect(component['statusChip']()).toBe('Volunteer');
    component['person'].set({ volunteer_status: 'former' });
    expect(component['statusChip']()).toBe('Former volunteer');
    component['person'].set({ volunteer_status: null, staff_status: 'active' });
    expect(component['statusChip']()).toBe('Staff');
  });

  // Finding 72: the totals and the giving portal stood under every tab.
  it('shows the giving totals and the portal on the Donations tab, and on no other tab', async () => {
    await personLoaded();
    const host = fixture.nativeElement as HTMLElement;
    const panels = (): number => host.querySelectorAll('pc-donor-portal-panel').length;
    for (const tab of component['personTabs']()) {
      component['tabs'].open(tab.id);
      await fixture.whenStable();
      const isDonations = tab.id === 'donations';
      expect(host.textContent?.includes('Total given'), tab.id).toBe(isDonations);
      expect(panels(), tab.id).toBe(isDonations ? 1 : 0);
    }
    expect(mockDonationsSvc.getPortalLinkStatus).toHaveBeenCalledWith('p1');
  });

  // S2:MONEY-5: the room left is less than the limit minus the gifts, so the page says what else counts.
  it.each([
    [150, true],
    [0, false],
  ])('states payments of $%d still to come on monthly gifts beside the room left: %s', async (scheduled, shown) => {
    mockDonationsSvc.getStats.mockResolvedValue({
      cumulativeAmount: 100,
      scheduledAmount: scheduled,
      limitAmount: 500,
      remainingAmount: 400 - scheduled,
    });
    fixture.componentRef.setInput('id', 'p2');
    fixture.detectChanges();
    await vi.waitFor(() => expect(component['donationStats']()?.scheduledAmount).toBe(scheduled));
    await personLoaded();
    component['tabs'].open('donations');
    fixture.detectChanges();
    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text.includes('Still to come on monthly gifts: CA$150.00')).toBe(shown);
    expect(text).toContain(`CA$${400 - scheduled}.00`);
  });

  // money2-6
  it('shows gifts and pledges in the currency they were charged in, and the yearly limit in the workspace one', async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.currency': 'GBP' });
    const gift = { status: 'succeeded', refunded_amount: 0, created_at: '2026-05-01T12:00:00Z' };
    mockDonationsSvc.getHistory.mockResolvedValue([
      { ...gift, id: 'd1', amount: 5000, kept_amount: 4000, refunded_amount: 1000, currency: 'CAD' },
      { ...gift, id: 'd2', amount: 700, kept_amount: 700, currency: 'EUR' },
    ]);
    mockDonationsSvc.getPersonPledges.mockResolvedValue([
      { id: 'pl1', status: 'active', monthly_amount: 2500, currency: 'CAD' },
    ]);
    // The page has already loaded one person; open another to read the gifts above.
    fixture.componentRef.setInput('id', 'p2');
    fixture.detectChanges();
    await vi.waitFor(() => expect(component['donationHistory']()).toHaveLength(2));
    await personLoaded();
    fixture.detectChanges();
    component['tabs'].open('donations');
    fixture.detectChanges();
    const text = () => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text()).toContain('CA$40.00 + €7.00');
    expect(text()).toContain('CA$25.00 / month');
    expect(text()).toContain('£100.00 of £500.00');
    expect(text()).toContain('£400.00');
    expect(text()).toContain('CA$10.00 refunded');
    // The amount field of the collect-donation dialog names the workspace currency too.
    component['openCollectDonation']();
    fixture.detectChanges();
    const amountLabel = (fixture.nativeElement as HTMLElement).querySelector('label[for="donation_input"]');
    expect(amountLabel?.textContent).toContain('Amount (GBP)');
    // After the field, so that the field does not cover it.
    const amountField = (fixture.nativeElement as HTMLElement).querySelector('#donation_input');
    expect(amountField?.nextElementSibling?.textContent?.trim()).toBe('GBP');
    expect(text().replaceAll('CA$', '')).not.toContain('$');
  });

  // S7:UI-6: these were on the browser's clock (here Toronto), without the zone.
  it("shows the person's shifts and events on the workspace's clock", async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.timezone': 'America/Los_Angeles' });
    await personLoaded();
    const start_time = '2027-08-01T04:00:00.000Z';
    // There is no server in this test, so the sections it reads count as failed.
    component['failedSections'].set(new Set());
    component['volunteerHistory'].set([{ id: 's1', event_name: 'Cleanup', status: 'attended', start_time }]);
    component['eventHistory'].set([
      { id: 'r1', event_name: 'Rally', status: 'attended', start_time, checked_in_at: '2027-08-01T04:05:00.000Z' },
    ]);
    const shown = (tab: string): string => {
      component['tabs'].open(tab);
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    };
    expect(shown('volunteer')).toContain('July 31, 2027, 9:00 PM PDT');
    const events = shown('events');
    expect(events).toContain('July 31, 2027');
    expect(events).toContain('9:05 PM');
  });

  it('keeps the portal panel in the Donations tab for a person with no giving', async () => {
    mockDonationsSvc.getHistory.mockResolvedValue([]);
    mockDonationsSvc.getPersonPledges.mockResolvedValue([]);
    fixture = TestBed.createComponent(PersonView);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'p1');
    fixture.detectChanges();
    await personLoaded();

    expect(component['isDonor']()).toBe(false);
    component['tabs'].open('donations');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelectorAll('pc-donor-portal-panel').length).toBe(1);
    });

    const host = fixture.nativeElement as HTMLElement;
    const panels = host.querySelectorAll('pc-donor-portal-panel');
    expect(panels.length, 'expected the panel exactly once (in the tab)').toBe(1);
  });

  it('maps the preferred contact channel to a human label', () => {
    component['person'].set({ preferred_contact: 'mobile' });
    expect(component['preferredContactLabel']()).toBe('Mobile phone');
    component['person'].set({ preferred_contact: null });
    expect(component['preferredContactLabel']()).toBeNull();
  });

  // C3:MONEY-4: the Donations page showed "Acknowledged" for the same gift.
  it('names an acknowledged gift the way the Donations page does', () => {
    const receipt = (row: Record<string, unknown>) =>
      component['donationReceipt']({ status: 'succeeded', receipt_status: 'acknowledged', ...row });
    expect(receipt({})).toMatchObject({ label: DONATION_RECEIPT_STATE_LABELS.acknowledged, type: 'ghost' });
    expect(receipt({ receipt_number: 'A-0012' }).label).toBe('A-0012');
    // The money went back, which matters more than the thank-you.
    expect(receipt({ status: 'refunded' }).label).toBe('Refunded');
    expect(receipt({ status: 'disputed' }).label).toBe('Disputed');
  });

  it('shows a Viewer the person without a control that changes something, on every tab', async () => {
    await personLoaded();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(writeControls(page)).toEqual(expect.arrayContaining(['Edit person']));

    canWrite.set(false);
    fixture.detectChanges();
    const tabs = page.querySelectorAll<HTMLElement>('[role=tab]');
    expect(tabs.length).toBeGreaterThan(3);
    for (const tab of tabs) {
      tab.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(writeControls(page), tab.textContent?.trim()).toEqual([]);
    }
  });
});
