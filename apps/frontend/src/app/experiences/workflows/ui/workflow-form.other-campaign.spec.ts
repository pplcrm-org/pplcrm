import { CustomFieldsService } from '../../../services/custom-fields.service';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { EventsFrontendService } from '@experiences/events/services/events-frontend-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { WorkflowsService } from '../services/workflows-service';
import { WorkflowFormComponent } from './workflow-form';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

/**
 * A04-3. An automation belongs to the workspace and not to a campaign: the same automations are shown
 * whichever campaign is selected. The editor must recognise a stored list, form or event of any
 * campaign, and must not say that a record which still exists was not found.
 */
describe('editing an automation that uses records of a campaign that is not selected', () => {
  const OFFICE = '1';
  const ELECTION = '2';
  const NOT_FOUND = 'Saved choice not found. Choose again.';
  const NOT_YOURS = 'Not available in your campaign. Ask an administrator.';
  const CAMPAIGNS = [
    { id: OFFICE, name: 'Office', status: 'active', enddate: null },
    { id: ELECTION, name: 'Ward 4', status: 'active', enddate: '2027-06-01' },
  ];

  const row = (campaign_id: string, id: string, name: string, more: object = {}) => ({
    id,
    name,
    campaign_id,
    ...more,
  });
  const LISTS = [
    row(ELECTION, '20', 'Supporters', { object: 'people', is_dynamic: false }),
    row(OFFICE, '10', 'Office volunteers', { object: 'people', is_dynamic: false }),
  ];
  const FORMS = [row(OFFICE, '11', 'Contact us'), row(ELECTION, '21', 'Join us')];
  const EVENTS = [row(OFFICE, '12', 'Open house'), row(ELECTION, '22', 'Rally')];
  const ENDED_EVENTS = [row(OFFICE, '13', 'Town hall'), row(ELECTION, '23', 'Launch')];

  let role: string;
  let campaigns: typeof CAMPAIGNS;
  let formsFail: boolean;

  beforeEach(() => {
    role = 'admin';
    campaigns = CAMPAIGNS;
    formsFail = false;
  });

  /** Answers as the server does: an Editor of the office gets only its rows, whatever they ask for. */
  const answer = (rows: { campaign_id: string }[], campaignId?: string) => {
    const only = role === 'user' ? OFFICE : campaignId;
    const visible = rows.filter((r) => !only || r.campaign_id === only);
    return Promise.resolve({ rows: visible, count: visible.length });
  };

  /** The real service over a fake client, so the campaign it asks for is the one production sends. */
  function real<T extends object>(service: { prototype: T }, api: object, context: object): T {
    return Object.assign(Object.create(service.prototype) as T, {
      campaignContext: context,
      ac: new AbortController(),
      api,
    });
  }

  /** Opens the stored automation with the office selected; returns the page once its dropdowns are filled. */
  async function open(trigger_type: string, trigger_event_id: string, listId?: string) {
    const context = {
      ensureLoaded: () => Promise.resolve(),
      campaigns: signal(campaigns),
      activeCampaignId: signal(OFFICE),
      seatLabel: signal('Riding'),
    };
    const query = (rows: { campaign_id: string }[]) => ({
      query: (options: { campaignId?: string }) => answer(rows, options.campaignId),
    });
    const lists = real(ListsService, { lists: { getAllWithCounts: query(LISTS) } }, context);
    const forms = real(
      FormsService,
      {
        webForms: {
          getAllWithCounts: formsFail ? { query: () => Promise.reject(new Error('offline')) } : query(FORMS),
        },
      },
      context,
    );
    const events = real(
      EventsFrontendService,
      {
        events: {
          getAll: {
            query: (options: { campaignId?: string; includeArchived?: boolean }) =>
              answer(options.includeArchived ? ENDED_EVENTS : EVENTS, options.campaignId),
          },
        },
      },
      context,
    );
    const none = { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) };
    const steps = listId
      ? [{ kind: 'add_to_list', config: { list_id: listId }, delay_days: 0, delay_unit: 'days', subject: 'Hi' }]
      : [];
    const workflows = {
      getById: vi
        .fn()
        .mockResolvedValue({ name: 'Welcome', status: 'active', conditions: null, trigger_type, trigger_event_id }),
      getSteps: vi.fn().mockResolvedValue(steps),
      getEnrollments: vi.fn().mockResolvedValue([]),
      getEnrollmentCounts: vi.fn().mockResolvedValue({ total: 0, active: 0 }),
      getRuns: vi.fn().mockResolvedValue([]),
    };
    await TestBed.configureTestingModule({
      imports: [WorkflowFormComponent],
      providers: [
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        {
          provide: ActivityService,
          useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) },
        },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        {
          provide: CustomFieldsService,
          useValue: { fields: signal([]), load: () => Promise.resolve([]) },
        },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: ActivatedRoute, useValue: { ...NO_ADDRESS_PARAMS, snapshot: { paramMap: { get: () => 'wf-1' } } } },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role }) } },
        { provide: CampaignContextService, useValue: context },
      ],
    })
      .overrideComponent(WorkflowFormComponent, {
        set: {
          providers: [
            { provide: WorkflowsService, useValue: workflows },
            { provide: ShiftsService, useValue: none },
            { provide: TagsService, useValue: none },
            { provide: FormsService, useValue: forms },
            { provide: ListsService, useValue: lists },
            { provide: EventsFrontendService, useValue: events },
          ],
        },
      })
      .compileComponents();
    const fixture = TestBed.createComponent(WorkflowFormComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const selects = () =>
      Array.from(page.querySelector('[cdkDropList], .cdk-drop-list')?.querySelectorAll('select') ?? []);
    const shown = () => selects().map((select) => select.selectedOptions[0]?.textContent?.trim() ?? '');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(shown().length).toBeGreaterThan(0);
      expect(shown()).not.toContain('Loading…');
    });
    return { shown, options: () => Array.from(selects()[0]?.options ?? []).map((o) => o.textContent?.trim()) };
  }

  it('shows a list of the selected campaign by its name', async () => {
    expect((await open('list_joined', '10', '10')).shown()).toEqual(['Office volunteers', 'Office volunteers']);
  });

  it('names a list, form or event of another campaign with that campaign', async () => {
    const list = await open('list_joined', '20', '20');
    expect(list.shown()).toEqual(['Supporters — Ward 4', 'Supporters — Ward 4']);
    // The selected campaign's own lists come first.
    expect(list.options()).toEqual(['Any', 'Office volunteers', 'Supporters — Ward 4']);
    TestBed.resetTestingModule();
    expect((await open('web_form_submitted', '21')).shown()).toEqual(['Join us — Ward 4']);
    TestBed.resetTestingModule();
    expect((await open('event_registered', '22')).shown()).toEqual(['Rally — Ward 4']);
  });

  it('says that the other campaign is archived', async () => {
    campaigns = CAMPAIGNS.map((c) => (c.id === ELECTION ? { ...c, status: 'archived' } : c));
    expect((await open('list_joined', '20')).shown()).toEqual(['Supporters — Ward 4 (archived)']);
  });

  it('knows the saved event after it ended, and offers no other ended event', async () => {
    const editor = await open('event_registered', '13');
    expect(editor.shown()).toEqual(['Town hall (ended)']);
    expect(editor.options()).toEqual(['Any', 'Town hall (ended)', 'Open house', 'Rally — Ward 4']);
    TestBed.resetTestingModule();
    expect((await open('event_registered', '23')).shown()).toEqual(['Launch — Ward 4 (ended)']);
  });

  it('still says that a deleted list was not found', async () => {
    expect((await open('list_joined', '99', '99')).shown()).toEqual([NOT_FOUND, NOT_FOUND]);
  });

  it('does not tell an Editor to replace a choice of another campaign, and does not name it', async () => {
    role = 'user';
    campaigns = CAMPAIGNS.slice(0, 1);
    const editor = await open('list_joined', '20', '10');
    expect(editor.shown()).toEqual([NOT_YOURS, 'Office volunteers']);
    expect(editor.options()?.join()).not.toContain('Supporters');
  });

  it('says that the choices could not be loaded when their request failed', async () => {
    formsFail = true;
    expect((await open('web_form_submitted', '21')).shown()).toEqual([
      'We couldn’t load the choices. Reload the page to see this one.',
    ]);
  });

  it('shows the campaign of a date trigger, also after its end date was removed', async () => {
    const config = (campaign_id: string) => JSON.stringify({ days_before: 3, campaign_id, list_id: '20' });
    expect((await open('date_arrives', config(ELECTION))).shown()).toEqual([
      'Ward 4 — ends 2027-06-01',
      'Supporters — Ward 4',
    ]);
    TestBed.resetTestingModule();
    expect((await open('date_arrives', config(OFFICE))).shown()[0]).toBe('Office — no end date');
  });
});
