import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TRPCClientError } from '@trpc/client';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { PcMap } from '@uxcommon/components/map/map';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityService } from '../../../experiences/activity/services/activity.service';
import { AuthService } from '../../../auth/auth-service';
import { OrgModeService } from '../../../services/org-mode.service';
import { CanvassingService, type TurfDetail, type TurfDoor } from '../services/canvassing-service';
import { JoinCodesService } from '../../volunteer-access/services/join-codes-service';
import { TurfDetailPage } from './turf-detail-page';

/**
 * One door, spelled out enough that the walking order has something to sort on: a street,
 * a house number whose parity decides which side it is on, and the stored order the cutter
 * wrote. Coordinates are spread far enough apart that path simplification keeps them.
 */
function door(over: Partial<TurfDoor> & Pick<TurfDoor, 'household_id' | 'street' | 'street_num' | 'walk_order'>) {
  return {
    address: `${over.street_num} ${over.street}`,
    apt: null,
    attempts: 0,
    last_canvasser: null,
    last_knocked_at: null,
    last_outcome: null,
    last_response: null,
    lat: 45.4,
    lng: -75.7,
    residents: [],
    status: 'not_yet' as const,
    survey_notes: [],
    ...over,
  } satisfies TurfDoor;
}

/**
 * Two streets, both with doors on either side of the road and a mix of statuses.
 *
 * Alder St starts on the even side (218 is the lowest stored order), so the walk goes up the
 * evens and back down the odds. Birch Rd starts on the odd side. Neither order is the stored
 * `walk_order`, which is the whole point: the page must show the derived order, not that.
 */
const DOORS: TurfDoor[] = [
  door({ household_id: 'a218', street: 'Alder St', street_num: '218', walk_order: 1, lat: 45.4, lng: -75.7 }),
  door({ household_id: 'a220', street: 'Alder St', street_num: '220', walk_order: 2, lat: 45.402, lng: -75.7 }),
  door({
    household_id: 'a221',
    street: 'Alder St',
    street_num: '221',
    walk_order: 3,
    lat: 45.403,
    lng: -75.706,
    status: 'conversation',
  }),
  door({ household_id: 'a219', street: 'Alder St', street_num: '219', walk_order: 4, lat: 45.4, lng: -75.703 }),
  door({ household_id: 'b5', street: 'Birch Rd', street_num: '5', walk_order: 5, lat: 45.41, lng: -75.72 }),
  door({
    household_id: 'b9',
    street: 'Birch Rd',
    street_num: '9',
    walk_order: 6,
    lat: 45.414,
    lng: -75.72,
    status: 'attempted',
    attempts: 1,
    last_outcome: 'no_answer',
  }),
  door({ household_id: 'b6', street: 'Birch Rd', street_num: '6', walk_order: 7, lat: 45.412, lng: -75.724 }),
];

/** Alder walks up the evens then back down the odds; Birch up the odds then back down the evens. */
const EXPECTED_ORDER = ['a218', 'a220', 'a221', 'a219', 'b5', 'b9', 'b6'];

function detail(overrides: Partial<TurfDetail> = {}): TurfDetail {
  return {
    id: 'turf-1',
    name: 'Turf 1',
    status: 'in_field',
    list_id: null,
    list_name: null,
    target_doors: null,
    campaign_name: 'Test campaign',
    boundary_name: 'W1',
    boundary_set_id: 'set-1',
    boundary_label: 'Ward',
    door_count: DOORS.length,
    attempted: 2,
    conversations: 1,
    last_activity_at: null,
    centroid_lat: 45.41,
    centroid_lng: -75.71,
    boundary: [
      { lat: 45.39, lng: -75.73 },
      { lat: 45.42, lng: -75.73 },
      { lat: 45.42, lng: -75.69 },
    ],
    canvassers: [],
    doors: DOORS,
    ...overrides,
  };
}

describe('TurfDetailPage', () => {
  let fixture: ComponentFixture<TurfDetailPage>;
  let component: TurfDetailPage;
  let svc: { getTurfDetail: ReturnType<typeof vi.fn> };

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(TurfDetailPage);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'turf-1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function text(): string {
    return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  }

  /** The door table's body rows, in the order they are rendered. */
  function bodyRows(): HTMLTableRowElement[] {
    const tables = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('table'));
    // The door table is the one numbering its rows; the roster table has no "#" column.
    const doorTable = tables.find((t) => t.querySelector('thead th')?.textContent?.trim() === '#');
    return doorTable ? Array.from(doorTable.querySelectorAll('tbody tr')) : [];
  }

  beforeEach(() => {
    svc = { getTurfDetail: vi.fn().mockResolvedValue(detail()) };

    TestBed.configureTestingModule({
      imports: [TurfDetailPage],
      providers: [
        provideRouter([]),
        { provide: CanvassingService, useValue: svc },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showWarn: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), prompt: vi.fn() } },
        { provide: OrgModeService, useValue: { term: () => 'Door knocking' } },
        {
          provide: JoinCodesService,
          useValue: { create: vi.fn(), getForCampaign: vi.fn().mockResolvedValue([]), qr: vi.fn() },
        },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    });
  });

  describe('the order the doors are shown in', () => {
    it('lists the doors in the derived walking order, not the stored one', async () => {
      await open();
      const addresses = bodyRows().map((r) => r.querySelectorAll('td')[1]?.textContent?.trim() ?? '');
      expect(addresses).toEqual(EXPECTED_ORDER.map((id) => DOORS.find((d) => d.household_id === id)?.address));
    });

    it('numbers the rows 1..N by the walking order', async () => {
      await open();
      const numbers = bodyRows().map((r) => r.querySelectorAll('td')[0]?.textContent?.trim() ?? '');
      expect(numbers).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    });

    it('keeps the walking order when a status filter narrows the table', async () => {
      await open();
      component['doorFilter'].set('not_yet');
      fixture.detectChanges();
      const numbers = bodyRows().map((r) => r.querySelectorAll('td')[0]?.textContent?.trim() ?? '');
      expect(numbers).toEqual(['1', '2', '4', '5', '7']);
    });
  });

  describe('the suggested walk drawn on the map', () => {
    it('draws one line per street and never joins two streets together', async () => {
      await open();
      const lines = component['polylines']();
      expect(lines.map((l) => l.id)).toEqual(['alder st', 'birch rd']);
      expect(lines.every((l) => l.dashed === true && l.variant === 'primary')).toBe(true);
    });

    it('leaves the doors that have already been knocked out of the line', async () => {
      await open();
      const alder = component['polylines']().find((l) => l.id === 'alder st');
      const talked = DOORS.find((d) => d.household_id === 'a221');
      expect(alder?.path.some((p) => p.lng === talked?.lng)).toBe(false);
    });

    it('numbers only the pins of doors still to walk', async () => {
      await open();
      const pins = component['markers']();
      expect(pins.find((p) => p.id === 'a218')?.label).toBe('1');
      expect(pins.find((p) => p.id === 'a221')?.label).toBeUndefined();
      expect(pins.find((p) => p.id === 'a218')?.tooltip).toContain('1 · 218 Alder St');
    });
  });

  // Item 312 of the browser test.
  it('names the approved requests as the source of a delivery outing', async () => {
    svc.getTurfDetail.mockResolvedValue(detail({ mode: 'delivery' }));
    await open();
    expect(text()).toMatch(/Cut from ?The approved requests/);
    expect(text()).not.toContain('Built by hand');
  });

  // G4-4: such a turf was called "Built by hand", and its refresh was switched off.
  describe('a turf cut from Everyone', () => {
    const everyone = { list_id: null, list_name: null, target_doors: 60 };
    const refreshButton = () =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
        b.textContent?.trim().startsWith('Refresh doors'),
      );

    it('says where its doors came from and offers the refresh', async () => {
      svc.getTurfDetail.mockResolvedValue(detail({ ...everyone, doors: [], door_count: 0 }));
      await open();
      expect(text()).toContain('Everyone, the whole workspace');
      expect(text().toLowerCase()).not.toContain('built by hand');
      expect(refreshButton()?.textContent?.trim()).toBe('Refresh doors from Everyone');
      expect(refreshButton()?.disabled).toBe(false);
    });

    it('refreshes after the question, which names Everyone', async () => {
      const refreshFromList = vi
        .fn()
        .mockResolvedValue({ added: 2, removed: 0, boundary_map_missing: false, left_out: 0 });
      Object.assign(svc, { refreshFromList });
      svc.getTurfDetail.mockResolvedValue(detail(everyone));
      await open();
      const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(true);
      await component['refreshFromList']();
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Re-read "Everyone"?' }));
      expect(refreshFromList).toHaveBeenCalledWith('turf-1');
    });

    it('control: a turf built by hand has no refresh', async () => {
      await open();
      expect(text()).toContain('Built by hand');
      expect(refreshButton()?.disabled).toBe(true);
    });
  });

  describe('what the statuses are called', () => {
    it('calls an unknocked door "To walk" and an unanswered one "No answer"', async () => {
      await open();
      expect(text()).toContain('To walk');
      expect(text()).toContain('No answer');
      expect(text()).toContain('Talked');
      expect(text()).not.toContain('Not yet knocked');
    });

    it('names the real result of a door that was refused or could not be reached, and filters by it', async () => {
      const results: Record<string, string> = { a218: 'refused', a220: 'inaccessible', a219: 'not_home' };
      const doors = DOORS.map((d) => {
        const outcome = results[d.household_id];
        return outcome ? { ...d, status: 'attempted' as const, attempts: 1, last_outcome: outcome } : d;
      });
      svc.getTurfDetail.mockResolvedValue(detail({ doors }));
      await open();
      const status = (id: string): string => {
        const row = bodyRows()[EXPECTED_ORDER.indexOf(id)];
        return row?.querySelectorAll('td')[3]?.textContent?.trim() ?? '';
      };
      expect(status('a218')).toBe('Refused');
      expect(status('a220')).toBe('Couldn’t reach');
      expect(status('a219')).toBe('No answer');
      expect(component['markers']().find((m) => m.id === 'a218')?.tooltip).toContain('Refused');

      const tabs = component['doorFilterTabs']().map((t) => [t.label, t.badge]);
      expect(tabs).toEqual([
        ['All doors', 7],
        ['Talked', 1],
        ['No answer', 2],
        ['Refused', 1],
        ['Couldn’t reach', 1],
        ['To walk', 2],
      ]);
      component['selectDoorFilter']('refused');
      fixture.detectChanges();
      expect(bodyRows().map((r) => r.querySelectorAll('td')[1]?.textContent?.trim())).toEqual(['218 Alder St']);
    });

    it('goes back to all doors when the last door with the chosen result is gone', async () => {
      await open();
      component['selectDoorFilter']('no_answer');
      svc.getTurfDetail.mockResolvedValue(detail({ doors: DOORS.filter((d) => d.status !== 'attempted') }));
      await component['load']();
      fixture.detectChanges();
      expect(bodyRows()).toHaveLength(DOORS.length - 1);
    });
  });

  // field-8: refreshing a retired outing took approved requests out of the pool.
  it('offers to refresh the doors of a turf in use, and not of a retired one', async () => {
    svc.getTurfDetail.mockResolvedValue(detail({ mode: 'delivery', status: 'assigned' }));
    await open();
    expect(text()).toContain('Refresh doors from the request pool');
    expect(text()).toContain('Retire turf');

    for (const over of [{ mode: 'delivery' as const }, { mode: 'canvass' as const, list_name: 'Ward 12' }]) {
      svc.getTurfDetail.mockResolvedValue(detail({ ...over, status: 'retired' }));
      await open();
      expect(text()).toContain('Print walk map');
      expect(text()).not.toContain('Refresh doors');
      expect(text()).not.toContain('Retire turf');
    }
  });

  describe('a retired turf', () => {
    const buttons = (): string[] =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).map(
        (b) => b.textContent?.trim() ?? '',
      );

    it('offers no canvassers, no join link and no QR', async () => {
      await open();
      expect(buttons()).toEqual(expect.arrayContaining(['Copy join link', 'Add canvassers', 'Show join QR']));

      svc.getTurfDetail.mockResolvedValue(detail({ status: 'retired' }));
      await open();
      for (const label of ['Copy join link', 'Add canvassers', 'Add a canvasser', 'Show join QR']) {
        expect(buttons()).not.toContain(label);
      }
    });

    it('does not open the join link when the address asks for it', async () => {
      svc.getTurfDetail.mockResolvedValue(detail({ status: 'retired' }));
      fixture = TestBed.createComponent(TurfDetailPage);
      fixture.componentRef.setInput('id', 'turf-1');
      fixture.componentRef.setInput('join', '1');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(text()).not.toContain('Volunteer join link');
      expect(TestBed.inject(JoinCodesService).create).not.toHaveBeenCalled();
    });

    it('is asked about as a step that cannot be undone', async () => {
      await open();
      const confirm = vi.mocked(TestBed.inject(ConfirmDialogService).confirm);
      confirm.mockResolvedValue(false);
      await component['retire']();
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'danger', message: expect.stringContaining('This cannot be undone.') }),
      );
    });
  });

  describe('a turf that does not load', () => {
    it('says it was not found when the server has no such turf for this person', async () => {
      svc.getTurfDetail.mockRejectedValue(
        new TRPCClientError('We couldn’t find that turf. It may have been retired.', {
          result: {
            error: {
              message: 'We couldn’t find that turf. It may have been retired.',
              code: -32004,
              data: { code: 'NOT_FOUND' },
            },
          },
        }),
      );
      await open();
      expect(text()).toContain('We couldn’t find this turf.');
      expect(text()).not.toContain('Try again');
    });

    it('offers Try again after any other failure, and opens the turf when that works', async () => {
      svc.getTurfDetail.mockRejectedValueOnce(new Error('lost'));
      await open();
      expect(text()).toContain('We couldn’t load this turf.');
      const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
      buttons.find((b) => b.textContent?.includes('Try again'))?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(bodyRows()).toHaveLength(DOORS.length);
    });
  });

  describe('copying the join link', () => {
    async function copyWith(writeText: () => Promise<void>): Promise<AlertService> {
      const codes = TestBed.inject(JoinCodesService);
      vi.mocked(codes.create).mockResolvedValue({ url: 'https://go.test/j/abc' } as never);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      await open();
      await component['copyJoinLink']();
      Reflect.deleteProperty(navigator, 'clipboard');
      return TestBed.inject(AlertService);
    }

    it('says it is copied only when it was', async () => {
      const alerts = await copyWith(() => Promise.resolve());
      expect(alerts.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Join link copied.'));
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('copies the newest link with room instead of creating one', async () => {
      const row = { turf_id: 'turf-1', status: 'active', expires_at: null, max_uses: 200, use_count: 0 };
      const codes = TestBed.inject(JoinCodesService);
      vi.mocked(codes.getForCampaign).mockResolvedValue([
        { ...row, id: '2', url: 'full', created_at: '2026-01-02T00:00:00Z', verified_count: 200 },
        { ...row, id: '1', url: 'with-room', created_at: '2026-01-01T00:00:00Z', verified_count: 5 },
      ] as never);
      const writeText = vi.fn().mockResolvedValue(undefined);
      await copyWith(writeText);
      expect(writeText).toHaveBeenCalledWith('with-room');
      expect(codes.create).not.toHaveBeenCalled();
    });

    it('points at the QR code when the clipboard refuses', async () => {
      const alerts = await copyWith(() => Promise.reject(new Error('denied')));
      expect(alerts.showError).toHaveBeenCalledWith(
        'We couldn’t copy the link. Choose Show join QR to share the code.',
      );
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });
  });

  describe('moving from one turf to another', () => {
    const settle = async (): Promise<void> => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    // F2:OPS-9
    it('shows the turf opened last when the earlier one answers later', async () => {
      await open();
      let late: (value: unknown) => void = () => undefined;
      svc.getTurfDetail.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
      const first = component['load']();
      svc.getTurfDetail.mockResolvedValue(detail({ id: 'turf-2', name: 'Turf 2' }));
      fixture.componentRef.setInput('id', 'turf-2');
      await settle();
      expect(text()).toContain('Turf 2');
      late(detail());
      await first;
      await settle();
      expect(component['detail']()?.id).toBe('turf-2');
    });

    // F2:OPS-9: the previous turf stayed on screen under the new turf's address.
    it('says the new turf did not load, instead of leaving the previous one on screen', async () => {
      await open();
      svc.getTurfDetail.mockRejectedValue(new Error('offline'));
      fixture.componentRef.setInput('id', 'turf-2');
      await settle();
      expect(text()).toContain('We couldn’t load this turf.');
      expect(bodyRows()).toEqual([]);
    });

    it('keeps the turf on screen when loading the same one again fails', async () => {
      await open();
      svc.getTurfDetail.mockRejectedValue(new Error('offline'));
      await component['load']();
      await settle();
      expect(bodyRows()).toHaveLength(DOORS.length);
    });

    // F2:OPS-9: until the next turf arrives, the buttons on screen belong to the one shown.
    it('renames, refreshes and retires the turf on screen, not the one being loaded', async () => {
      const actions = {
        updateTurf: vi.fn().mockResolvedValue({}),
        refreshFromList: vi.fn().mockResolvedValue({ added: 0, removed: 0 }),
        retire: vi.fn().mockResolvedValue({}),
      };
      Object.assign(svc, actions);
      const confirm = TestBed.inject(ConfirmDialogService);
      vi.mocked(confirm.confirm).mockResolvedValue(true);
      vi.mocked(confirm.prompt).mockResolvedValue('New name');
      svc.getTurfDetail.mockResolvedValue(detail({ list_name: 'Ward 12' }));
      await open();
      svc.getTurfDetail.mockReturnValue(new Promise(() => undefined));
      fixture.componentRef.setInput('id', 'turf-2');
      fixture.detectChanges();
      void component['rename']();
      void component['refreshFromList']();
      void component['retire']();
      await vi.waitFor(() => expect(actions.retire).toHaveBeenCalled());
      expect(actions.updateTurf).toHaveBeenCalledWith('turf-1', { name: 'New name' });
      expect(actions.refreshFromList).toHaveBeenCalledWith('turf-1');
      expect(actions.retire).toHaveBeenCalledWith('turf-1');
    });

    it('drops who is on the previous turf when their answer arrives late', async () => {
      const auth = TestBed.inject(AuthService);
      vi.spyOn(auth, 'getUserSignal').mockReturnValue(signal({ role: 'owner' }) as never);
      const live = (name: string) => ({
        now: [
          {
            shift_id: name,
            person_id: '1',
            name,
            doors: 0,
            distance_m: 0,
            last_ping_at: null,
            location_state: 'off',
            position: null,
            path: [],
          },
        ],
        earlier: [],
      });
      const answers = new Map<string, (value: unknown) => void>();
      Object.assign(svc, {
        getTurfLive: vi.fn((id: string) => new Promise((resolve) => answers.set(id, resolve))),
      });
      await open();
      svc.getTurfDetail.mockResolvedValue(detail({ id: 'turf-2', name: 'Turf 2' }));
      fixture.componentRef.setInput('id', 'turf-2');
      await settle();
      answers.get('turf-2')?.(live('Bo'));
      await settle();
      answers.get('turf-1')?.(live('Ann'));
      await settle();
      expect(component['liveNow']().map((c) => c.name)).toEqual(['Bo']);
    });
  });

  // F2:OPS-10: every live update moved the map back to show the whole turf.
  it('frames the map once for each turf, not after every live update', async () => {
    await open();
    const map = fixture.debugElement.query(By.directive(PcMap)).componentInstance as PcMap;
    expect(map.fitKey()).toBe('turf-1');
  });

  // C1:FIELD-11
  it('shows the note and the issues of a survey under its door', async () => {
    const doors = DOORS.map((d) =>
      d.household_id === 'a221'
        ? {
            ...d,
            survey_notes: [
              {
                person_name: 'Dana Lee',
                canvasser_name: 'Vic',
                recorded_at: '2026-08-01T12:00:00.000Z',
                note: 'Use the side gate',
                issues: ['Transit', 'Housing'],
              },
            ],
          }
        : d,
    );
    svc.getTurfDetail.mockResolvedValue(detail({ doors }));
    await open();
    expect(text()).toContain('Use the side gate');
    expect(text()).toContain('Transit, Housing');
    expect(text()).toContain('Survey of Dana Lee by Vic, ');
  });

  // C1:FIELD-9: a sign left at a door read "Knocked, no answer", and lowered a contact rate.
  it('says a sign was delivered, and gives a delivery turf no contact rate', async () => {
    const doors = DOORS.map((d) => (d.household_id === 'b9' ? { ...d, last_outcome: 'delivered' } : d));
    svc.getTurfDetail.mockResolvedValue(detail({ mode: 'delivery', doors }));
    await open();
    expect(text()).toContain('Delivered');
    expect(text()).not.toContain('No answer');
    expect(text()).not.toContain('contact rate');
    expect(component['markers']().find((m) => m.id === 'b9')?.tooltip).toContain('Delivered');
  });

  it('neither retires nor refreshes the turf when the user cancels', async () => {
    const actions = { refreshFromList: vi.fn(), retire: vi.fn(), updateTurf: vi.fn() };
    Object.assign(svc, actions);
    const dialog = TestBed.inject(ConfirmDialogService);
    vi.mocked(dialog.confirm).mockResolvedValue(false);
    vi.mocked(dialog.prompt).mockResolvedValue(null);
    svc.getTurfDetail.mockResolvedValue(detail({ list_name: 'Ward 12' }));
    await open();
    await component['retire']();
    await component['refreshFromList']();
    await component['rename']();
    expect(dialog.confirm).toHaveBeenCalledTimes(2);
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
  });
});
