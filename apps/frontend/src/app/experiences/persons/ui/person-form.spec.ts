import { MEMBER_NUMBER, PAID, provideCustomFields, setCustomFields, SHIRT } from '@frontend/testing/custom-fields';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { PersonForm } from './person-form';
import { UserService } from '../../../services/user.service';
import { PersonsService } from '../services/persons-service';
import { HouseholdsService } from '../../households/services/households-service';
import { TeamsService } from '../../teams/services/teams-service';
import { CompaniesService } from '../../companies/services/companies-service';
import { TagsService } from '../../tags/services/tags-service';
import { CampaignsService } from '../../campaigns/services/campaigns-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const MICROTASK_FLUSH_PASSES = 10;

/** Lets chained promise continuations (mocked service calls) run to completion. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < MICROTASK_FLUSH_PASSES; i++) {
    await Promise.resolve();
  }
}

describe('PersonForm', () => {
  let component: PersonForm;
  let fixture: ComponentFixture<PersonForm>;

  let mockAlertSvc: any;
  let mockUserService: any;
  let mockConfirmDlg: any;
  let mockHouseholdsSvc: any;
  let mockPersonsSvc: any;
  let mockTeamsSvc: any;
  let mockCampaignsSvc: any;
  let mockRoute: any;
  let mockRouter: any;

  beforeEach(async () => {
    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      showInfo: vi.fn(),
    };

    mockUserService = {
      getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Admin' }]),
    };

    mockConfirmDlg = {
      confirm: vi.fn().mockResolvedValue(true),
    };

    mockHouseholdsSvc = {
      getById: vi.fn().mockResolvedValue({ street_num: '123', street1: 'Main St', city: 'City', state: 'NY' }),
      getAll: vi.fn().mockResolvedValue({ rows: [] }),
      triggerRefresh: vi.fn(),
    };

    mockPersonsSvc = {
      getById: vi.fn().mockResolvedValue({ id: 'p1', first_name: 'John', middle_names: 'A', last_name: 'Doe' }),
      getTags: vi.fn().mockResolvedValue(['volunteer']),
      add: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
      triggerRefresh: vi.fn(),
      attachTag: vi.fn().mockResolvedValue(undefined),
      detachTag: vi.fn().mockResolvedValue(undefined),
      removeHousehold: vi.fn().mockResolvedValue(undefined),
    };

    mockTeamsSvc = {
      getTeamsForVolunteer: vi.fn().mockResolvedValue([{ id: 't1', name: 'Security', is_captain: false }]),
    };

    const mockCompaniesSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      triggerRefresh: vi.fn(),
    };

    const mockTagsSvc = {
      findByName: vi.fn().mockResolvedValue([]),
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      getAllWithCounts: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    };

    mockCampaignsSvc = {
      upsertPersonFact: vi.fn().mockResolvedValue(undefined),
      setSubscription: vi.fn().mockResolvedValue(undefined),
    };

    const mockCampaignContext = {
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

    mockRoute = {
      snapshot: {
        paramMap: {
          get: vi.fn().mockReturnValue('p1'),
        },
      },
    };

    await TestBed.configureTestingModule({
      imports: [PersonForm],
      providers: [
        provideCustomFields(),
        provideRouter([]),
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: UserService, useValue: mockUserService },
        { provide: ConfirmDialogService, useValue: mockConfirmDlg },
        { provide: HouseholdsService, useValue: mockHouseholdsSvc },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: TeamsService, useValue: mockTeamsSvc },
        { provide: CompaniesService, useValue: mockCompaniesSvc },
        { provide: TagsService, useValue: mockTagsSvc },
        { provide: CampaignsService, useValue: mockCampaignsSvc },
        { provide: CampaignContextService, useValue: mockCampaignContext },
        { provide: ActivatedRoute, useValue: mockRoute },
      ],
    }).compileComponents();

    mockRouter = TestBed.inject(Router);
    vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true as any);
    vi.spyOn(mockRouter, 'navigateByUrl').mockResolvedValue(true as any);

    fixture = TestBed.createComponent(PersonForm);
    component = fixture.componentInstance;
  });

  it('should create and load data on init in edit mode', async () => {
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    expect(component['id']()).toBe('p1');
    expect(mockPersonsSvc.getById).toHaveBeenCalledWith('p1', { skipErrorHandler: true });
    expect(mockPersonsSvc.getTags).toHaveBeenCalledWith('p1', 'tag');
    expect(component['person']()?.first_name).toBe('John');
    expect(component['tags']()).toContain('volunteer');
    expect(component['payload']().first_name).toBe('John');
  });

  it('should format name properly', async () => {
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    // Test computed value
    expect(component['formName']()).toBe('John A Doe');
    expect(component['formInitials']()).toBe('JA');
  });

  it('should save updates when in edit mode', async () => {
    mockPersonsSvc.getById.mockResolvedValue({ id: 'p1', first_name: 'John', company_id: '5', assigned_to: '8' });
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    component['payload'].set({
      ...component['payload'](),
      first_name: 'Johnny',
      assigned_to: '',
      company_id: '',
    });
    await component.save();

    expect(mockPersonsSvc.update).toHaveBeenCalled();
    const updateCallArg = mockPersonsSvc.update.mock.calls[0][1];
    expect(updateCallArg.first_name).toBe('Johnny');
    expect(updateCallArg.assigned_to).toBeNull();
    expect(updateCallArg.company_id).toBeNull();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Saved'));
  });

  // G3-3: a phone number that a volunteer stored after the page was opened was erased by the next save.
  describe('sends the server', () => {
    beforeEach(async () => {
      mockPersonsSvc.getById.mockResolvedValue({
        id: 'p1',
        first_name: 'John',
        notes: 'Likes tea',
        company_id: '5',
        assigned_to: '8',
      });
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('id', 'p1');
      await component['loadOnInit']();
    });

    const saveWith = async (change: object): Promise<unknown> => {
      mockPersonsSvc.update.mockClear();
      component['payload'].update((p) => ({ ...p, ...change }));
      expect(await component.save()).toBe(true);
      return mockPersonsSvc.update.mock.calls[0]?.[1];
    };

    it('the changed field only', async () => {
      expect(await saveWith({ first_name: 'Jon' })).toEqual({ first_name: 'Jon' });
    });

    it('a field that was cleared', async () => {
      expect(await saveWith({ notes: '', company_id: '', assigned_to: '' })).toEqual({
        notes: '',
        company_id: null,
        assigned_to: null,
      });
    });

    it('the changes since the last save', async () => {
      await saveWith({ notes: 'Likes coffee' });
      expect(await saveWith({ mobile: '555-0100' })).toEqual({ mobile: '555-0100' });
      expect(await saveWith({ notes: 'Likes tea' })).toEqual({ notes: 'Likes tea' });
    });

    it('the changes again when the last save failed', async () => {
      mockPersonsSvc.update.mockRejectedValueOnce(new Error('No connection'));
      component['payload'].update((p) => ({ ...p, notes: 'Likes coffee' }));
      expect(await component.save()).toBe(false);
      expect(await saveWith({})).toEqual({ notes: 'Likes coffee' });
    });
  });

  describe('custom fields', () => {
    const FIELDS = [MEMBER_NUMBER, PAID, SHIRT];
    const type = (values: Record<string, string>): void =>
      component['payload'].update((p) => ({ ...p, custom_fields: { ...p.custom_fields, ...values } }));
    const open = async (id: string | null): Promise<void> => {
      setCustomFields(FIELDS);
      mockPersonsSvc.getById.mockResolvedValue({
        id: 'p1',
        first_name: 'John',
        custom_fields: { '7': 12, '10': false, '999': 'a field that was deleted' },
      });
      fixture.componentRef.setInput('mode', id ? 'edit' : 'new');
      fixture.componentRef.setInput('id', id);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('show the stored values, and a save sends only the ones that changed', async () => {
      await open('p1');
      expect(component['payload']().custom_fields).toEqual({ '7': '12', '10': 'false', '9': '' });
      const labels = [...fixture.nativeElement.querySelectorAll('pc-card label')].map((l) => l.textContent?.trim());
      expect(labels).toEqual(expect.arrayContaining(['Member number', 'Paid', 'Shirt']));

      type({ '9': 'M' });
      expect(await component.save()).toBe(true);
      expect(mockPersonsSvc.update.mock.calls[0]?.[1]).toEqual({ custom_fields: { '9': 'M' } });
      type({ '7': '' });
      expect(await component.save()).toBe(true);
      expect(mockPersonsSvc.update.mock.calls[1]?.[1]).toEqual({ custom_fields: { '7': '' } });
    });

    it('stop the save while a value does not fit its field', async () => {
      await open('p1');
      type({ '7': 'twelve' });
      expect(await component.save()).toBe(false);
      expect(mockPersonsSvc.update).not.toHaveBeenCalled();
      expect(component['customControl']('7')?.().errors()[0]?.message).toBe('Member number must be a number');
    });

    it('are left out of a new person where they are blank', async () => {
      await open(null);
      component['payload'].update((p) => ({ ...p, first_name: 'Jane' }));
      type({ '10': 'true' });
      expect(await component.save()).toBe(true);
      expect(mockPersonsSvc.add.mock.calls[0]?.[0].custom_fields).toEqual({ '10': 'true' });
    });

    it('are copied with a person who is cloned from the table', async () => {
      window.history.replaceState({ cloneData: { first_name: 'Ann', custom_field_7: 5, custom_field_10: true } }, '');
      try {
        await open(null);
        expect(component['payload']().custom_fields).toEqual({ '7': '5', '10': 'true', '9': '' });
      } finally {
        window.history.replaceState(null, '');
      }
    });

    it('keep what was typed when the fields are read after the person', async () => {
      await open('p1');
      component['payload'].update((p) => ({ ...p, custom_fields: { '7': '99' } }));
      await component['loadCustomFields']();
      expect(component['payload']().custom_fields).toEqual({ '7': '99', '10': 'false', '9': '' });
      expect(await component.save()).toBe(true);
      expect(mockPersonsSvc.update.mock.calls[0]?.[1]).toEqual({ custom_fields: { '7': '99' } });
    });
  });

  it('should add new person when in new mode', async () => {
    mockRoute.snapshot.paramMap.get.mockReturnValue(null);
    const fixtureNew = TestBed.createComponent(PersonForm);
    const componentNew = fixtureNew.componentInstance;
    fixtureNew.componentRef.setInput('mode', 'new');
    fixtureNew.componentRef.setInput('id', null);

    await componentNew['loadOnInit']();

    componentNew['payload'].set({
      ...componentNew['payload'](),
      first_name: 'Jane',
      last_name: 'Smith',
    });
    await componentNew.save();

    expect(mockPersonsSvc.add).toHaveBeenCalled();
    const addCallArg = mockPersonsSvc.add.mock.calls[0][0];
    expect(addCallArg.first_name).toBe('Jane');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Added'));
  });

  it('refuses to add a person with no name, email or phone, and says what is needed', async () => {
    mockRoute.snapshot.paramMap.get.mockReturnValue(null);
    const fixtureNew = TestBed.createComponent(PersonForm);
    const componentNew = fixtureNew.componentInstance;
    fixtureNew.componentRef.setInput('mode', 'new');
    fixtureNew.componentRef.setInput('id', null);
    await componentNew['loadOnInit']();

    componentNew['payload'].set({ ...componentNew['payload'](), first_name: '   ' });
    await componentNew.save();
    expect(mockPersonsSvc.add).not.toHaveBeenCalled();
    expect(componentNew['identityMissing']()).toBe(true);

    componentNew['payload'].set({ ...componentNew['payload'](), first_name: '', email: 'jane@example.org' });
    expect(componentNew['identityMissing']()).toBe(false);
    await componentNew.save();
    expect(mockPersonsSvc.add).toHaveBeenCalledTimes(1);
  });

  it('should apply campaign standing after adding a new person', async () => {
    mockRoute.snapshot.paramMap.get.mockReturnValue(null);
    mockPersonsSvc.add.mockResolvedValueOnce({ id: 'new1', first_name: 'Jane', last_name: 'Smith' });
    const fixtureNew = TestBed.createComponent(PersonForm);
    const componentNew = fixtureNew.componentInstance;
    fixtureNew.componentRef.setInput('mode', 'new');
    fixtureNew.componentRef.setInput('id', null);

    await componentNew['loadOnInit']();

    componentNew['payload'].set({
      ...componentNew['payload'](),
      first_name: 'Jane',
      last_name: 'Smith',
      email: 'jane@example.com',
    });
    componentNew['draftSupport'].set('strong');
    componentNew['draftVoting'].set('will_vote');
    componentNew['draftSubscribe'].set(true);
    componentNew['draftDnc'].set(true);

    await componentNew.save();
    // applyStanding runs un-awaited after save(); setSubscription is its last call.
    await vi.waitFor(() => expect(mockCampaignsSvc.setSubscription).toHaveBeenCalled());

    // do_not_contact rides along in the add payload (it is a plain person field).
    expect(mockPersonsSvc.add.mock.calls[0][0].do_not_contact).toBe(true);
    // Campaign-scoped facts + subscription are applied once the id exists.
    expect(mockCampaignsSvc.upsertPersonFact).toHaveBeenCalledWith(
      expect.objectContaining({
        person_id: 'new1',
        campaign_id: 'c1',
        support_level: 'strong',
        voting_status: 'will_vote',
      }),
    );
    expect(mockCampaignsSvc.setSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ person_id: 'new1', campaign_id: 'c1', status: 'subscribed' }),
    );
    // F5:REC-6: once for the person, once more when the standing is stored.
    await vi.waitFor(() => expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(2));
  });

  it('should not touch campaign services when no standing is set on add', async () => {
    mockRoute.snapshot.paramMap.get.mockReturnValue(null);
    mockPersonsSvc.add.mockResolvedValueOnce({ id: 'new2', first_name: 'Ann' });
    const fixtureNew = TestBed.createComponent(PersonForm);
    const componentNew = fixtureNew.componentInstance;
    fixtureNew.componentRef.setInput('mode', 'new');
    fixtureNew.componentRef.setInput('id', null);

    await componentNew['loadOnInit']();

    componentNew['payload'].set({ ...componentNew['payload'](), first_name: 'Ann' });
    await componentNew.save();
    // Positive signal that the add finished (applyStanding starts right after it), then let
    // the un-awaited applyStanding settle before asserting that it did nothing.
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Added'));
    await flushMicrotasks();

    expect(mockCampaignsSvc.upsertPersonFact).not.toHaveBeenCalled();
    expect(mockCampaignsSvc.setSubscription).not.toHaveBeenCalled();
  });

  // Sweep frontend-b-2: both editors are on the new-person form, but nothing saved them.
  async function newPersonWithLabels(): Promise<PersonForm> {
    mockPersonsSvc.add.mockResolvedValueOnce({ id: 'p9' });
    const fixtureNew = TestBed.createComponent(PersonForm);
    const componentNew = fixtureNew.componentInstance;
    fixtureNew.componentRef.setInput('mode', 'new');
    fixtureNew.componentRef.setInput('id', null);
    await componentNew['loadOnInit']();
    componentNew['payload'].update((prev) => ({ ...prev, first_name: 'Jane' }));
    componentNew['tags'].set(['donor']);
    componentNew['issues'].set(['housing']);
    return componentNew;
  }

  it('saves the tags and issues typed before the person existed, then refreshes the grid', async () => {
    const componentNew = await newPersonWithLabels();

    expect(await componentNew.save(() => undefined)).toBe(true);
    await vi.waitFor(() => expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(2));

    expect(mockPersonsSvc.attachTag.mock.calls).toEqual([
      ['p9', 'donor', 'tag'],
      ['p9', 'housing', 'issue'],
    ]);
    expect(mockPersonsSvc.triggerRefresh.mock.invocationCallOrder[1]).toBeGreaterThan(
      mockPersonsSvc.attachTag.mock.invocationCallOrder[1],
    );
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
  });

  it('names a tag that could not be saved, and still saves the rest of the new person', async () => {
    mockPersonsSvc.attachTag.mockRejectedValueOnce(new Error('no connection'));
    const componentNew = await newPersonWithLabels();
    componentNew['draftSupport'].set('strong');

    expect(await componentNew.save()).toBe(true);
    await vi.waitFor(() => expect(mockCampaignsSvc.upsertPersonFact).toHaveBeenCalled());

    expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('tag "donor"'));
    expect(mockPersonsSvc.attachTag).toHaveBeenCalledWith('p9', 'housing', 'issue');
  });

  // Sweep frontend-b-8: the form stayed blank, and saving it erased the person's details.
  it('fills the form and says so when only the tags cannot be loaded', async () => {
    mockPersonsSvc.getTags.mockRejectedValue(new Error('no connection'));
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    expect(component['payload']().first_name).toBe('John');
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('no connection'));
  });

  it('refuses to save a person who was never loaded', async () => {
    mockPersonsSvc.getById.mockRejectedValue(new Error('no connection'));
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('We couldn’t load this person.');
    });
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    component['payload'].update((prev) => ({ ...prev, mobile: '555-0100' }));
    expect(await component.save()).toBe(false);

    expect(mockPersonsSvc.update).not.toHaveBeenCalled();
    expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
  });

  it('should remove household address with confirmation', async () => {
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    await component['removeAddress']();

    expect(mockConfirmDlg.confirm).toHaveBeenCalled();
    expect(mockPersonsSvc.removeHousehold).toHaveBeenCalledWith('p1');
    expect(component['addressString']()).toBeNull();
    // F5:REC-6
    expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    expect(mockHouseholdsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  describe('moving a stored person to another household', () => {
    const move = async (household: object): Promise<void> => {
      mockPersonsSvc.getById.mockResolvedValue({ id: 'p1', first_name: 'John', household_id: 'h1' });
      mockPersonsSvc.moveEntireHousehold = vi.fn().mockResolvedValue(undefined);
      mockHouseholdsSvc.getById.mockResolvedValue({ street1: 'Main St', ...household });
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('id', 'p1');
      fixture.detectChanges();
      await fixture.whenStable();
      await component['assignToHousehold']('h2');
    };

    it.each([
      ['one', [['p1', { household_id: 'h2' }]], []],
      ['all', [], [['h1', 'h2']]],
      [null, [], []],
    ])('for the answer "%s" moves those people and nobody else', async (answer, onePerson, everyone) => {
      mockConfirmDlg.choose = vi.fn().mockResolvedValue(answer);
      await move({ is_placeholder: false });
      expect(mockConfirmDlg.choose).toHaveBeenCalledTimes(1);
      expect(mockPersonsSvc.update.mock.calls).toEqual(onePerson);
      expect(mockPersonsSvc.moveEntireHousehold.mock.calls).toEqual(everyone);
    });

    // People without an address share one household record, but do not live together.
    it('does not offer to move everyone when the person had no address', async () => {
      mockConfirmDlg.choose = vi.fn().mockResolvedValue('all');
      await move({ is_placeholder: true });
      expect(mockConfirmDlg.choose).not.toHaveBeenCalled();
      expect(mockPersonsSvc.moveEntireHousehold).not.toHaveBeenCalled();
      expect(mockPersonsSvc.update.mock.calls).toEqual([['p1', { household_id: 'h2' }]]);
    });
  });

  // F5:REC-6: the lists stay in memory and show the address and the number of people.
  it.each([
    ['this person', 'one'],
    ['everyone in the household', 'all'],
  ])('reloads the lists after a move of %s to another household', async (_who, scope) => {
    mockPersonsSvc.getById.mockResolvedValue({ id: 'p1', first_name: 'John', household_id: 'h1' });
    mockPersonsSvc.moveEntireHousehold = vi.fn().mockResolvedValue(undefined);
    mockPersonsSvc.getByHouseholdId = vi.fn().mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    mockConfirmDlg.choose = vi.fn().mockResolvedValue(scope);
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    await component['assignToHousehold']('h2');

    expect(component['householdId']()).toBe('h2');
    expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    expect(mockHouseholdsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  // F5:REC-6: the People page shows the tags and issues, and these are stored without "Save".
  it.each([
    ['add', 'tag'],
    ['remove', 'tag'],
    ['add', 'issue'],
    ['remove', 'issue'],
  ] as const)('reloads the People page after %s %s', async (change, type) => {
    mockPersonsSvc.detachTag = vi.fn().mockResolvedValue(undefined);
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    await component['tagSaver'][change](type, 'Donor');

    expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  it('control: reloads no list when the move was refused', async () => {
    mockPersonsSvc.update.mockRejectedValue(new Error('refused'));
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    await component['assignToHousehold']('h2');

    expect(mockPersonsSvc.triggerRefresh).not.toHaveBeenCalled();
  });

  it('should detach a tag without any team cascade (volunteer is a status now, §15)', async () => {
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', 'p1');
    await component['loadOnInit']();

    await component['tagSaver'].remove('tag', 'volunteer');

    expect(mockPersonsSvc.detachTag).toHaveBeenCalledWith('p1', 'volunteer', 'tag');
  });

  it('should assign new pending household if in new mode', async () => {
    mockRoute.snapshot.paramMap.get.mockReturnValue(null);
    const fixtureNew = TestBed.createComponent(PersonForm);
    const componentNew = fixtureNew.componentInstance;
    fixtureNew.componentRef.setInput('mode', 'new');
    fixtureNew.componentRef.setInput('id', null);

    await componentNew['loadOnInit']();
    await componentNew['assignToHousehold']('h1');

    expect(componentNew['pendingHouseholdId']()).toBe('h1');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(
      'Household selected. It will be saved when you add the person',
    );
    expect(mockPersonsSvc.update).not.toHaveBeenCalled();
  });

  const people: Record<string, Record<string, unknown>> = {
    '1': { id: '1', first_name: 'Ann', last_name: 'Able', email: 'ann@x.test', notes: 'about Ann' },
    '2': { id: '2', first_name: 'Bob', last_name: 'Baker', email: 'bob@x.test', notes: 'about Bob' },
  };
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const button = (text: string): HTMLButtonElement | undefined =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.includes(text));

  // F5:REC-3: the router keeps this form when only the id in the address changes.
  describe('when the address changes to another person', () => {
    beforeEach(async () => {
      mockPersonsSvc.getById.mockImplementation(async (id: string) => people[id]);
      fixture.componentRef.setInput('id', '2');
      await settle();
      expect(component['payload']().first_name).toBe('Bob');
    });

    it('loads that person, and saves them and nobody else', async () => {
      component['form'].notes().value.set('typed for Bob');
      component['form'].notes().markAsDirty();
      fixture.componentRef.setInput('id', '1');
      await settle();

      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
      expect(component['payload']()).toMatchObject({ first_name: 'Ann', email: 'ann@x.test', notes: 'about Ann' });
      component['payload'].update((p) => ({ ...p, mobile: '555-0100' }));
      await component.save();

      expect(mockPersonsSvc.update).toHaveBeenCalledTimes(1);
      expect(mockPersonsSvc.update.mock.calls[0]?.slice(0, 2)).toEqual(['1', { mobile: '555-0100' }]);
    });

    it('saves nothing until that person has loaded', async () => {
      mockPersonsSvc.getById.mockReturnValue(new Promise(() => undefined));
      fixture.componentRef.setInput('id', '1');
      fixture.detectChanges();

      expect(await component.save()).toBe(false);
      await component['tagSaver'].add('tag', 'donor');

      expect(mockPersonsSvc.update).not.toHaveBeenCalled();
      expect(mockPersonsSvc.attachTag).not.toHaveBeenCalled();
      expect(component['payload']().first_name).toBe('');
    });

    it('ignores a slow answer about the person who was asked for before', async () => {
      let answerFirst: (person: unknown) => void = () => undefined;
      mockPersonsSvc.getById.mockImplementation((id: string) =>
        id === '3' ? new Promise((resolve) => (answerFirst = resolve)) : Promise.resolve(people[id]),
      );
      fixture.componentRef.setInput('id', '3');
      fixture.detectChanges();
      fixture.componentRef.setInput('id', '1');
      await settle();
      answerFirst({ id: '3', first_name: 'Cat' });
      await settle();

      expect(component['payload']().first_name).toBe('Ann');
      component['payload'].update((p) => ({ ...p, mobile: '555-0100' }));
      await component.save();
      expect(mockPersonsSvc.update.mock.calls[0]?.[0]).toBe('1');
    });

    it('does not leave the page or drop the new edits when the earlier save finishes', async () => {
      let finishSave: () => void = () => undefined;
      mockPersonsSvc.update.mockReturnValue(new Promise<void>((resolve) => (finishSave = resolve)));
      const done = vi.fn();
      component['payload'].update((p) => ({ ...p, mobile: '555-0100' }));
      const saving = component.save(done);
      fixture.componentRef.setInput('id', '1');
      await settle();
      component['form'].notes().value.set('typed for Ann');
      component['form'].notes().markAsDirty();
      finishSave();
      await saving;

      expect(done).not.toHaveBeenCalled();
      expect(component['unsavedChanges'].dirtyCount()).toBe(1);
    });
  });

  // F5:REC-4 is about the company form; this form has the same state.
  it('shows an error instead of the form when the person cannot be loaded, and loads them on Try again', async () => {
    mockPersonsSvc.getById.mockRejectedValueOnce(new Error('no connection'));
    fixture.componentRef.setInput('id', 'p1');
    await settle();

    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('New person');
    button('Try again')?.click();
    await settle();

    expect(fixture.nativeElement.querySelector('form')).not.toBeNull();
    expect(component['payload']().first_name).toBe('John');
  });

  // F5:REC-9
  it('gives an empty form for the next person after "Save & add more"', async () => {
    await settle();
    component['payload'].update((p) => ({ ...p, first_name: 'Jane', mobile: '555', notes: 'about Jane' }));
    component['pendingHouseholdId'].set('h1');
    await settle();
    button('Save & add more')?.click();
    await settle();

    expect(mockPersonsSvc.add).toHaveBeenCalledTimes(1);
    expect(mockPersonsSvc.add.mock.calls[0]?.[0]).toMatchObject({ first_name: 'Jane', household_id: 'h1' });
    const { custom_fields, ...standard } = component['payload']();
    expect(Object.values(standard).every((value) => value === '')).toBe(true);
    expect(custom_fields).toEqual({});
    expect(component['pendingHouseholdId']()).toBeNull();
    expect(component['unsavedChanges'].dirtyCount()).toBe(0);
  });

  describe('a new address', () => {
    const type = async (label: string, value: string): Promise<void> => {
      const entry = (fixture.nativeElement as HTMLElement).querySelector('pc-new-household-address')!;
      const text = [...entry.querySelectorAll('label')].find((l) => l.textContent?.trim().startsWith(label))!;
      const field = entry.querySelector<HTMLInputElement>(`#${text.htmlFor}`)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await settle();
    };
    const click = async (text: string): Promise<void> => {
      button(text)!.click();
      await settle();
    };
    const enterAddress = async (): Promise<void> => {
      await click('New address');
      await type('Street number', '312');
      await type('Street name', 'Alder St');
    };

    beforeEach(() => {
      mockHouseholdsSvc.add = vi.fn().mockResolvedValue({ id: 'h9' });
      mockPersonsSvc.moveEntireHousehold = vi.fn().mockResolvedValue(undefined);
    });

    describe('for a new person', () => {
      beforeEach(async () => {
        await settle();
        component['payload'].update((p) => ({ ...p, first_name: 'Jane' }));
      });

      it('makes the household when the person is saved, and not before', async () => {
        await enterAddress();
        await click('Use this address');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('312 Alder St');
        expect(component['unsavedChanges'].dirtyCount()).toBe(1);
        expect(mockHouseholdsSvc.add).not.toHaveBeenCalled();

        await component.save();

        expect(mockHouseholdsSvc.add).toHaveBeenCalledTimes(1);
        expect(mockHouseholdsSvc.add.mock.calls[0]?.[0]).toMatchObject({ street_num: '312', street1: 'Alder St' });
        expect(mockPersonsSvc.add.mock.calls[0]?.[0]).toMatchObject({ first_name: 'Jane', household_id: 'h9' });
      });

      it('keeps an address that was typed but not confirmed when Save is pressed', async () => {
        await enterAddress();

        await component.save();

        expect(mockPersonsSvc.add.mock.calls[0]?.[0]).toMatchObject({ household_id: 'h9' });
      });

      it('uses the household it already made when the person has to be saved a second time', async () => {
        mockPersonsSvc.add.mockRejectedValueOnce(new Error('refused'));
        await enterAddress();

        expect(await component.save()).toBe(false);
        expect(await component.save()).toBe(true);

        expect(mockHouseholdsSvc.add).toHaveBeenCalledTimes(1);
        expect(mockPersonsSvc.add.mock.calls[1]?.[0]).toMatchObject({ household_id: 'h9' });
      });

      it('adds nobody when the household could not be made', async () => {
        mockHouseholdsSvc.add.mockRejectedValue(new Error('refused'));
        await enterAddress();

        expect(await component.save()).toBe(false);

        expect(mockPersonsSvc.add).not.toHaveBeenCalled();
        expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
      });
    });

    describe('for a stored person', () => {
      beforeEach(async () => {
        mockPersonsSvc.getById.mockResolvedValue({ id: 'p1', first_name: 'John', household_id: null });
        fixture.componentRef.setInput('id', 'p1');
        await settle();
        await enterAddress();
      });

      it('moves the person to it', async () => {
        await click('Use this address');

        await vi.waitFor(() => expect(mockPersonsSvc.update).toHaveBeenCalledOnce());
        await settle();
        expect(mockPersonsSvc.update).toHaveBeenCalledExactlyOnceWith('p1', { household_id: 'h9' });
        expect(component['householdId']()).toBe('h9');
        expect((fixture.nativeElement as HTMLElement).querySelector('pc-new-household-address')).toBeNull();
      });

      it('says when that address had a household already', async () => {
        mockHouseholdsSvc.add.mockResolvedValue({ id: 'h4', already_existed: true, not_saved: [] });

        await click('Use this address');

        await vi.waitFor(() => expect(mockPersonsSvc.update).toHaveBeenCalledOnce());
        expect(mockPersonsSvc.update).toHaveBeenCalledExactlyOnceWith('p1', { household_id: 'h4' });
        expect(mockAlertSvc.showInfo).toHaveBeenCalledWith(expect.stringContaining('already had a household'));
      });

      it('makes no household when the move is cancelled', async () => {
        mockConfirmDlg.confirm.mockResolvedValue(false);

        await click('Use this address');
        await vi.waitFor(() => expect(mockConfirmDlg.confirm).toHaveBeenCalledOnce());
        await flushMicrotasks();

        expect(mockHouseholdsSvc.add).not.toHaveBeenCalled();
        expect(mockPersonsSvc.update).not.toHaveBeenCalled();
      });

      it('does not save the person while an address is still being typed', async () => {
        component['payload'].update((p) => ({ ...p, first_name: 'Johnny' }));

        expect(await component.save()).toBe(false);
        await settle();

        expect(mockPersonsSvc.update).not.toHaveBeenCalled();
        const alert = (fixture.nativeElement as HTMLElement).querySelector('pc-new-household-address [role="alert"]');
        expect(alert?.textContent).toContain('Use this address');
      });
    });

    it('moves nobody when the address is the one the household has already', async () => {
      mockPersonsSvc.getById.mockResolvedValue({ id: 'p1', first_name: 'John', household_id: 'h1' });
      mockConfirmDlg.choose = vi.fn().mockResolvedValue('all');
      fixture.componentRef.setInput('id', 'p1');
      await settle();

      await component['assignToHousehold']('h1');

      expect(mockPersonsSvc.moveEntireHousehold).not.toHaveBeenCalled();
      expect(mockPersonsSvc.update).not.toHaveBeenCalled();
    });
  });
});
