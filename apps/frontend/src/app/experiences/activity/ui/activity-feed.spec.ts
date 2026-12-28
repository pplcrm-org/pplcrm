import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivityService } from '../services/activity.service';
import { UserService } from '../../../services/user.service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { ActivityFeed } from './activity-feed';

const activityRow = (id: string, activity: string, extra: Record<string, unknown> = {}) => ({
  id,
  activity,
  entity: 'persons',
  entity_id: 'p1',
  first_name: 'Jane',
  last_name: 'Doe',
  created_at: '2024-01-01T00:00:00Z',
  metadata: {},
  ...extra,
});

describe('ActivityFeed', () => {
  let component: ActivityFeed;
  let fixture: ComponentFixture<ActivityFeed>;
  let mockActivitySvc: any;
  let mockAlertSvc: any;
  let mockUserSvc: any;

  beforeEach(async () => {
    mockActivitySvc = {
      getFeed: vi.fn().mockResolvedValue({ rows: [activityRow('a1', 'create')] }),
      exportCsv: vi.fn(),
    };
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
    mockUserSvc = { getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Admin' }]) };

    await TestBed.configureTestingModule({
      imports: [ActivityFeed],
      providers: [
        provideRouter([]),
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: UserService, useValue: mockUserSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ActivityFeed);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function flush() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('should load the initial page of activity and the user filter options', async () => {
    fixture.detectChanges();
    await flush();

    expect(mockActivitySvc.getFeed).toHaveBeenCalledWith({ startRow: 0, endRow: 25 });
    expect(mockUserSvc.getUsers).toHaveBeenCalled();
    expect(component['users']()).toEqual([{ id: 'u1', first_name: 'Admin' }]);
    expect(component['activities']()).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Jane Doe');
  });

  it("writes the day, the time and a changed due date in the workspace's date format", async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'appearance.date_format': 'dd/MM/yyyy' });
    const metadata = { action: 'change_due_date', due_at: '2024-04-09' };
    mockActivitySvc.getFeed.mockResolvedValue({
      rows: [activityRow('a1', 'update', { entity: 'tasks', created_at: '2024-03-05T17:00:00Z', metadata })],
    });
    fixture.detectChanges();
    await flush();

    const shown = fixture.nativeElement.textContent;
    expect(shown).toContain('Tuesday, 05/03/2024');
    expect(shown).toContain('05/03/2024, 12:00 PM');
    expect(shown).toContain('changed the due date to 09/04/2024');
  });

  describe('rows that name another record', () => {
    async function textOfRow(activity: string, entity: string, metadata: Record<string, unknown>): Promise<string> {
      mockActivitySvc.getFeed.mockResolvedValue({ rows: [activityRow('a1', activity, { entity, metadata })] });
      fixture.detectChanges();
      await flush();
      return fixture.nativeElement.textContent.replace(/\s+/g, ' ');
    }

    it('shows both due dates as the days that were picked', async () => {
      const changes = { due_at: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-15T00:00:00.000Z' } };
      const metadata = { action: 'change_due_date', due_at: '2026-12-15T00:00:00.000Z', task_name: 'Call', changes };

      const text = await textOfRow('update', 'tasks', metadata);

      expect(text).toMatch(/changed the due date to Dec 15(, 2026)? on/);
      expect(text).toMatch(/\(changed due date from Dec 1(, 2026)? to Dec 15(, 2026)?\)/);
    });

    it('shows a team by its name', async () => {
      const changes = { team_id: { from: null, to: '37', from_name: null, to_name: 'Door team' } };

      expect(await textOfRow('update', 'tasks', { task_name: 'Call', changes })).toContain('(set team to “Door team”)');
    });

    const names = { person_id: '5', entity_label: 'Wanda Vole', event_name: 'Town hall' };
    it.each([
      ['assign', {}, 'registered Wanda Vole for Town hall'],
      ['update', { status: 'attended' }, 'checked in Wanda Vole at Town hall'],
      ['update', { status: 'no_show' }, 'marked Wanda Vole as a no-show at Town hall'],
      ['update', { status: 'cancelled' }, 'cancelled the registration of Wanda Vole for Town hall'],
      ['delete', {}, 'removed Wanda Vole from Town hall'],
    ])('says what happened to a guest: %s %o', async (activity, details, expected) => {
      expect(await textOfRow(activity, 'event_registrations', { ...names, ...details })).toContain(expected);
    });

    it('shows no number for a guest logged without a name', async () => {
      expect(await textOfRow('update', 'event_registrations', { id: '1', status: 'attended' })).toContain(
        'checked in a guest at an event',
      );
    });
  });

  it('should refetch from the start and reset activities when a filter changes', async () => {
    fixture.detectChanges();
    await flush();

    mockActivitySvc.getFeed.mockResolvedValue({ rows: [activityRow('a2', 'update')] });

    component['onEntityChange']({ target: { value: 'households' } } as unknown as Event);
    await flush();

    expect(component['selectedEntity']()).toBe('households');
    expect(mockActivitySvc.getFeed).toHaveBeenLastCalledWith({
      startRow: 0,
      endRow: 25,
      entity: 'households',
    });
    expect(component['activities']()).toEqual([activityRow('a2', 'update')]);
  });

  it('should append new rows and flag hasMore when loading more', async () => {
    const fullPage = Array.from({ length: 25 }, (_, i) => activityRow(`p${i}`, 'create'));
    mockActivitySvc.getFeed.mockResolvedValue({ rows: fullPage });

    fixture.detectChanges();
    await flush();

    expect(component['hasMore']()).toBe(true);

    mockActivitySvc.getFeed.mockResolvedValue({ rows: [activityRow('p25', 'update')] });
    component['loadMore']();
    await flush();

    expect(mockActivitySvc.getFeed).toHaveBeenLastCalledWith({ startRow: 25, endRow: 50 });
    expect(component['activities']()).toHaveLength(26);
    expect(component['hasMore']()).toBe(false);
  });

  it('should clear all filters and reload from the start', async () => {
    fixture.detectChanges();
    await flush();

    component['selectedUser'].set('u1');
    component['selectedEntity'].set('households');
    component['selectedActivity'].set('create');
    expect(component['hasActiveFilters']()).toBe(true);

    component['clearFilters']();
    await flush();

    expect(component['selectedUser']()).toBe('');
    expect(component['selectedEntity']()).toBe('');
    expect(component['selectedActivity']()).toBe('');
    expect(component['hasActiveFilters']()).toBe(false);
  });

  // Sweep frontend2-12: a failed request used to read "No activity logged yet".
  it('should say the request failed, and load the feed when asked to try again', async () => {
    mockActivitySvc.getFeed.mockRejectedValueOnce(new Error('boom'));

    fixture.detectChanges();
    await flush();

    expect(component['activities']()).toEqual([]);
    expect(fixture.nativeElement.textContent).not.toContain('No activity logged yet');
    const retry = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) =>
      b.textContent?.includes('Try again'),
    ) as HTMLButtonElement;
    expect(retry).toBeDefined();

    retry.click();
    fixture.detectChanges();
    await flush();
    await flush();

    expect(mockActivitySvc.getFeed).toHaveBeenCalledTimes(2);
    expect(component['activities']()).toHaveLength(1);
    expect(fixture.nativeElement.textContent).not.toContain('Try again');
  });

  it('should keep the rows already shown when loading more of them fails', async () => {
    fixture.detectChanges();
    await flush();

    mockActivitySvc.getFeed.mockRejectedValueOnce(new Error('boom'));
    component['loadMore']();
    fixture.detectChanges();
    await flush();
    await flush();

    expect(component['activities']()).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Try again');
  });

  // D5:8: these rows are written now, and read "assigned person Sam Lee to someone".
  it.each([
    ['assign', 'connected person Sam Lee to Ada Ray (Spouse / Partner)'],
    ['unassign', 'removed the connection of person Sam Lee to Ada Ray (Spouse / Partner)'],
  ])('says who was connected to whom in a row of %s', (activity, expected) => {
    const metadata = { entity_label: 'Sam Lee', relation_type: 'spouse', to_person_id: '8', to_person_name: 'Ada Ray' };
    const row = activityRow('a1', activity, { metadata });
    const text = [
      component['getActivityPrefix'](row),
      component['getEntityLabelText'](row),
      component['getActivitySuffix'](row),
    ];
    expect(text.join('').trim()).toBe(expected);
  });

  // Read "assigned automation Welcome to Dana Example".
  it('says who entered an automation', () => {
    const metadata = { entity_label: 'Welcome', person_name: 'Dana Example' };
    const row = activityRow('a1', 'assign', { entity: 'workflows', metadata });
    expect(component['getActivityPrefix'](row)).toBe(' enrolled Dana Example in ');
    expect(component['getActivitySuffix'](row)).toBe('');
  });

  // Sweep frontend2-4: the row's first_name and last_name are the staff member who acted.
  describe('naming the person a row is about', () => {
    const row = (extra: Record<string, unknown>) =>
      activityRow('a1', 'update', { first_name: 'Jane', last_name: 'Admin', entity_id: '7', ...extra });

    it('never uses the name of the staff member who acted', () => {
      expect(component['getEntityLabelText'](row({ activity: 'merge' }))).toBe('a person');
    });

    it('does not take the tag of a tagging row for the person', () => {
      for (const action of ['attach_tag', 'detach_tag', 'attach_issue', 'detach_issue']) {
        expect(component['getEntityLabelText'](row({ metadata: { action, name: 'donor' } }))).toBe('a person');
      }
    });

    it('uses the name stored with the row', () => {
      const metadata = { action: 'attach_tag', name: 'donor', entity_label: 'Sam Lee' };
      expect(component['getEntityLabelText'](row({ metadata }))).toBe('person Sam Lee');
    });

    it('gives a count for a row about many records', () => {
      const many = (extra: Record<string, unknown>) =>
        component['getEntityLabelText'](row({ entity_id: null, ...extra }));
      expect(many({ activity: 'delete', quantity: 12, metadata: { action: 'bulk_delete' } })).toBe('12 people');
      expect(many({ quantity: 1, metadata: { action: 'bulk_attach_tag', name: 'donor', count: 1 } })).toBe('1 person');
      expect(many({ activity: 'export', entity: 'households', quantity: 3 })).toBe('3 households');
      expect(many({ activity: 'export', quantity: null })).toBe('people');
    });
  });

  // Sweep frontend2-5: /events/:id is not a page.
  describe('links of volunteer rows', () => {
    const link = (entity: string, entity_id: string, metadata: Record<string, unknown>) =>
      component['getEntityLink'](activityRow('a1', 'update', { entity, entity_id, metadata }));

    it('opens the event page', () => {
      expect(link('volunteer_events', '7', {})?.path).toBe('/shifts/7');
      expect(link('volunteer_shifts', '3', { event_id: '7' })?.path).toBe('/shifts/7');
    });

    it('gives no link when a shift row does not say which event it belongs to', () => {
      expect(link('volunteer_shifts', '3', { id: '3' })).toBeNull();
    });
  });

  it('should export the feed as a CSV download when the export completes synchronously', async () => {
    fixture.detectChanges();
    await flush();

    mockActivitySvc.exportCsv.mockResolvedValue({ csv: 'a,b\n1,2', fileName: 'activity.csv' });
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    await component['exportFeed']();

    expect(mockActivitySvc.exportCsv).toHaveBeenCalled();
    // Three bytes more than the text: the UTF-8 mark Excel needs to show accented letters.
    expect((createObjectURL.mock.calls[0]?.[0] as Blob).size).toBe('a,b\n1,2'.length + 3);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Exported 1 event to activity-log.csv');
    expect(component['isLoadingExport']()).toBe(false);
  });

  it('asks for the rows the user chose, and exports the same ones', async () => {
    fixture.detectChanges();
    await flush();
    const page: HTMLElement = fixture.nativeElement;
    const choose = (label: string, value: string): void => {
      const select = page.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
      if (!select) throw new Error(`There is no list "${label}".`);
      select.value = value;
      select.dispatchEvent(new Event('change'));
    };
    choose('Kind of record', 'tasks');
    choose('Kind of change', 'delete');
    await flush();
    expect(mockActivitySvc.getFeed).toHaveBeenLastCalledWith(
      expect.objectContaining({ startRow: 0, entity: 'tasks', activity: 'delete' }),
    );

    mockActivitySvc.exportCsv.mockRejectedValue(new Error('Could not reach the server'));
    await component['exportFeed']();
    expect(mockActivitySvc.exportCsv).toHaveBeenCalledWith(
      expect.objectContaining({ options: { userId: undefined, entity: 'tasks', activity: 'delete' } }),
    );
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('We couldn’t export the activity log. Try again.');
    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
  });

  it('should notify the user when the export is queued for async delivery', async () => {
    fixture.detectChanges();
    await flush();

    mockActivitySvc.exportCsv.mockResolvedValue({ status: 'processing' });

    await component['exportFeed']();

    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(
      'Export queued. We’ll email you activity-log.csv once it’s ready.',
    );
  });

  it('should resolve an entity link for known entity types and null for unknown ones', () => {
    const link = component['getEntityLink'](activityRow('a1', 'create'));
    expect(link).toEqual({ path: '/people/p1', label: undefined });

    const noLink = component['getEntityLink']({ ...activityRow('a1', 'create'), entity: 'unknown', entity_id: '' });
    expect(noLink).toBeNull();
  });

  it('credits a public form submission to a visitor, not to the person who made the form', () => {
    const row = activityRow('a3', 'submit', { metadata: { actor: 'anonymous_visitor' } });
    expect(component['actorName'](row)).toBe('A visitor');
    expect(component['actorName'](activityRow('a4', 'create'))).toBe('Jane Doe');
  });

  it('never shows a database id or a raw timestamp', async () => {
    const formId = '0f8fad5b-d9cb-469f-a165-70867728950e';
    mockActivitySvc.getFeed.mockResolvedValue({
      rows: [
        activityRow('a5', 'submit', { entity: 'web_forms', entity_id: formId }),
        activityRow('a6', 'update', { metadata: { name: 'Ann', changes: { seen_at: '2026-12-23T02:10:02.881Z' } } }),
      ],
    });
    fixture.detectChanges();
    await flush();
    expect(component['activities']()).toHaveLength(2);
    expect(fixture.nativeElement.textContent).not.toContain(formId);
    expect(fixture.nativeElement.textContent).not.toContain('2026-12-23T02:10');
  });

  // S7:UI-6: a changed event time was shown on the browser's clock, without its zone.
  it("shows a changed event time on the workspace's clock, with the zone named", async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.timezone': 'America/Los_Angeles' });
    const changes = {
      start_time: { from: '2027-08-01T04:00:00.000Z', to: '2027-08-01T05:00:00.000Z' },
      end_time: { from: null, to: '2027-08-01T07:00:00.000Z' },
    };
    mockActivitySvc.getFeed.mockResolvedValue({
      rows: [activityRow('a1', 'update', { entity: 'events', metadata: { name: 'Rally', changes } })],
    });
    fixture.detectChanges();
    await flush();
    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('start time from July 31, 2027, 9:00 PM PDT to July 31, 2027, 10:00 PM PDT');
    expect(text).toContain('set end time to August 1, 2027, 12:00 AM PDT');
  });
});
