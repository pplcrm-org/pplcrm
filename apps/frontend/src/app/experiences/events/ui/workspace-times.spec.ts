import { signal } from '@angular/core';
import type { Type } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { EventsService } from '../../../services/api/events-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PersonsService } from '../../persons/services/persons-service';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { ShiftFormComponent } from '../../shifts/ui/shift-form';
import { ShiftViewComponent } from '../../shifts/ui/shift-view';
import { EventsFrontendService } from '../services/events-frontend-service';
import { EventFormComponent } from './event-form';
import { EventViewComponent } from './event-view';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

/**
 * S7:UI-6, F2:OPS-7: event and shift times are typed and shown on the workspace's clock. These specs
 * run on a device in Toronto (vite.config.ts); the workspaces here are west and east of it.
 */
const WEST = 'America/Los_Angeles';
const EAST = 'Europe/Berlin';

const KINDS = [
  { kind: 'event', form: EventFormComponent, view: EventViewComponent, service: EventsFrontendService },
  { kind: 'shift', form: ShiftFormComponent, view: ShiftViewComponent, service: ShiftsService },
] as const;

describe.each(KINDS)('the times of an $kind', ({ form, view, service }) => {
  let api: Record<'getById' | 'add' | 'update', ReturnType<typeof vi.fn>>;
  let load: Mock<() => Promise<void>>;
  let alerts: Record<'showError' | 'showSuccess', ReturnType<typeof vi.fn>>;
  let fixture: ComponentFixture<unknown>;

  /** The settings arrive after the page opens, as on a reload of the page itself. */
  async function open(page: Type<unknown>, zone: string, stored?: { start_time: string; end_time: string }) {
    const snapshotSignal = signal<Record<string, unknown>>({});
    load.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      snapshotSignal.set({ 'organization.timezone': zone });
    });
    const lists = { getTicketTypes: async () => [], getRegistrations: async () => [] };
    const rosters = { getShiftsForEvent: async () => [] };
    TestBed.configureTestingModule({
      imports: [page],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { ...NO_ADDRESS_PARAMS, snapshot: { pathFromRoot: [], paramMap: { get: () => 'e-1' } } },
        },
        { provide: service, useValue: api },
        { provide: AlertService, useValue: alerts },
        { provide: PersonsService, useValue: {} },
        { provide: ActivityService, useValue: { getActivities: async () => ({ rows: [], totalCount: 0 }) } },
        { provide: ConfirmDialogService, useValue: {} },
        {
          provide: AuthService,
          useValue: {
            getUser: () => ({ tenant_slug: 'testorg' }),
            // No plan: the door check-in link panel on the event page loads nothing.
            getUserSignal: () => signal({ tenant_slug: 'testorg' }),
          },
        },
        { provide: SettingsService, useValue: { snapshotSignal, load } },
      ],
    }).overrideComponent(page, {
      set: {
        providers: [
          { provide: EventsService, useValue: lists },
          { provide: VolunteerService, useValue: rosters },
        ],
      },
    });
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    if (stored) api.getById.mockResolvedValue({ id: 'e-1', name: 'Rally', slug: 'rally', ...stored });
    fixture = TestBed.createComponent<unknown>(page);
    if (stored) fixture.componentRef.setInput('id', 'e-1');
    if (page === view) await load();
  }

  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const inputs = (): HTMLInputElement[] => [
    ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[type="datetime-local"]'),
  ];
  const shownTimes = (): string[] => inputs().map((input) => input.value);

  async function inputsShown(): Promise<void> {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(inputs()).toHaveLength(2);
    });
    fixture.detectChanges();
  }

  function type(index: number, value: string): void {
    const input = inputs()[index]!; // inputsShown() found both
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  }

  async function save(): Promise<boolean> {
    return (fixture.componentInstance as { save(): Promise<boolean> }).save();
  }

  const sent = (call: ReturnType<typeof vi.fn>): string[] => {
    const data = call.mock.lastCall?.at(-1) as { start_time: Date; end_time: Date };
    return [data.start_time.toISOString(), data.end_time.toISOString()];
  };

  beforeEach(() => {
    load = vi.fn<() => Promise<void>>();
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    api = { getById: vi.fn(), add: vi.fn().mockResolvedValue({ id: 'e-2' }), update: vi.fn().mockResolvedValue({}) };
    Object.assign(api, {
      triggerRefresh: vi.fn(),
      checkSlugUnique: vi.fn().mockResolvedValue({ unique: true }),
    });
  });

  it.each([
    [WEST, ['2027-08-01T15:00', '2027-08-01T17:00'], 'PDT'],
    [EAST, ['2027-08-02T00:00', '2027-08-02T02:00'], 'GMT+2'],
  ])('are shown in the form on the clock of a workspace in %s, which is named', async (zone, shown, name) => {
    await open(form, zone, { start_time: '2027-08-01T22:00:00Z', end_time: '2027-08-02T00:00:00Z' });
    await inputsShown();
    expect(shownTimes()).toEqual(shown);
    expect(text()).toContain(`Both times are in your workspace’s time zone, ${zone} (${name})`);
  });

  it.each([
    [WEST, '2027-08-01T22:00', '2027-08-02T01:00', '2027-08-02T05:00:00.000Z', '2027-08-02T08:00:00.000Z'],
    [EAST, '2027-08-01T23:00', '2027-08-02T01:00', '2027-08-01T21:00:00.000Z', '2027-08-01T23:00:00.000Z'],
    // Over the hour that is skipped, and over the one that is repeated.
    [WEST, '2027-03-14T01:00', '2027-03-14T04:00', '2027-03-14T09:00:00.000Z', '2027-03-14T11:00:00.000Z'],
    [WEST, '2027-11-07T00:00', '2027-11-07T03:00', '2027-11-07T07:00:00.000Z', '2027-11-07T11:00:00.000Z'],
    [EAST, '2027-03-28T01:00', '2027-03-28T04:00', '2027-03-28T00:00:00.000Z', '2027-03-28T02:00:00.000Z'],
  ])(
    'typed for a workspace in %s (%s to %s) are saved as the moments they mean',
    async (zone, start, end, ...moments) => {
      await open(form, zone);
      await inputsShown();
      type(0, start);
      type(1, end);
      const page = fixture.componentInstance as { payload: { update(change: (p: object) => object): void } };
      page.payload.update((p) => ({ ...p, name: 'Rally', slug: 'rally' }));
      expect(await save()).toBe(true);
      expect(sent(api.add)).toEqual(moments);
    },
  );

  // The start is the second 1:15 of that night, and both times have seconds the inputs do not show.
  it('are saved unchanged when they were not edited', async () => {
    const stored = { start_time: '2027-11-07T09:15:20.000Z', end_time: '2027-11-07T11:00:40.000Z' };
    await open(form, WEST, stored);
    await inputsShown();
    expect(shownTimes()).toEqual(['2027-11-07T01:15', '2027-11-07T03:00']);
    expect(await save()).toBe(true);
    expect(api.update).not.toHaveBeenCalled();

    type(1, '2027-11-07T04:00');
    expect(await save()).toBe(true);
    expect(sent(api.update)).toEqual([stored.start_time, '2027-11-07T12:00:00.000Z']);
  });

  it('cannot be typed while the zone of the workspace is not known', async () => {
    await open(form, WEST);
    load.mockRejectedValue(new Error('offline'));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text()).toContain('We couldn’t load your workspace’s time zone. Refresh the page to try again.');
    });
    expect(inputs()).toHaveLength(0);
  });

  it.each([
    [WEST, 'August 1, 2027, 3:00 PM PDT', 'August 1, 2027, 5:00 PM PDT'],
    [EAST, 'August 2, 2027, 12:00 AM GMT+2', 'August 2, 2027, 2:00 AM GMT+2'],
  ])('are shown on its page on the clock of a workspace in %s', async (zone, start, end) => {
    await open(view, zone, { start_time: '2027-08-01T22:00:00Z', end_time: '2027-08-02T00:00:00Z' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text()).toContain('Starts');
    });
    expect(text()).toContain(`Starts ${start} Ends ${end}`);
  });
});
