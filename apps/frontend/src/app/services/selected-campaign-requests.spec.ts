import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CanvassingService } from '@experiences/canvassing/services/canvassing-service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { EventsFrontendService } from '@experiences/events/services/events-frontend-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { NewslettersService } from '@experiences/newsletters/services/newsletters-service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { EMPTY } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TokenService } from './api/token-service';
import { CampaignContextService } from './campaign-context.service';
import { ErrorService } from './error.service';

/** The user's stored choice on the server is the election, not the office. */
const CONTEXT = {
  campaigns: [
    { id: '1', name: 'Office', kind: 'office', status: 'active' },
    { id: '2', name: 'Election 2026', kind: 'election', status: 'active' },
  ],
  active_campaign_id: '2',
};

interface Call {
  path: string;
  input: unknown;
  options: unknown;
}

/** Stands in for the tRPC client: records every call and answers with `answer(path)`. */
function recordingApi(calls: Call[], answer: (path: string) => unknown): unknown {
  const at = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => at(path ? `${path}.${String(key)}` : String(key)),
      apply: (_target, _self, [input, options]: unknown[]) => {
        calls.push({ path: path.replace(/\.(query|mutate)$/, ''), input, options });
        return Promise.resolve(answer(path));
      },
    });
  return at('');
}

/**
 * Opening a page directly (a reload, a bookmark, the command palette) runs no code that loads the
 * selected campaign first. A service that read it anyway sent no campaign, and the server then filed
 * the new record under the office and listed the records of every campaign.
 * (S7:UI-3, F2:OPS-6, S1:SCOPE-1, S1:SCOPE-6, S1:SCOPE-2, C1:FIELD-12, S1:SCOPE-3)
 */
describe('requests sent before anything loaded the selected campaign', () => {
  let calls: Call[];

  beforeEach(() => {
    calls = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorService, useValue: { handle: vi.fn() } },
        { provide: TokenService, useValue: { getAuthToken: vi.fn().mockReturnValue('token') } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/', events: EMPTY } },
      ],
    });
  });

  /** The real service, and the real campaign context behind it, with only the network replaced. */
  function use<T extends object>(type: new () => T): T {
    const api = recordingApi(calls, (path) =>
      path.startsWith('campaigns.getContext') ? CONTEXT : { id: '9', rows: [], count: 0 },
    );
    Object.assign(TestBed.inject(CampaignContextService), { api });
    return Object.assign(TestBed.inject(type), { api });
  }
  const sent = (path: string) => calls.find((call) => call.path === path)?.input;

  const NEWSLETTER = { name: 'News', subject: 'Hello' } as Parameters<NewslettersService['add']>[0];
  const EVENT = { name: 'Rally' } as Parameters<EventsFrontendService['add']>[0];
  const DONATION_PAGE = { name: 'Give', form_type: 'donation' } as Parameters<FormsService['add']>[0];
  const FORM = { name: 'Sign up', type: 'signup' } as Parameters<FormsService['createForm']>[0];
  const LIST = { name: 'Supporters', object: 'people' } as Parameters<ListsService['add']>[0];
  const CUT = { doors_per_turf: 50 };
  const SIGN = { household_id: '7', source: 'manual' } as Parameters<DeliveriesRequestsService['add']>[0];
  const UPLOAD = { upload_handle: 'handle', mapping: {} };

  // Each call creates a record, or works on the records of one campaign.
  it.each<[string, string, () => Promise<unknown>]>([
    ['creates a newsletter', 'newsletters.create', () => use(NewslettersService).add(NEWSLETTER)],
    [
      'autosaves a new newsletter',
      'newsletters.create',
      () => use(NewslettersService).add(NEWSLETTER, { silent: true }),
    ],
    ['creates an event page', 'events.add', () => use(EventsFrontendService).add(EVENT)],
    ['creates a donation page', 'webForms.add', () => use(FormsService).add(DONATION_PAGE)],
    ['creates a form', 'webForms.create', () => use(FormsService).createForm(FORM)],
    ['creates a list', 'lists.add', () => use(ListsService).add(LIST)],
    ['previews a turf cut', 'canvassing.previewCut', () => use(CanvassingService).previewCut(CUT)],
    ['cuts turfs', 'canvassing.cutTurfs', () => use(CanvassingService).cutTurfs(CUT)],
    [
      'prepares a preset list to cut from',
      'canvassing.ensureUniverseList',
      () => use(CanvassingService).ensureUniverseList({ preset: 'supporters' }),
    ],
    [
      'reads the survey settings',
      'canvassing.getCompanionSettings',
      () => use(CanvassingService).getCompanionSettings(),
    ],
    ['adds a delivery request', 'deliveries.addRequest', () => use(DeliveriesRequestsService).add(SIGN)],
    [
      'adds delivery requests from a list',
      'deliveries.addRequestsFromList',
      () => use(DeliveriesRequestsService).addFromList({ list_id: '5', purpose: 'flyer' }),
    ],
    ['imports people', 'persons.import', () => use(PersonsService).import(UPLOAD)],
    ['imports households', 'households.import', () => use(HouseholdsService).import(UPLOAD)],
  ])('%s in the selected campaign', async (_what, path, run) => {
    await run();
    expect(sent(path)).toMatchObject({ campaign_id: '2' });
  });

  it.each<[string, string, () => Promise<unknown>]>([
    ['newsletters', 'newsletters.getAllWithCounts', () => use(NewslettersService).getAll()],
    ['event pages', 'events.getAll', () => use(EventsFrontendService).getAll()],
    ['event pages, archived ones included', 'events.getAll', () => use(EventsFrontendService).getAllArchived()],
    ['forms', 'webForms.list', () => use(FormsService).listForms()],
    ['donation pages', 'webForms.getAllWithCounts', () => use(FormsService).getAll()],
    ['lists', 'lists.getAllWithCounts', () => use(ListsService).getAll()],
    ['delivery requests', 'deliveries.getAllRequests', () => use(DeliveriesRequestsService).getAll({ limit: 10 })],
    ['delivery request counts', 'deliveries.getRequestCounts', () => use(DeliveriesRequestsService).getStatusCounts()],
    [
      'delivery requests ready to go out',
      'deliveries.getReadyCount',
      () => use(DeliveriesRequestsService).getReadyCount(),
    ],
  ])('reads the %s of the selected campaign', async (_what, path, run) => {
    await run();
    expect(sent(path)).toMatchObject({ campaignId: '2' });
  });

  it('keeps the campaign that the caller names', async () => {
    await use(DeliveriesRequestsService).add({ ...SIGN, campaign_id: '1' });
    expect(sent('deliveries.addRequest')).toMatchObject({ campaign_id: '1' });
  });

  it('loads the campaign once when several requests wait for it', async () => {
    const events = use(EventsFrontendService);
    await Promise.all([events.getAll(), events.getAll(), events.add(EVENT)]);
    expect(calls.filter((call) => call.path === 'campaigns.getContext')).toHaveLength(1);
  });

  it('shows no app-wide error message when an autosave cannot load the campaign', async () => {
    await use(NewslettersService).add(NEWSLETTER, { silent: true });
    expect(calls.find((call) => call.path === 'campaigns.getContext')?.options).toEqual({
      context: { skipErrorHandler: true },
    });
  });
});
