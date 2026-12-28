import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { RecordActivities } from './record-activities';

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

describe('RecordActivities', () => {
  let component: RecordActivities;
  let fixture: ComponentFixture<RecordActivities>;
  let mockActivitySvc: any;

  beforeEach(async () => {
    mockActivitySvc = {
      getActivities: vi.fn().mockResolvedValue({ rows: [activityRow('a1', 'create')] }),
    };

    await TestBed.configureTestingModule({
      imports: [RecordActivities],
      providers: [{ provide: ActivityService, useValue: mockActivitySvc }],
    }).compileComponents();

    fixture = TestBed.createComponent(RecordActivities);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('entity', 'persons');
    fixture.componentRef.setInput('entityId', 'p1');
  });

  async function flush() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('should load activities for the given entity/entityId and render them', async () => {
    fixture.detectChanges();
    await flush();

    expect(mockActivitySvc.getActivities).toHaveBeenCalledWith('persons', 'p1', { startRow: 0, endRow: 10 });
    expect(component['activities']()).toHaveLength(1);
    expect(component['activityCount']()).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('Jane Doe');
  });

  it('should show the empty state when there are no activities', async () => {
    mockActivitySvc.getActivities.mockResolvedValue({ rows: [] });

    fixture.detectChanges();
    await flush();

    expect(component['activities']()).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('No activity recorded yet');
  });

  it('should expose hasMore when a full page is returned, and load more on demand', async () => {
    const fullPage = Array.from({ length: 10 }, (_, i) => activityRow(`a${i}`, 'create'));
    mockActivitySvc.getActivities.mockResolvedValue({ rows: fullPage });

    fixture.detectChanges();
    await flush();

    expect(component['hasMore']()).toBe(true);

    const nextPage = [activityRow('a10', 'update')];
    mockActivitySvc.getActivities.mockResolvedValue({ rows: nextPage });

    void component['loadMore']();
    await flush();

    expect(mockActivitySvc.getActivities).toHaveBeenCalledWith('persons', 'p1', { startRow: 10, endRow: 20 });
    expect(component['activities']()).toHaveLength(11);
  });

  it('should reset activities when the entity/entityId changes', async () => {
    fixture.detectChanges();
    await flush();
    expect(component['activities']()).toHaveLength(1);

    mockActivitySvc.getActivities.mockResolvedValue({ rows: [] });
    fixture.componentRef.setInput('entityId', 'p2');
    fixture.detectChanges();

    // The reset effect clears activities synchronously before the new resource resolves.
    expect(component['activities']()).toEqual([]);
    expect(component['hasMore']()).toBe(false);
  });

  it('says in words what was done to the record', () => {
    const label = component['getActivityLabel'](activityRow('a1', 'create'));
    expect(label).toBe('created this person');
  });

  // Item 306: read "updated this household record".
  it('should say that the do-not-contact mark of a household was removed', () => {
    const metadata = { id: 'p1', action: 'clear_do_not_contact' };
    expect(component['getActivityLabel'](activityRow('a1', 'update', { entity: 'households', metadata }))).toBe(
      'removed the do-not-contact mark from this household',
    );
  });

  // D5:8: these rows are written now, and read "assigned this person to someone".
  it('should describe a connection that was added or removed', () => {
    const metadata = { relation_type: 'spouse', to_person_id: '8', to_person_name: 'Ada Ray' };
    expect(component['getActivityLabel'](activityRow('a1', 'assign', { metadata }))).toBe(
      'connected this person to Ada Ray (Spouse / Partner)',
    );
    expect(component['getActivityLabel'](activityRow('a2', 'unassign', { metadata }))).toBe(
      'removed the connection to Ada Ray (Spouse / Partner)',
    );
    const unnamed = { relation_type: 'custom', to_person_id: '8', to_person_name: null };
    expect(component['getActivityLabel'](activityRow('a3', 'assign', { metadata: unnamed }))).toBe(
      'connected this person to someone (Custom)',
    );
  });

  // Read "assigned this automation to someone".
  it('says who entered an automation', () => {
    const row = (metadata: object) => activityRow('a1', 'assign', { entity: 'workflows', metadata });
    expect(component['getActivityLabel'](row({ person_name: 'Ada Ray' }))).toBe('enrolled Ada Ray in this automation');
    expect(component['getActivityLabel'](row({ person_name: '' }))).toBe('enrolled a contact in this automation');
  });

  it('should describe an update activity including its field-level changes', () => {
    const act = activityRow('a2', 'update', {
      metadata: { changes: { first_name: { from: 'Jane', to: 'Janet' } } },
    });

    const label = component['getActivityLabel'](act);
    expect(label).toContain('updated this person');
    expect(label).toContain('first name from “Jane” to “Janet”');
  });

  // F5:REC-14
  describe('when a request fails', () => {
    const PAGE = 10;
    const pageFrom = (start: number) => ({
      rows: Array.from({ length: PAGE }, (_, i) => activityRow(`a${start + i}`, 'create')),
    });
    const ids = (count: number) => Array.from({ length: count }, (_, i) => `a${i}`);
    const shownIds = () => component['activities']().map((row: { id: string }) => row.id);
    const button = (text: string): HTMLButtonElement => {
      const all = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
      const found = all.find((b) => b.textContent?.includes(text));
      if (!found) throw new Error(`No button "${text}"`);
      return found;
    };
    const click = async (text: string) => {
      button(text).click();
      await flush();
      await flush();
    };

    beforeEach(() => {
      mockActivitySvc.getActivities.mockImplementation(async (_e: string, _i: string, o: { startRow: number }) =>
        pageFrom(o.startRow),
      );
    });

    it('control: Load more adds the next rows each time', async () => {
      await flush();
      await click('Load more');
      await click('Load more');
      expect(shownIds()).toEqual(ids(3 * PAGE));
    });

    it('Load more can be pressed again and asks for the same rows', async () => {
      await flush();
      mockActivitySvc.getActivities.mockRejectedValueOnce(new Error('network'));
      await click('Load more');
      expect(shownIds()).toEqual(ids(PAGE));
      expect(button('Load more').disabled).toBe(false);

      await click('Load more');
      expect(shownIds()).toEqual(ids(2 * PAGE));
    });

    it('says that the activity could not be loaded, not that there is none, and can try again', async () => {
      mockActivitySvc.getActivities.mockRejectedValueOnce(new Error('network'));
      await flush();
      await flush();
      expect(fixture.nativeElement.textContent).not.toContain('No activity recorded yet');
      await click('Try again');
      expect(shownIds()).toEqual(ids(PAGE));
    });

    it('drops rows of the previous record that arrive after the record changed', async () => {
      await flush();
      let answer: (page: unknown) => void = () => undefined;
      mockActivitySvc.getActivities.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      button('Load more').click();
      mockActivitySvc.getActivities.mockResolvedValue({ rows: [activityRow('of-p2', 'create')] });
      fixture.componentRef.setInput('entityId', 'p2');
      await flush();
      answer(pageFrom(PAGE));
      await flush();
      expect(shownIds()).toEqual(['of-p2']);
    });
  });

  // C1:FIELD-11: what a volunteer wrote down at the door could not be read by staff anywhere.
  it('shows the note and the issues of a survey taken at the door', async () => {
    const survey = { metadata: { source: 'companion', outcome: 'conversation', op_id: 'op1' } };
    mockActivitySvc.getActivities.mockResolvedValue({
      rows: [
        activityRow('a1', 'update', { ...survey, door_survey: { note: 'Use the side gate', issues: ['Transit'] } }),
        activityRow('a2', 'update', { ...survey, door_survey: null }),
      ],
    });
    fixture.detectChanges();
    await flush();
    const items = [...(fixture.nativeElement as HTMLElement).querySelectorAll('li')];
    expect(items[0]?.textContent).toContain('Use the side gate');
    expect(items[0]?.textContent).toContain('Transit');
    expect(items[1]?.textContent).not.toContain('Issues');
  });

  // S7:UI-6: a changed event time was shown as the stored text, in UTC.
  it("shows a changed event time on the workspace's clock, with the zone named", async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.timezone': 'America/Los_Angeles' });
    const changes = {
      start_time: { from: '2027-08-01T04:00:00.000Z', to: '2027-08-01T05:00:00.000Z' },
      end_time: { from: null, to: '2027-08-01T07:00:00.000Z' },
    };
    mockActivitySvc.getActivities.mockResolvedValue({
      rows: [activityRow('a1', 'update', { entity: 'events', metadata: { name: 'Rally', changes } })],
    });
    fixture.detectChanges();
    await flush();
    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('start time from July 31, 2027, 9:00 PM PDT to July 31, 2027, 10:00 PM PDT');
    expect(text).toContain('set end time to August 1, 2027, 12:00 AM PDT');
  });
});
