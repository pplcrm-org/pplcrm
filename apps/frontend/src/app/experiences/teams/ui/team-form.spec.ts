import type { Provider } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { PersonsService } from '../../persons/services/persons-service';
import { TeamsService } from '../services/teams-service';
import { TeamFormComponent } from './team-form';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { ListsService } from '../../lists/services/lists-service';

describe('TeamFormComponent', () => {
  let component: TeamFormComponent;
  let fixture: ComponentFixture<TeamFormComponent>;
  let mockTeamsSvc: any;
  let mockPersonsSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockActivatedRoute: any;
  let mockConfirmDialogSvc: any;
  /** Services that only some tests replace. The others use the real ones, whose requests fail. */
  let moreProviders: Provider[];

  beforeEach(async () => {
    moreProviders = [];
    mockTeamsSvc = {
      getById: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      triggerRefresh: vi.fn(),
    };

    mockPersonsSvc = {
      getAll: vi.fn().mockResolvedValue({
        rows: [
          { id: '1', first_name: 'John', last_name: 'Doe', email: 'john@example.com' },
          { id: '2', first_name: 'Jane', last_name: 'Smith', email: 'jane@example.com' },
        ],
        count: 2,
      }),
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };

    mockRouter = {
      navigate: vi.fn(),
    };

    mockActivatedRoute = {
      snapshot: {
        data: { mode: 'edit' },
        paramMap: {
          get: vi.fn().mockReturnValue('team-123'),
        },
      },
    };

    mockConfirmDialogSvc = {
      confirm: vi.fn().mockResolvedValue(true),
    };
  });

  async function createComponent() {
    await TestBed.configureTestingModule({
      imports: [TeamFormComponent],
      providers: [
        { provide: TeamsService, useValue: mockTeamsSvc },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: ConfirmDialogService, useValue: mockConfirmDialogSvc },
        ...moreProviders,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TeamFormComponent);
    component = fixture.componentInstance;
  }

  it('should initialize and load a team in edit mode', async () => {
    const mockTeam = {
      id: 'team-123',
      name: 'Outreach Team',
      description: 'Community Outreach',
      team_captain_id: '1',
      volunteers: [{ id: '1', first_name: 'John', last_name: 'Doe', email: 'john@example.com' }],
    };
    mockTeamsSvc.getById.mockResolvedValue(mockTeam);

    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['isNew']()).toBe(false);
    expect(mockTeamsSvc.getById).toHaveBeenCalledWith('team-123');
    expect(component['payload']()).toEqual({
      name: 'Outreach Team',
      description: 'Community Outreach',
      team_captain_id: '1',
      team_lead_user_id: '',
      volunteer_ids: ['1'],
      list_ids: [],
    });
    expect(component['selectedVolunteerIds']()).toEqual(['1']);
  });

  it('says that saving keeps the lists of other campaigns', async () => {
    mockTeamsSvc.getById.mockResolvedValue({ id: 'team-123', name: 'North', other_campaign_list_count: 1 });

    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent.replace(/\s+/g, ' ')).toContain(
      'This team also has 1 list from another campaign. Saving keeps it on the team.',
    );
  });

  it('should reflect a freshly picked volunteer in the selection immediately', async () => {
    const mockTeam = {
      id: 'team-123',
      name: 'Outreach Team',
      description: 'Community Outreach',
      team_captain_id: '1',
      volunteers: [],
    };
    mockTeamsSvc.getById.mockResolvedValue(mockTeam);

    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    // Picking a volunteer must show up in the picker's selection without a save
    // round-trip — the old right-hand pane read from the server response instead.
    component['onVolunteersChange'](['2']);

    expect(component['selectedVolunteerIds']()).toEqual(['2']);
    expect(component['payload']().volunteer_ids).toEqual(['2']);
  });

  it('should flag a captain who is not on the roster and add them on request', async () => {
    const mockTeam = {
      id: 'team-123',
      name: 'Outreach Team',
      description: '',
      team_captain_id: '1',
      volunteers: [],
    };
    mockTeamsSvc.getById.mockResolvedValue(mockTeam);

    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['captainMissingFromTeam']()?.id).toBe('1');

    component['addCaptainToTeam']();

    expect(component['selectedVolunteerIds']()).toEqual(['1']);
    expect(component['captainMissingFromTeam']()).toBeNull();
  });

  // Sweep frontend2-8: only the 500 oldest volunteers could be found, so nobody newer could be added.
  describe('when the workspace has more volunteers than the first request returns', () => {
    const NEW_VOLUNTEER = { id: '900', first_name: 'Noor', last_name: 'Newcomer', email: 'noor@example.com' };
    const OTHER = { id: '901', first_name: 'Omar', last_name: 'Other', email: 'omar@example.com' };
    const SEARCH_PAUSE_MS = 250;

    beforeEach(async () => {
      const firstPage = await mockPersonsSvc.getAll();
      mockPersonsSvc.getAll.mockReset().mockImplementation((options: any) => {
        const term = options?.searchStr ?? options?.filterModel?.name?.value;
        if (!term) return Promise.resolve({ ...firstPage, count: 800 });
        const rows = [NEW_VOLUNTEER, OTHER].filter((p) => `${p.first_name} ${p.last_name}`.includes(term));
        return Promise.resolve({ rows, count: rows.length });
      });
      mockTeamsSvc.add.mockResolvedValue({ id: 'new-team-id' });
      await createComponent();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const picker = (): HTMLElement => fixture.nativeElement.querySelector('pc-entity-picker');
    const type = (term: string) => {
      const box = picker().querySelector('input[type="search"]') as HTMLInputElement;
      box.value = term;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const search = async (term: string) => {
      type(term);
      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      fixture.detectChanges();
    };
    const tick = (label: string) => {
      const row = [...picker().querySelectorAll('.pc-picker-row')].find((r) => r.textContent?.includes(label));
      (row?.querySelector('input') as HTMLInputElement).click();
      fixture.detectChanges();
    };

    it('finds and adds someone the first request did not return, and keeps them through another search', async () => {
      await search('Newcomer');
      expect(mockPersonsSvc.getAll).toHaveBeenLastCalledWith({
        limit: 500,
        volunteerStatus: ['prospective', 'active', 'inactive'],
        searchStr: 'Newcomer',
      });
      tick('Noor Newcomer');

      await search('Other');
      component['payload'].update((p) => ({ ...p, name: 'Evening crew' }));
      await component['save'](undefined, true);

      expect(mockTeamsSvc.add).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Evening crew', volunteer_ids: ['900'] }),
      );
    });

    it('searches a full name as one name, which no single stored column holds', async () => {
      await search('Noor  Newcomer');
      expect(mockPersonsSvc.getAll).toHaveBeenLastCalledWith(
        expect.objectContaining({ filterModel: { name: { op: 'contains', value: 'Noor Newcomer' } } }),
      );
      expect(picker().textContent).toContain('noor@example.com');
    });

    it('sends one request once typing pauses, and says it is searching until then', async () => {
      mockPersonsSvc.getAll.mockClear();
      type('New');
      type('Newc');
      type('Newco');
      expect(picker().textContent).toContain('Searching…');
      expect(picker().textContent).not.toContain('No volunteers match');

      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      expect(mockPersonsSvc.getAll).toHaveBeenCalledTimes(1);
    });

    it('says that the list is not complete, and offers the person as captain once found', async () => {
      expect(fixture.nativeElement.textContent.replace(/\s+/g, ' ')).toContain('first 500 of 800 volunteers');

      await search('Newcomer');
      expect(fixture.nativeElement.querySelector('#team-captain, pc-select').textContent).toContain('Noor Newcomer');
    });
  });

  it('should not search the server when every volunteer is already listed', async () => {
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    mockPersonsSvc.getAll.mockClear();

    vi.useFakeTimers();
    component['onVolunteerSearch']('Newcomer');
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();

    expect(mockPersonsSvc.getAll).not.toHaveBeenCalled();
  });

  describe('the volunteers to choose from', () => {
    const shown = async (): Promise<string> => {
      mockActivatedRoute.snapshot.data.mode = 'new';
      await createComponent();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    };

    it('control: says that there is nobody to choose when there are no volunteers', async () => {
      mockPersonsSvc.getAll.mockResolvedValue({ rows: [], count: 0 });
      expect(await shown()).toContain('No volunteers to choose from yet');
    });

    it('does not say that there is nobody to choose when the volunteers could not be read', async () => {
      mockPersonsSvc.getAll.mockRejectedValue(new Error('Could not reach the server'));
      expect(await shown()).not.toContain('No volunteers to choose from yet');
    });

    it('says that they could not be loaded, and lists them after Try again', async () => {
      mockPersonsSvc.getAll.mockRejectedValueOnce(new Error('Could not reach the server'));
      expect(await shown()).toContain('We couldn’t load your volunteers.');

      await tryAgain('We couldn’t load your volunteers.');
      expect(mockPersonsSvc.getAll).toHaveBeenCalledTimes(2);
      expect(pageText()).toContain('Jane Smith');
      expect(pageText()).not.toContain('We couldn’t load your volunteers.');
    });
  });

  const pageText = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  /** Presses Try again in the notice that holds `message`. */
  async function tryAgain(message: string): Promise<void> {
    const notice = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('pc-load-failed')).find((el) =>
      el.textContent?.includes(message),
    );
    if (!notice) throw new Error(`No notice "${message}"`);
    notice.querySelector('button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function openNewTeam(): Promise<void> {
    mockActivatedRoute.snapshot.data.mode = 'new';
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('the lists to choose from', () => {
    let getAll: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      getAll = vi.fn().mockResolvedValue({ rows: [], count: 0 });
      moreProviders = [{ provide: ListsService, useValue: { getAll } }];
    });

    it('control: says that there are no lists when there are none', async () => {
      await openNewTeam();
      expect(pageText()).toContain('No lists to assign yet');
    });

    it('does not say that there are no lists when they could not be read, and lists them after Try again', async () => {
      getAll.mockRejectedValueOnce(new Error('Could not reach the server'));
      await openNewTeam();
      expect(pageText()).not.toContain('No lists to assign yet');
      expect(pageText()).toContain('We couldn’t load your lists.');

      getAll.mockResolvedValue({ rows: [{ id: '7', name: 'Door knockers', is_dynamic: false, object: 'people' }] });
      await tryAgain('We couldn’t load your lists.');
      expect(pageText()).toContain('Door knockers');
      expect(pageText()).not.toContain('We couldn’t load your lists.');
    });
  });

  describe('the organizers to choose a team lead from', () => {
    let getUsers: ReturnType<typeof vi.fn>;
    const leads = (): string[] =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('#team-lead option')).map(
        (option) => option.textContent?.trim() ?? '',
      );
    beforeEach(() => {
      getUsers = vi.fn().mockResolvedValue([{ id: 'u-1', first_name: 'Olu', last_name: 'Ade' }]);
      moreProviders = [{ provide: UserService, useValue: { getUsers } }];
    });

    it('control: lists them', async () => {
      await openNewTeam();
      expect(leads()).toEqual(['No lead', 'Olu Ade']);
      expect(pageText()).not.toContain('We couldn’t load your teammates.');
    });

    it('says that they could not be loaded when that is so, and lists them after Try again', async () => {
      getUsers.mockRejectedValueOnce(new Error('Could not reach the server'));
      await openNewTeam();
      expect(pageText()).toContain('We couldn’t load your teammates.');

      await tryAgain('We couldn’t load your teammates.');
      expect(leads()).toEqual(['No lead', 'Olu Ade']);
      expect(pageText()).not.toContain('We couldn’t load your teammates.');
    });
  });

  it('should initialize empty form in new mode', async () => {
    mockActivatedRoute.snapshot.data.mode = 'new';

    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['isNew']()).toBe(true);
    expect(mockTeamsSvc.getById).not.toHaveBeenCalled();
    expect(component['payload']()).toEqual({
      name: '',
      description: '',
      team_captain_id: '',
      team_lead_user_id: '',
      volunteer_ids: [],
      list_ids: [],
    });
  });

  it('should validate form and prevent saving if invalid', async () => {
    mockActivatedRoute.snapshot.data.mode = 'new';
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['form']().invalid()).toBe(true);

    await component['save']();
    expect(mockTeamsSvc.add).not.toHaveBeenCalled();
  });

  it('should call add and navigate on successful save in new mode', async () => {
    mockActivatedRoute.snapshot.data.mode = 'new';
    mockTeamsSvc.add.mockResolvedValue({ id: 'new-team-id' });

    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    component['payload'].set({
      name: 'New Team',
      description: 'Brand new focus',
      team_captain_id: '2',
      team_lead_user_id: '',
      volunteer_ids: ['1', '2'],
      list_ids: [],
    });

    await component['save']();

    expect(mockTeamsSvc.add).toHaveBeenCalledWith({
      name: 'New Team',
      description: 'Brand new focus',
      team_captain_id: '2',
      team_lead_user_id: undefined,
      volunteer_ids: ['1', '2'],
      list_ids: [],
    });
    expect(mockTeamsSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/teams']);
  });

  it('should call update and show success alert on successful save in edit mode', async () => {
    const mockTeam = {
      id: 'team-123',
      name: 'Outreach Team',
      description: 'Community Outreach',
      team_captain_id: '1',
      volunteers: [],
    };
    mockTeamsSvc.getById.mockResolvedValue(mockTeam);
    mockTeamsSvc.update.mockResolvedValue({
      ...mockTeam,
      name: 'Updated Outreach Team',
    });

    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    component['payload'].set({
      name: 'Updated Outreach Team',
      description: 'Community Outreach',
      team_captain_id: '1',
      team_lead_user_id: '',
      volunteer_ids: [],
      list_ids: [],
    });

    await component['save']();

    expect(mockTeamsSvc.update).toHaveBeenCalledWith('team-123', { name: 'Updated Outreach Team' });
    expect(mockTeamsSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Team updated');
  });

  it('should trigger deletion, refresh, and navigate back on deleteTeam', async () => {
    const mockTeam = {
      id: 'team-123',
      name: 'Outreach Team',
      description: 'Community Outreach',
      team_captain_id: '',
      volunteers: [],
    };
    mockTeamsSvc.getById.mockResolvedValue(mockTeam);
    mockTeamsSvc.delete.mockResolvedValue(true);
    mockConfirmDialogSvc.confirm.mockResolvedValue(true);

    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    await component['deleteTeam']();

    expect(mockConfirmDialogSvc.confirm.mock.calls[0]?.[0].title).toBe('Delete “Outreach Team”?');
    expect(mockTeamsSvc.delete).toHaveBeenCalledWith('team-123');
    expect(mockTeamsSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Team deleted');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/teams']);
  });

  it('deletes the team the question named when the page has another address by the time of the answer', async () => {
    mockTeamsSvc.getById.mockResolvedValue({ id: 'team-123', name: 'Outreach Team', volunteers: [] });
    mockTeamsSvc.delete.mockResolvedValue(true);
    mockConfirmDialogSvc.confirm.mockImplementation(() => {
      fixture.componentRef.setInput('id', 'team-456');
      fixture.detectChanges();
      return Promise.resolve(true);
    });
    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    await component['deleteTeam']();

    expect(mockConfirmDialogSvc.confirm.mock.calls[0]?.[0].title).toBe('Delete “Outreach Team”?');
    expect(mockTeamsSvc.delete.mock.calls).toEqual([['team-123']]);
  });

  it('keeps the team when the user says no', async () => {
    mockTeamsSvc.getById.mockResolvedValue({ id: 'team-123', name: 'Outreach Team', volunteers: [] });
    mockConfirmDialogSvc.confirm.mockResolvedValue(false);
    await createComponent();
    fixture.componentRef.setInput('id', 'team-123');
    fixture.detectChanges();
    await fixture.whenStable();

    await component['deleteTeam']();

    expect(mockConfirmDialogSvc.confirm).toHaveBeenCalledTimes(1);
    expect(mockTeamsSvc.delete).not.toHaveBeenCalled();
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it('creates one team on a double click, and keeps what was typed when the server refuses it', async () => {
    mockActivatedRoute.snapshot.data.mode = 'new';
    mockTeamsSvc.add.mockRejectedValue(new Error('A team with this name already exists.'));
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();
    component['payload'].update((typed) => ({ ...typed, name: 'New Team', volunteer_ids: ['1', '2'] }));

    await Promise.all([component['save'](), component['save']()]);

    expect(mockTeamsSvc.add).toHaveBeenCalledTimes(1);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('A team with this name already exists.');
    expect(component['payload']()).toMatchObject({ name: 'New Team', volunteer_ids: ['1', '2'] });
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it('should clean up invalid captain/volunteers when people options change', async () => {
    mockActivatedRoute.snapshot.data.mode = 'new';
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    // Set valid selections
    component['payload'].set({
      name: 'Team with options',
      description: '',
      team_captain_id: '1',
      team_lead_user_id: '',
      volunteer_ids: ['1', '2'],
      list_ids: [],
    });

    // Verify selections are correct initially
    expect(component['payload']().team_captain_id).toBe('1');
    expect(component['payload']().volunteer_ids).toEqual(['1', '2']);

    // Change people options: remove 1, keep only 2
    component['signalPeople'].set([{ id: '2', label: 'Jane Smith', email: 'jane@example.com' }]);

    fixture.detectChanges();

    // The effect should trigger and update the payload to clean invalid choices
    expect(component['payload']().team_captain_id).toBe('');
    expect(component['payload']().volunteer_ids).toEqual(['2']);
  });

  describe('links and leaving', () => {
    async function openTeam(): Promise<void> {
      mockTeamsSvc.getById.mockResolvedValue({ id: '123', name: 'North', description: '', volunteers: [] });
      mockTeamsSvc.delete.mockResolvedValue(true);
      await TestBed.configureTestingModule({
        imports: [TeamFormComponent],
        providers: [
          provideRouter([]),
          { provide: TeamsService, useValue: mockTeamsSvc },
          { provide: PersonsService, useValue: mockPersonsSvc },
          { provide: AlertService, useValue: mockAlertSvc },
          { provide: ConfirmDialogService, useValue: mockConfirmDialogSvc },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(TeamFormComponent);
      component = fixture.componentInstance;
      fixture.componentRef.setInput('id', '123');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    /** Runs the route's leave check during `navigate`, as the router does, and counts its questions. */
    function countLeaveQuestions(): ReturnType<typeof vi.fn> {
      const choose = vi.fn().mockResolvedValue('discard');
      mockConfirmDialogSvc.choose = choose;
      vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => component.canDeactivate());
      return choose;
    }

    // F1:ADM-6
    it('"Add task" opens the task form with this team', async () => {
      await openTeam();
      const links: HTMLAnchorElement[] = Array.from(fixture.nativeElement.querySelectorAll('a[href*="/tasks/add"]'));
      // With no tasks yet the button stands in the empty state only.
      expect(links.map((link) => link.getAttribute('href'))).toEqual(['/tasks/add?team_id=123']);
    });

    // F1:ADM-12
    it('asks nothing about unsaved edits of a team that was just deleted', async () => {
      await openTeam();
      const choose = countLeaveQuestions();
      component['form'].name().value.set('North 2');
      component['form'].name().markAsDirty();
      await component['deleteTeam']();
      expect(mockTeamsSvc.delete).toHaveBeenCalledTimes(1);
      expect(choose).not.toHaveBeenCalled();
    });

    it('control: still asks about unsaved edits when the delete was refused', async () => {
      await openTeam();
      const choose = countLeaveQuestions();
      mockTeamsSvc.delete.mockRejectedValue(new Error('refused'));
      component['form'].name().value.set('North 2');
      component['form'].name().markAsDirty();
      await component['deleteTeam']();
      await component.canDeactivate();
      expect(choose).toHaveBeenCalledTimes(1);
    });

    // Same mistake as F1:ADM-12: the Enter key saves without the header's own way out.
    it('asks nothing after a new team was created with the Enter key', async () => {
      mockTeamsSvc.add.mockResolvedValue({ id: '9', name: 'South' });
      await createComponent();
      fixture.detectChanges();
      await fixture.whenStable();
      const choose = vi.fn().mockResolvedValue('save');
      mockConfirmDialogSvc.choose = choose;
      mockRouter.navigate.mockImplementation(() => component.canDeactivate());
      component['form'].name().value.set('South');
      component['form'].name().markAsDirty();
      await component['save'](new Event('submit', { cancelable: true }));
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/teams']);
      expect(choose).not.toHaveBeenCalled();
      expect(mockTeamsSvc.add).toHaveBeenCalledTimes(1);
    });
  });
});
