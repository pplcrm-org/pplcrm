import type { Type } from '@angular/core';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, type Routes } from '@angular/router';
import { of } from 'rxjs';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DonationPagesPageComponent } from '@experiences/donations/ui/donation-pages-page';
import { DonationReceiptsPageComponent } from '@experiences/donations/ui/donation-receipts-page';
import { PledgesGridComponent } from '@experiences/donations/ui/pledges-grid';
import { FormsPageComponent } from '@experiences/forms/ui/forms-page';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { NewslettersService } from '@experiences/newsletters/services/newsletters-service';
import { NewslettersPage } from '@experiences/newsletters/ui/newsletters-page';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { IssuesAdmin } from '@experiences/tags/ui/issues-admin';
import { TagAdminActions } from '@experiences/tags/ui/tag-admin-actions';
import { TagsAdmin } from '@experiences/tags/ui/tags-admin';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { TasksBoard } from '@experiences/tasks/ui/tasks-board';
import { TasksList } from '@experiences/tasks/ui/tasks-list';
import { TeamsService } from '@experiences/teams/services/teams-service';
import { TeamsGridComponent } from '@experiences/teams/ui/teams-grid';
import { UserAdminService } from '@experiences/users/services/useradmin-service';
import { UsersPageComponent } from '@experiences/users/ui/users-page';
import { WorkflowsService } from '@experiences/workflows/services/workflows-service';
import { WorkflowsGridComponent } from '@experiences/workflows/ui/workflows-grid';
import { AuthService } from '../auth/auth-service';
import { dashboardRoutes } from '../dashboard.routes';
import { CampaignContextService } from '../services/campaign-context.service';
import { DonationReceiptsService } from '../services/api/donation-receipts-service';
import { DonationsService } from '../services/api/donations-service';
import { TokenService } from '../services/api/token-service';
import { ConfirmDialogService } from '../services/shared-dialog.service';
import { UserService } from '../services/user.service';
import { WorkspaceCurrencyService } from '../shared/services/currency.service';
import { CachedPageShownService } from './cached-page-shown.service';

/** The read behind each page's rows. `rows` is what the server holds at the time. */
let rows: Record<string, unknown>[] = [];
const read = vi.fn();
const paged = () => read().then((r: unknown[]) => ({ rows: r, count: r.length }));
const alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() };
const refreshCount = signal(0);

/** Route key → page, and the signal that holds its rows. */
const PAGES: Array<{ key: string; page: Type<unknown>; rowsIn: string }> = [
  { key: 'tagsadminroot', page: TagsAdmin, rowsIn: 'rows' },
  { key: 'issuesadminroot', page: IssuesAdmin, rowsIn: 'rows' },
  { key: 'newslettersgridroot', page: NewslettersPage, rowsIn: 'rows' },
  { key: 'workflowsgridroot', page: WorkflowsGridComponent, rowsIn: 'rows' },
  { key: 'pledgesgridroot', page: PledgesGridComponent, rowsIn: 'pledges' },
  { key: 'donationpagespage', page: DonationPagesPageComponent, rowsIn: 'pages' },
  { key: 'donationreceiptspage', page: DonationReceiptsPageComponent, rowsIn: 'receipts' },
  { key: 'donationpagespage', page: DonationPagesPageComponent, rowsIn: 'pages' },
  { key: 'taskslistroot', page: TasksList, rowsIn: 'tasks' },
  { key: 'tasksboardroot', page: TasksBoard, rowsIn: 'tasks' },
  { key: 'teamsgridroot', page: TeamsGridComponent, rowsIn: 'teams' },
  { key: 'usersgridroot', page: UsersPageComponent, rowsIn: 'rows' },
  { key: 'formspageroot', page: FormsPageComponent, rowsIn: 'forms' },
];

/** Cached pages built on pc-datagrid, which reloads by itself (datagrid.kept-page.spec.ts). */
const DATAGRID_KEYS = [
  'persongridroot',
  'householdsgridroot',
  'companiesgridroot',
  'listsgridroot',
  'donationsgridroot',
  'donationsgridonetime',
];

function cachedKeys(routes: Routes): string[] {
  return routes.flatMap((r) => [
    ...(r.data?.['shouldReuse'] ? [String(r.data['key'])] : []),
    ...cachedKeys(r.children ?? []),
  ]);
}

describe('pages kept in the route cache', () => {
  it('every cached route refreshes one of the two known ways', () => {
    expect(cachedKeys(dashboardRoutes).sort()).toEqual([...PAGES.map((p) => p.key), ...DATAGRID_KEYS].sort());
  });

  describe.each(PAGES)('$key', ({ page, rowsIn }) => {
    const row = (id: string) => ({ id, name: id, status: 'todo', fields: [], submission_count: 0 });

    async function open() {
      TestBed.overrideComponent(page, { set: { template: '', imports: [] } });
      const fixture = TestBed.createComponent(page);
      fixture.detectChanges();
      await fixture.whenStable();
      const instance = fixture.componentInstance as Record<string, () => Array<{ id: string }>>;
      return { fixture, ids: () => instance[rowsIn]?.().map((r) => r.id) };
    }

    beforeEach(() => {
      vi.clearAllMocks();
      rows = [row('1')];
      read.mockImplementation(() => Promise.resolve(rows));
      const user = { id: 'u1', role: 'admin', tenant_slug: 'acme' };
      TestBed.configureTestingModule({
        providers: [
          { provide: AlertService, useValue: alerts },
          { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
          { provide: Router, useValue: { navigate: vi.fn(), url: '/forms' } },
          {
            provide: ActivatedRoute,
            useValue: { snapshot: { queryParamMap: convertToParamMap({}) }, queryParamMap: of(convertToParamMap({})) },
          },
          { provide: AuthService, useValue: { getUser: () => user, getUserSignal: () => signal(user) } },
          { provide: TokenService, useValue: {} },
          { provide: TagAdminActions, useValue: {} },
          { provide: WorkspaceCurrencyService, useValue: {} },
          { provide: UserService, useValue: { getUsers: () => Promise.resolve([]) } },
          {
            provide: CampaignContextService,
            useValue: {
              activeCampaignId: signal('1'),
              campaigns: signal([]),
              seatLabel: () => 'Ward',
              ensureLoaded: () => Promise.resolve(),
            },
          },
          {
            provide: SettingsService,
            useValue: {
              load: () => Promise.resolve(),
              loadOptional: () => Promise.resolve(),
              getValue: () => '',
              snapshotSignal: signal({}),
            },
          },
          {
            provide: TagsService,
            useValue: { refreshCount, getAdminList: read, countDistinctPeople: () => Promise.resolve(0) },
          },
          { provide: NewslettersService, useValue: { getAll: paged } },
          { provide: WorkflowsService, useValue: { refreshCount, list: paged } },
          { provide: DonationsService, useValue: { listPledges: read } },
          {
            provide: DonationReceiptsService,
            useValue: {
              listReceipts: read,
              listStatementRuns: () => Promise.resolve([]),
              getSettingsStatus: () => Promise.resolve(null),
            },
          },
          {
            provide: TasksService,
            useValue: { refreshCount, getAll: paged, getSummaryCounts: () => Promise.resolve(null) },
          },
          { provide: TeamsService, useValue: { refreshCount, getAll: paged } },
          {
            provide: UserAdminService,
            useValue: { refreshCount, getAll: paged, getSeatUsage: () => Promise.resolve(null) },
          },
          { provide: FormsService, useValue: { refreshCount, listForms: read } },
          { provide: ListsService, useValue: { getAllWithCounts: () => Promise.resolve({ rows: [] }) } },
        ],
      });
    });

    it('reads once when opened, and shows new rows when shown again', async () => {
      const { fixture, ids } = await open();
      await vi.waitFor(() => expect(ids()).toEqual(['1']));
      expect(read).toHaveBeenCalledTimes(1);

      rows = [row('1'), row('2')];
      TestBed.inject(CachedPageShownService).notify();
      fixture.detectChanges();

      await vi.waitFor(() => expect(ids()).toEqual(['1', '2']));
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('keeps its rows when the refresh fails', async () => {
      const { fixture, ids } = await open();
      await vi.waitFor(() => expect(ids()).toEqual(['1']));

      read.mockImplementation(() => Promise.reject(new Error('offline')));
      TestBed.inject(CachedPageShownService).notify();
      fixture.detectChanges();

      await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledTimes(1));
      expect(alerts.showError.mock.calls[0]?.[0]).toMatch(/^We couldn’t refresh .* may be out of date\.$/);
      expect(ids()).toEqual(['1']);
    });
  });
});
