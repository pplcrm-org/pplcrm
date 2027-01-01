import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { OrgModeService } from '../../../services/org-mode.service';
import { CanvassingService } from '../services/canvassing-service';
import { AssignTurfsPage } from './assign-turfs-page';

const turf = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Turf ${id}`,
  door_count: 40,
  status: 'not_assigned',
  campaign_id: 'c1',
  canvassers: [],
  ...over,
});

const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  person_id: id,
  name,
  turfs: [],
  can_email: true,
  can_text: true,
  ...over,
});

const ADA = person('1', 'Ada');
const BEN = person('2', 'Ben', { can_text: false });
const CAM = person('3', 'Cam', { can_email: false, can_text: false });

describe('AssignTurfsPage', () => {
  let fixture: ComponentFixture<AssignTurfsPage>;
  let turfs: ReturnType<typeof turf>[];
  let people: ReturnType<typeof person>[];
  const svc = { getTurfs: vi.fn(), getAssignableVolunteers: vi.fn(), assign: vi.fn() };
  const alerts = { showError: vi.fn(), showInfo: vi.fn(), showSuccess: vi.fn() };
  const dialogs = { confirm: vi.fn() };

  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent?.replace(/\s+/g, ' ') ?? '';
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r));
      fixture.detectChanges();
    }
  };
  const press = async (label: string) => {
    const found = [...el().querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
    );
    if (!found) throw new Error(`No button "${label}" in: ${text()}`);
    found.click();
    await settle();
  };
  const tick = async (name: string) => {
    const row = [...el().querySelectorAll('pc-volunteer-picker li')].find((li) => li.textContent?.includes(name));
    row?.querySelector('input')?.click();
    await settle();
  };
  const open = async () => {
    fixture = TestBed.createComponent(AssignTurfsPage);
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    turfs = [turf('1'), turf('2'), turf('3', { canvassers: [{ person_id: '9', name: 'Zoe' }] })];
    people = [ADA, BEN, CAM];
    svc.getTurfs.mockImplementation(() => Promise.resolve(turfs));
    svc.getAssignableVolunteers.mockImplementation(() => Promise.resolve({ rows: people, total: people.length }));
    svc.assign.mockResolvedValue({ token: 't', sent: { email: true, sms: true, sms_limit_reached: false } });
    TestBed.configureTestingModule({
      imports: [AssignTurfsPage],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: alerts },
        { provide: CanvassingService, useValue: svc },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: OrgModeService, useValue: { term: () => 'Canvassing' } },
        {
          provide: CampaignContextService,
          useValue: {
            campaigns: () => [
              { id: 'c1', status: 'active' },
              { id: 'old', status: 'archived' },
            ],
          },
        },
      ],
    });
  });

  it('lists only the turfs that nobody walks yet, until asked for the others', async () => {
    turfs.push(turf('4', { status: 'retired' }), turf('5', { status: 'complete' }), turf('6', { campaign_id: 'old' }));
    await open();
    expect(text()).toContain('Assign 2 turfs');
    expect(text()).not.toMatch(/Turf [3456]/);

    el().querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    await settle();
    expect(text()).toContain('Assign 3 turfs');
    expect(text()).toContain('Zoe');
    expect(text()).not.toMatch(/Turf [456]/);
  });

  it('saves and sends nothing while people are being chosen', async () => {
    await open();
    await tick('Ada');
    await tick('Ben');
    expect(text()).toContain('1 of 2 turfs have canvassers.');
    await press('Next empty turf: Turf 2');
    await tick('Ada');
    expect(text()).toContain('2 of 2 turfs have canvassers.');
    expect(svc.assign).not.toHaveBeenCalled();
  });

  it('unticking a person, or removing them in the turf list, takes them off the turf', async () => {
    await open();
    await tick('Ada');
    await tick('Ada');
    expect(text()).toContain('0 of 2 turfs have canvassers.');
    await tick('Ben');
    await press('Remove Ben from Turf 1');
    expect(text()).toContain('0 of 2 turfs have canvassers.');
  });

  it('shows how each link travels, then sends one link per person and turf', async () => {
    await open();
    await tick('Ada');
    await tick('Ben');
    await press('Review and send links');
    expect(text()).toContain('Check before sending');
    expect(text()).toContain('Email and text');
    expect(text()).toContain('Email only');
    expect(svc.assign).not.toHaveBeenCalled();

    await press('Send 2 links');
    expect(svc.assign.mock.calls.map(([input]) => input)).toEqual([
      { turf_id: '1', team_id: null, volunteer_person_id: '1' },
      { turf_id: '1', team_id: null, volunteer_person_id: '2' },
    ]);
    expect(text()).toContain('2 links queued to send');
    const print = [...el().querySelectorAll('a')].find((a) => a.textContent?.includes('Print 1 walk sheet'));
    expect(print?.getAttribute('href')).toBe('/canvassing/print?turfs=1');
  });

  it('says who gets no text because the limit is reached', async () => {
    svc.assign.mockResolvedValueOnce({ token: 't', sent: { email: true, sms: false, sms_limit_reached: true } });
    svc.assign.mockResolvedValueOnce({ token: 't', sent: { email: false, sms: false, sms_limit_reached: true } });
    await open();
    await tick('Ada');
    await tick('Ben');
    await press('Review and send links');
    await press('Send 2 links');
    const row = (name: string) => [...el().querySelectorAll('tr, li')].find((r) => r.textContent?.includes(name));
    expect(row('Ada')?.textContent).toContain('It won’t go by text, because the text message limit is reached.');
    expect(row('Ben')?.textContent).toContain('the link can’t go by text, because the text message limit is reached');
    expect(text()).toContain('1 link queued to send');
  });

  it('does not add a person who has no email or mobile', async () => {
    await open();
    await tick('Cam');
    await tick('Ada');
    await press('Review and send links');
    expect(text()).toContain('No email, or mobile in Canada or the US, on file, so they are not added.');
    await press('Send 1 link');
    expect(svc.assign).toHaveBeenCalledTimes(1);
    expect(text()).toContain('1 link queued to send');
  });

  it('uses contact details added to the record since the person was chosen', async () => {
    await open();
    await tick('Cam');
    people = [person('3', 'Cam', { can_text: false })];
    await press('Review and send links');
    expect(svc.getAssignableVolunteers).toHaveBeenLastCalledWith({ everyone: true, person_ids: ['3'] });
    await press('Send 1 link');
    expect(svc.assign).toHaveBeenCalledTimes(1);
  });

  it('keeps going when one link fails, says so, and keeps that person chosen', async () => {
    svc.assign.mockRejectedValueOnce(new Error('boom'));
    await open();
    await tick('Ada');
    await tick('Ben');
    await press('Review and send links');
    await press('Send 2 links');
    expect(svc.assign).toHaveBeenCalledTimes(2);
    expect(text()).toContain('1 link queued to send');
    expect(text()).toContain('Not added.');

    await press('Assign more');
    await press('Review and send links');
    expect(text()).toContain('Send 1 link');
    expect(text()).toContain('Ada');
  });

  it('asks before leaving with people who were not added, and only then', async () => {
    dialogs.confirm.mockResolvedValue(false);
    await open();
    expect(fixture.componentInstance.canDeactivate()).toBe(true);
    await tick('Ada');
    expect(await fixture.componentInstance.canDeactivate()).toBe(false);
    expect(dialogs.confirm.mock.calls[0]?.[0].message).toContain('You chose 1 person for 1 turf');
  });

  it('says so when every turf has canvassers', async () => {
    turfs = [turf('3', { canvassers: [{ person_id: '9', name: 'Zoe' }] })];
    await open();
    expect(text()).toContain('Every turf has canvassers');
    await press('Show all turfs');
    expect(text()).toContain('Assign 1 turf');
  });

  it('offers another try when the turfs cannot be loaded', async () => {
    svc.getTurfs.mockRejectedValueOnce(new Error('offline'));
    await open();
    expect(text()).toContain('We couldn’t load the turfs.');
    await press('Try again');
    expect(text()).toContain('Assign 2 turfs');
  });

  describe('the volunteer list', () => {
    it('puts people without a turf first and names the turfs of the others', async () => {
      people = [person('1', 'Ada', { turfs: [{ id: '3', name: 'Turf 3' }] }), BEN];
      await open();
      const rows = [...el().querySelectorAll('pc-volunteer-picker li')].map((li) => li.textContent);
      expect(rows[0]).toContain('Ben');
      expect(rows[0]).toContain('No other turf');
      expect(rows[1]).toContain('Already on Turf 3');
    });

    it('does not let a person be added to a turf they are already on', async () => {
      people = [person('9', 'Zoe', { turfs: [{ id: '3', name: 'Turf 3' }] })];
      await open();
      el().querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
      await settle();
      await press('Add people to Turf 3');
      expect(el().querySelector<HTMLInputElement>('pc-volunteer-picker li input')?.disabled).toBe(true);
      expect(text()).toContain('Already on this turf');
    });

    it('offers everyone in People when no volunteer matches', async () => {
      people = [];
      await open();
      people = [ADA];
      await press('Search everyone in People');
      expect(svc.getAssignableVolunteers).toHaveBeenLastCalledWith({ everyone: true, search: undefined });
      expect(text()).toContain('Showing everyone in People.');
      expect(text()).toContain('Ada');
    });

    it('says when there are more people than it shows', async () => {
      svc.getAssignableVolunteers.mockResolvedValue({ rows: [ADA], total: 80 });
      await open();
      expect(text()).toContain('Showing 1 of 80. Type a name to find the others.');
    });
  });
});
