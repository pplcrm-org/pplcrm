import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { TeamsService } from '../services/teams-service';
import { TeamViewComponent } from './team-view';
import { UserService } from '../../../services/user.service';
import { TasksService } from '../../tasks/services/tasks-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

const mockTeamData = {
  id: 'team-1',
  name: 'Outreach Team',
  description: 'Community Outreach',
  team_captain_id: 'p1',
  team_lead_user_id: 'u1',
  volunteers: [
    { id: 'p1', first_name: 'John', last_name: 'Doe', email: 'john@example.com' },
    { id: 'p2', first_name: 'Jane', last_name: 'Smith', email: '' },
  ],
  lists: [{ id: 'l1', name: 'Donors', is_dynamic: true, object: 'persons' }],
  createdby_id: 'u1',
  updatedby_id: 'u1',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

const mockTasksResult = {
  rows: [
    { id: 't1', name: 'Call donors', priority: 'urgent', status: 'in_progress', due_at: '2026-02-01T00:00:00Z' },
    { id: 't2', name: 'Send letters', priority: 'high', status: 'done', due_at: null },
  ],
  count: 2,
};

let component: TeamViewComponent;
let fixture: ComponentFixture<TeamViewComponent>;
let mockTeamsSvc: any;
let mockTasksSvc: any;
let mockAlertSvc: any;
let mockActivatedRoute: any;
let mockUserService: any;
let mockDialogSvc: any;
let mockRouter: any;
let mockActivitySvc: any;

describe('TeamViewComponent', () => {
  beforeEach(async () => {
    mockTeamsSvc = {
      getById: vi.fn().mockResolvedValue(mockTeamData),
      delete: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };

    mockTasksSvc = {
      getAll: vi.fn().mockResolvedValue(mockTasksResult),
    };

    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };

    mockActivatedRoute = {
      ...NO_ADDRESS_PARAMS,
      snapshot: {
        pathFromRoot: [],
        paramMap: {
          get: vi.fn((key: string) => (key === 'id' ? 'team-1' : null)),
        },
      },
    };

    mockUserService = {
      getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Admin', last_name: 'User' }]),
    };

    mockDialogSvc = {
      confirm: vi.fn().mockResolvedValue(true),
    };

    mockRouter = {
      navigate: vi.fn(),
      currentNavigation: () => null,
      url: '/teams/team-1',
    };

    mockActivitySvc = {
      getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }),
    };

    await TestBed.configureTestingModule({
      imports: [TeamViewComponent],
      providers: [
        provideRouter([]),
        { provide: Router, useValue: mockRouter },
        { provide: TeamsService, useValue: mockTeamsSvc },
        { provide: TasksService, useValue: mockTasksSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: UserService, useValue: mockUserService },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: ActivityService, useValue: mockActivitySvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TeamViewComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'team-1');
    fixture.detectChanges();
  });

  it('should initialize and load the team and its tasks', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    // F5:REC-15: the page reports a failure itself, and only while this record is still wanted.
    expect(mockTeamsSvc.getById).toHaveBeenCalledWith('team-1', { skipErrorHandler: true });
    expect(mockTasksSvc.getAll).toHaveBeenCalledWith(
      { filterModel: { team_id: { value: 'team-1' } } },
      { skipErrorHandler: true },
    );
    expect(component['team']()).toEqual(mockTeamData);
    expect(component['teamTasks']()).toEqual(mockTasksResult.rows);
    expect(component['_loading'].loaded()).toBe(true);
  });

  const pageText = (): string => String((fixture.nativeElement as HTMLElement).textContent);

  it('says that the team could not be loaded, not that it was deleted, and tries again', async () => {
    mockTeamsSvc.getById.mockRejectedValueOnce(new TypeError('internal detail that must not leak'));

    fixture.componentRef.setInput('id', 'team-2');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(pageText()).toContain('We couldn’t load this team.');
    expect(pageText()).not.toContain('It may have been deleted');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(pageText()).toContain('Outreach Team');
  });

  it('keeps the team, and says so in the tasks tab, when only its tasks cannot be loaded', async () => {
    mockTasksSvc.getAll.mockRejectedValueOnce(new TypeError('offline'));
    mockTeamsSvc.getById.mockResolvedValueOnce({ ...mockTeamData, id: 'team-2' });
    fixture.componentRef.setInput('id', 'team-2');
    component['tabs'].open('tasks');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(pageText()).toContain('Outreach Team');
    expect(pageText()).toContain('We couldn’t load the tasks of this team.');
    expect(pageText()).not.toContain('No tasks assigned to this team yet');
    expect(component['teamTabs']().find((t) => t.id === 'tasks')?.badge).toBeUndefined();
  });

  it('should compute breadcrumbs using the team name once loaded', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['crumbs']()).toEqual([{ label: 'Teams', route: '/teams' }, { label: 'Outreach Team' }]);
  });

  it('should derive volunteers from the loaded team', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['volunteers']()).toEqual(mockTeamData.volunteers);
  });

  it('should build team tabs with live counts', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    const tabs = component['teamTabs']();
    expect(tabs.find((t) => t.id === 'volunteers')?.badge).toBe(2);
    expect(tabs.find((t) => t.id === 'lists')?.badge).toBe(1);
    expect(tabs.find((t) => t.id === 'tasks')?.badge).toBe(2);
  });

  it('counts linked lists from other campaigns and says they cannot be opened', async () => {
    await fixture.whenStable();
    component['team'].set({ ...mockTeamData, lists: [], other_campaign_list_count: 2 } as any);
    component['tabs'].open('lists');
    fixture.detectChanges();

    expect(component['teamTabs']().find((t) => t.id === 'lists')?.badge).toBe(2);
    expect(fixture.nativeElement.textContent).toMatch(/2 lists from other campaigns\. You can’t open\s+them\./);
    expect(fixture.nativeElement.textContent).not.toContain('No target constituent lists assigned yet');
  });

  it('should resolve the team captain name from the volunteers list', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['captainName']()).toBe('John Doe');
  });

  it('should return an em dash when there is no team captain', async () => {
    mockTeamsSvc.getById.mockResolvedValueOnce({ ...mockTeamData, team_captain_id: null });

    fixture.componentRef.setInput('id', 'team-3');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['captainName']()).toBe('—');
  });

  it('should resolve the team lead name from the loaded users', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['leadName']()).toBe('Admin User');
  });

  it('should return an em dash when there is no team lead', async () => {
    mockTeamsSvc.getById.mockResolvedValueOnce({
      ...mockTeamData,
      team_lead_user_id: null,
      created_at: '2026-12-01T12:00:00Z',
      updated_at: '2026-12-02T12:00:00Z',
    });

    fixture.componentRef.setInput('id', 'team-4');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['leadName']()).toBe('—');
  });

  it('should count active tasks excluding done and archived ones', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['activeTasksCount']()).toBe(1);
  });

  it('should resolve the added-by/updated-by user name once users load', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['getUserName']('u1')).toBe('Admin');
    expect(component['getUserName'](null)).toBe('?');
    expect(component['getUserName']('unknown-user')).toBe('?');
  });

  // Item 308: the names arrived in a plain variable, so the page kept "Created by ?".
  it('shows who created and changed the team when the names arrive after the team', async () => {
    let arrive: (users: object[]) => void = () => undefined;
    mockUserService.getUsers.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    mockTeamsSvc.getById.mockResolvedValue({
      ...mockTeamData,
      team_lead_user_id: null,
      created_at: '2026-12-01T12:00:00Z',
      updated_at: '2026-12-02T12:00:00Z',
    });
    fixture = TestBed.createComponent(TeamViewComponent);
    fixture.componentRef.setInput('id', 'team-1');
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text()).toContain('Outreach Team');
    expect(text()).toContain('Created');

    arrive([{ id: 'u1', first_name: 'Olive' }]);
    await vi.waitFor(() => expect(text()).toMatch(/Created\s+by Olive/));
    expect(text()).not.toContain('by ?');
  });

  it('should map created_at/updated_at strings to Date objects', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['getCreatedAt']()).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(component['getUpdatedAt']()).toEqual(new Date('2026-01-02T00:00:00Z'));
  });

  it('should navigate to the edit route relative to the current route', () => {
    component['editTeam']();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['edit'], { relativeTo: mockActivatedRoute });
  });

  describe('deleteTeam', () => {
    it('should do nothing when the confirmation dialog is cancelled', async () => {
      mockDialogSvc.confirm.mockResolvedValue(false);

      await component['deleteTeam']();

      expect(mockTeamsSvc.delete).not.toHaveBeenCalled();
    });

    it('should delete, refresh and navigate back to the list on confirm', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);

      await component['deleteTeam']();

      expect(mockTeamsSvc.delete).toHaveBeenCalledWith('team-1');
      expect(mockTeamsSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Team deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/teams']);
    });

    it('should show the server error message when deletion fails', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);
      mockTeamsSvc.delete.mockRejectedValue(new Error('Server exploded'));

      await component['deleteTeam']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Server exploded');
    });

    it('should fall back to a generic error message when the error has no message', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);
      mockTeamsSvc.delete.mockRejectedValue({});

      await component['deleteTeam']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('We couldn’t delete the team. Try again.');
    });

    it('shows the server’s reason when it refuses', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);
      const data = { code: 'CONFLICT', httpStatus: 409 };
      const message = 'Team has active shifts';
      mockTeamsSvc.delete.mockRejectedValue(TRPCClientError.from({ error: { message, code: -32009, data } } as never));

      await component['deleteTeam']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Team has active shifts');
    });
  });

  // F4:SHR-1: J or K moved on under the open question, and the next team was deleted.
  describe('when the record changes', () => {
    const loadNext = async (load: Promise<unknown>) => {
      mockTeamsSvc.getById.mockReturnValueOnce(load);
      fixture.componentRef.setInput('id', 'team-2');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('deletes the team the question was asked about', async () => {
      await fixture.whenStable();
      let answer: (yes: boolean) => void = () => undefined;
      mockDialogSvc.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      mockTeamsSvc.delete.mockResolvedValue(true);
      const deleting = component['deleteTeam']();
      // Item 305: the next team can be on screen behind the question, so the question names its own.
      expect(mockDialogSvc.confirm.mock.calls.at(-1)?.[0].title).toBe('Delete “Outreach Team”?');
      await loadNext(Promise.resolve({ ...component['team'](), id: 'team-2' }));
      expect(component['team']()?.id).toBe('team-2');
      answer(true);
      await deleting;
      expect(mockTeamsSvc.delete.mock.calls).toEqual([['team-1']]);
    });

    it('takes the previous team off the screen when the next one cannot be loaded', async () => {
      await fixture.whenStable();
      await loadNext(Promise.reject(new Error('network')));
      expect(component['team']()).toBeNull();
      await component['deleteTeam']();
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockTeamsSvc.delete).not.toHaveBeenCalled();
    });

    it('does not keep the tasks of the previous team when those of the next one fail to load', async () => {
      await fixture.whenStable();
      expect(component['teamTasks']()?.length).toBeGreaterThan(0);
      mockTasksSvc.getAll.mockRejectedValueOnce(new Error('network'));
      await loadNext(Promise.resolve({ ...component['team'](), id: 'team-2' }));
      expect(component['team']()?.id).toBe('team-2');
      expect(component['teamTasks']()).toBeNull();
    });
  });

  it("writes its dates in the workspace's date format, a due date as the day it stands for", async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'appearance.date_format': 'dd/MM/yyyy' });
    const page: HTMLElement = fixture.nativeElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      // Midnight UTC is the evening before in the workspace's zone.
      expect(page.textContent).toContain('on 31/12/2025');
    });
    component['tabs'].open('tasks');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.textContent).toContain('01/02/2026');
    });
  });
});
