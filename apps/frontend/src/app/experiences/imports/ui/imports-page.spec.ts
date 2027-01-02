import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, DefaultUrlSerializer, Router, convertToParamMap } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { BehaviorSubject } from 'rxjs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { ImportsPage } from './imports-page';
import { ImportsService } from '../services/imports-service';
import { PersonsService } from '../../persons/services/persons-service';
import { TasksService } from '../../tasks/services/tasks-service';
import { ExportsService } from '../../exports/services/exports-service';
import { AuthService } from '../../../auth/auth-service';
import { TokenService } from '../../../services/api/token-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import * as httpDownload from '../../../services/api/http-download';

vi.mock('../../../services/api/http-download', () => ({
  downloadWithAuthHeader: vi.fn(),
}));

const baseItem = {
  id: '1',
  fileName: 'contacts.csv',
  source: 'csv',
  tagName: 'Import 2026',
  tagMissing: false,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  processedAt: new Date('2026-01-01T00:05:00Z'),
  createdBy: { id: 'u1', name: 'Admin', email: 'admin@example.com' },
  insertedCount: 10,
  errorCount: 0,
  skippedCount: 0,
  mergedCount: 0,
  tagsApplied: ['Imported-20260101-0000'],
  rowCount: 10,
  householdsCreated: 3,
  contactCount: 10,
  householdCount: 3,
  companyCount: 0,
  taskCount: 0,
  donationCount: 0,
  issuedReceiptCount: 0,
  eventRegistrationCount: 0,
  campaignSubscriptionCount: 0,
  status: 'completed' as const,
  errorMessage: null,
  canDeleteContacts: true,
  sourceFileSize: 2048,
  canDownloadSource: true,
  canDownloadSkipped: false,
  ownedByOther: false,
};

const baseExportJob = {
  id: 'job-1',
  entity: 'people',
  file_name: 'people-export.csv',
  status: 'completed' as const,
  row_count: 42,
  error: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  downloadable: true,
  ownedByOther: false,
  createdBy: { name: 'Admin', email: 'admin@example.com' },
};

describe('ImportsPage', () => {
  let component: ImportsPage;
  let fixture: ComponentFixture<ImportsPage>;
  let mockImportsSvc: any;
  let mockExportsSvc: any;
  let mockAlertSvc: any;
  let mockTokenSvc: any;
  let mockDialogSvc: any;
  let mockRouter: any;
  /** The query of the page's address. */
  let address: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  /** The signed-in user the page reads `tenant_plan` from — the address-locating note's plan gate. */
  let userSignal: ReturnType<typeof signal<{ tenant_plan?: string; tenant_campaign_addon?: boolean } | null>>;
  let mockAuthSvc: any;

  beforeEach(async () => {
    vi.mocked(httpDownload.downloadWithAuthHeader).mockReset().mockResolvedValue(undefined);
    userSignal = signal<{ tenant_plan?: string; tenant_campaign_addon?: boolean } | null>({ tenant_plan: 'free' });
    mockAuthSvc = { getUserSignal: vi.fn(() => userSignal) };
    mockImportsSvc = {
      list: vi.fn().mockResolvedValue([baseItem]),
      delete: vi.fn().mockResolvedValue(true),
      abort: vi.fn(),
    };
    mockExportsSvc = {
      list: vi.fn().mockResolvedValue([baseExportJob]),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };
    mockTokenSvc = {
      getAuthToken: vi.fn().mockReturnValue('token-123'),
    };
    mockDialogSvc = {
      confirm: vi.fn().mockResolvedValue(true),
    };
    address = new BehaviorSubject(convertToParamMap({}));
    mockRouter = {
      url: '/imports',
      parseUrl: (url: string) => new DefaultUrlSerializer().parse(url),
      currentNavigation: () => null,
      // Opening a tab changes the address, and the page follows the address.
      navigate: vi.fn((_commands: unknown, extras?: { queryParams?: Record<string, string | null> }) => {
        if (extras?.queryParams) address.next(convertToParamMap(extras.queryParams));
        return Promise.resolve(true);
      }),
    };

    await TestBed.configureTestingModule({
      imports: [ImportsPage],
      providers: [
        { provide: ImportsService, useValue: mockImportsSvc },
        { provide: ExportsService, useValue: mockExportsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: TokenService, useValue: mockTokenSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: { queryParamMap: address } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
  });

  it("offers no delete button for a colleague's import, and says who can delete it", async () => {
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, ownedByOther: true }]);
    await component['load']();
    fixture.detectChanges();

    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('[aria-label="Delete this import"]')).toBeNull();
    expect(page.querySelector('[title*="an Admin or Owner, can download or delete"]')?.textContent).toContain(
      'Owner only',
    );
  });

  it('should load imports on creation and expose the item count', async () => {
    await fixture.whenStable();

    expect(mockImportsSvc.list).toHaveBeenCalled();
    expect(component['items']()).toEqual([baseItem]);
    expect(component['itemCount']()).toBe(1);
  });

  // The toast of a failed first load disappeared, and left a table that looked empty.
  it.each([
    ['imports', 'We couldn’t load your imports.'],
    ['exports', 'We couldn’t load your exports.'],
  ])('says on the page that the %s could not be loaded, and loads them again', async (tab, message) => {
    fixture.destroy();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const list = tab === 'imports' ? mockImportsSvc.list : mockExportsSvc.list;
    list.mockRejectedValueOnce(new Error('Network down'));
    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
    component['switchTab'](tab);
    const shown = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(shown.querySelector('[role=alert]')?.textContent ?? '').toContain(message);
    });
    expect(shown.textContent).not.toMatch(/No (imports|exports) yet/);
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    [...shown.querySelectorAll('button')].find((b) => b.textContent?.includes('Try again'))?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(shown.querySelector('[role=alert]')).toBeNull();
    });
  });

  it('should compute the this-year summary sentence counts', async () => {
    await fixture.whenStable();

    expect(component['importsThisYear']()).toBe(
      baseItem.processedAt.getFullYear() === new Date().getFullYear() ? 1 : 0,
    );
  });

  it('should open the delete dialog and populate pendingDelete', async () => {
    await fixture.whenStable();
    const dialog = { show: vi.fn(), close: vi.fn() } as unknown as ModalShell;

    component['openDeleteDialog'](baseItem, dialog);

    expect(component['pendingDelete']()).toEqual(baseItem);
    expect(dialog.show).toHaveBeenCalled();
  });

  it('says that issued receipts of the people to delete are kept, and does not call the deletion impossible', async () => {
    await fixture.whenStable();
    const item = { ...baseItem, donationCount: 1, issuedReceiptCount: 2 };

    const dialog = { show: vi.fn(), close: vi.fn() } as unknown as ModalShell;

    component['openDeleteDialog'](item, dialog);
    fixture.detectChanges();

    const shown = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(shown).toContain(
      '1 donation would be kept but would no longer be linked to a donor. ' +
        '2 issued donation receipts would be kept, with the donor’s name and address as issued.',
    );
    expect(shown).not.toContain('can’t be deleted');
  });

  it('should reset checkbox selections when the delete dialog is closed', async () => {
    await fixture.whenStable();
    const dialog = { show: vi.fn(), close: vi.fn() } as unknown as ModalShell;

    component['openDeleteDialog'](baseItem, dialog);
    component['deletePeople'].set(true);
    component['deleteHouseholds'].set(true);

    component['closeDeleteDialog'](dialog);

    expect(dialog.close).toHaveBeenCalled();
    expect(component['pendingDelete']()).toBeNull();
    expect(component['deletePeople']()).toBe(false);
    expect(component['deleteHouseholds']()).toBe(false);
  });

  it('should delete the pending import with selected options and reload the list', async () => {
    await fixture.whenStable();
    const dialog = { show: vi.fn(), close: vi.fn() } as unknown as ModalShell;
    component['openDeleteDialog'](baseItem, dialog);
    component['deletePeople'].set(true);
    component['deleteTasks'].set(true);
    mockImportsSvc.list.mockClear();
    mockImportsSvc.list.mockResolvedValue([]);

    await component['confirmDelete'](dialog);

    expect(mockImportsSvc.delete).toHaveBeenCalledWith('1', {
      deletePeople: true,
      deleteHouseholds: false,
      deleteCompanies: false,
      deleteTasks: true,
    });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Import deleted');
    expect(mockImportsSvc.list).toHaveBeenCalled();
    expect(dialog.close).toHaveBeenCalled();
    expect(component['deleting']()).toBe(false);
  });

  it('should show an error alert and keep the dialog open when delete fails', async () => {
    await fixture.whenStable();
    const dialog = { show: vi.fn(), close: vi.fn() } as unknown as ModalShell;
    component['openDeleteDialog'](baseItem, dialog);
    mockImportsSvc.delete.mockRejectedValue(new Error('Import in use'));

    await component['confirmDelete'](dialog);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Import in use');
    expect(dialog.close).not.toHaveBeenCalled();
    expect(component['deleting']()).toBe(false);
  });

  it('should poll only while an import is pending or processing, and stop once none are left', async () => {
    fixture.destroy();
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval');
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, status: 'processing' }]);

    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
    await fixture.whenStable();
    fixture.detectChanges(); // flush the polling effect

    expect(component['hasActiveImports']()).toBe(true);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 4000);

    // A refresh finds every import finished: the effect stops the interval.
    clearIntervalSpy.mockClear();
    component['items'].set([{ ...baseItem, status: 'completed' }]);
    fixture.detectChanges();

    expect(component['hasActiveImports']()).toBe(false);
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  // P2:FE-7: the People page stays in memory and does not know about the import.
  it('reloads the People page when a listed import ends, also after this page is closed', async () => {
    const people = TestBed.inject(PersonsService);
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, source: 'persons', status: 'processing' }]);
    await component['pollStep']();
    expect(people.refreshCount()).toBe(0);
    vi.useFakeTimers();
    await component['pollStep']();
    fixture.destroy();
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, source: 'persons', status: 'completed' }]);
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    expect(people.refreshCount()).toBe(1);
  });

  it('reloads the People page when the people of an import are deleted', async () => {
    await fixture.whenStable();
    const dialog = { show: vi.fn(), close: vi.fn() } as unknown as ModalShell;
    component['openDeleteDialog'](baseItem, dialog);
    component['deletePeople'].set(true);
    await component['confirmDelete'](dialog);
    expect(TestBed.inject(PersonsService).refreshCount()).toBe(1);
    expect(TestBed.inject(TasksService).refreshCount()).toBe(0);
  });

  it('should not start polling when nothing in the list is active', async () => {
    fixture.destroy();
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, status: 'completed' }]);

    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
    await fixture.whenStable();
    fixture.detectChanges();

    expect(setIntervalSpy).not.toHaveBeenCalledWith(expect.any(Function), 4000);
  });

  it('should replace the list with the latest server state on each poll step', async () => {
    await fixture.whenStable();
    mockImportsSvc.list.mockClear();
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, status: 'completed', insertedCount: 99 }]);

    await component['pollStep']();

    expect(mockImportsSvc.list).toHaveBeenCalled();
    expect(component['items']()).toEqual([{ ...baseItem, status: 'completed', insertedCount: 99 }]);
  });

  it('should show live progress for a processing import once the row count is known', async () => {
    fixture.destroy();
    mockImportsSvc.list.mockResolvedValue([
      { ...baseItem, status: 'processing', rowCount: 200, insertedCount: 40, skippedCount: 6, errorCount: 4 },
    ]);

    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
    await fixture.whenStable();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('50 of 200 rows');
    const bar = el.querySelector('progress[aria-label="Rows imported"]') as HTMLProgressElement | null;
    expect(bar).toBeTruthy();
    expect(bar?.max).toBe(200);
    expect(bar?.value).toBe(50);
  });

  it('should show a counting state, not a 0-of-0 bar, while the row count is unknown', async () => {
    fixture.destroy();
    mockImportsSvc.list.mockResolvedValue([
      { ...baseItem, status: 'processing', rowCount: 0, insertedCount: 0, skippedCount: 0, errorCount: 0 },
    ]);

    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
    await fixture.whenStable();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Counting rows');
    expect(el.textContent).not.toContain('0 of 0');
    expect(el.querySelector('progress[aria-label="Rows imported"]')).toBeNull();
    // The File cell must not claim "0 rows" while the job is still counting.
    expect(el.textContent).not.toContain('0 rows');
  });

  it('offers the reasons of an import that skipped nothing but left something out of a row', async () => {
    // accounts-public-8: a task imported without its assignee is not a skipped row or an error.
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, canDownloadSkipped: true }]);
    await component['load']();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Download reasons');
  });

  it('should abort in-flight requests and stop an active poll on destroy', async () => {
    fixture.destroy();
    mockImportsSvc.list.mockResolvedValue([{ ...baseItem, status: 'processing' }]);
    fixture = TestBed.createComponent(ImportsPage);
    component = fixture.componentInstance;
    await fixture.whenStable();
    fixture.detectChanges(); // flush the polling effect so an interval is running
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

    fixture.destroy();

    expect(mockImportsSvc.abort).toHaveBeenCalled();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('should navigate to the CSV import wizard', async () => {
    await fixture.whenStable();

    component['startNewImport']();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['/imports/new'], { queryParams: {} });
  });

  // Large files take the hand-off path (toast → History) and never render the wizard's
  // completion screen, so the address-locating disclosure must also live here: one quiet line
  // under the table while a recent completed people/households import created households, for
  // plans that include address locating.
  describe('address-locating (geocode pacing) note', () => {
    const recentQualifyingItem = {
      ...baseItem,
      source: 'persons',
      status: 'completed' as const,
      householdsCreated: 3,
      processedAt: new Date(Date.now() - 60 * 60 * 1000), // an hour ago
    };

    async function renderImportsTabWith(items: unknown[], plan: string): Promise<string> {
      fixture.destroy();
      userSignal.set({ tenant_plan: plan, tenant_campaign_addon: plan === 'movement' });
      mockImportsSvc.list.mockResolvedValue(items);
      fixture = TestBed.createComponent(ImportsPage);
      component = fixture.componentInstance;
      await fixture.whenStable();
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    }

    it('shows the note for a recent completed people import that created households, on a geocoding plan', async () => {
      const text = await renderImportsTabWith([recentQualifyingItem], 'movement');

      expect(component['showGeocodePacingNote']()).toBe(true);
      expect(text).toContain('We place imported addresses on the map');
    });

    it('says on Movement without the add-on that addresses are placed when a household is opened', async () => {
      await renderImportsTabWith([recentQualifyingItem], 'movement');
      userSignal.set({ tenant_plan: 'movement' });
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('when someone opens its household');
      expect(text).not.toContain('We place imported addresses on the map');
    });

    it('shows the note for a households import too', async () => {
      await renderImportsTabWith([{ ...recentQualifyingItem, source: 'households' }], 'movement');

      expect(component['showGeocodePacingNote']()).toBe(true);
    });

    it('stays silent on a plan below the geocoding tier — those imports skip geocoding by design', async () => {
      const text = await renderImportsTabWith([recentQualifyingItem], 'free');

      expect(component['showGeocodePacingNote']()).toBe(false);
      expect(text).not.toContain('We place imported addresses on the map');
    });

    it('stays silent when the import created no households (no addresses involved)', async () => {
      await renderImportsTabWith([{ ...recentQualifyingItem, householdsCreated: 0 }], 'movement');

      expect(component['showGeocodePacingNote']()).toBe(false);
    });

    it('stays silent for sources that never geocode (companies, tasks)', async () => {
      await renderImportsTabWith([{ ...recentQualifyingItem, source: 'companies' }], 'movement');

      expect(component['showGeocodePacingNote']()).toBe(false);
    });

    it('retires the note once the most recent qualifying import is older than the window', async () => {
      const old = { ...recentQualifyingItem, processedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) };
      await renderImportsTabWith([old], 'movement');

      expect(component['showGeocodePacingNote']()).toBe(false);
    });

    it('waits for the import to complete — a still-processing import shows progress, not the note', async () => {
      await renderImportsTabWith([{ ...recentQualifyingItem, status: 'processing' }], 'movement');

      expect(component['showGeocodePacingNote']()).toBe(false);
    });
  });

  describe('Exports tab', () => {
    it('should load export jobs the first time the Exports tab is opened', async () => {
      await fixture.whenStable();

      component['switchTab']('exports');
      TestBed.tick();
      await Promise.resolve();

      expect(mockExportsSvc.list).toHaveBeenCalled();
      expect(component['exportJobs']()).toEqual([baseExportJob]);
      expect(component['tab']()).toBe('exports');
    });

    // UX-24. The list stayed on "Processing" until the page was opened again.
    it('polls while an export is being prepared, and stops once it is ready', async () => {
      await fixture.whenStable();
      vi.useFakeTimers();
      mockExportsSvc.list.mockResolvedValue([{ ...baseExportJob, status: 'processing' }]);
      component['switchTab']('exports');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
      expect(component['hasActiveExports']()).toBe(true);

      mockExportsSvc.list.mockClear().mockResolvedValue([baseExportJob]);
      await vi.advanceTimersByTimeAsync(4000);
      TestBed.tick();
      expect(component['exportJobs']()).toEqual([baseExportJob]);
      expect(mockExportsSvc.list).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(20_000);
      vi.useRealTimers();
      expect(mockExportsSvc.list).toHaveBeenCalledTimes(1);
    });

    it('should identify jobs older than 30 days as expired', () => {
      const oldJob = { ...baseExportJob, created_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString() };
      const recentJob = { ...baseExportJob, created_at: new Date().toISOString() };

      expect(component['isExpired'](oldJob as never)).toBe(true);
      expect(component['isExpired'](recentJob as never)).toBe(false);
    });

    it('should download a completed, non-expired export job', async () => {
      await component['downloadExportJob'](baseExportJob as never);

      expect(httpDownload.downloadWithAuthHeader).toHaveBeenCalledWith(
        expect.stringContaining(`/api/exports/download/${baseExportJob.id}`),
        mockTokenSvc,
        baseExportJob.file_name,
      );
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });

    it('should refuse to download an expired export job', async () => {
      const expiredJob = {
        ...baseExportJob,
        created_at: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(),
      };

      await component['downloadExportJob'](expiredJob as never);

      expect(mockAlertSvc.showError).toHaveBeenCalledWith(
        'This export has expired. Exports are kept for 30 days. Export again to get a new file.',
      );
    });

    it('should not delete an export job when the confirmation dialog is dismissed', async () => {
      mockDialogSvc.confirm.mockResolvedValue(false);

      await component['deleteExportJob'](baseExportJob as never);

      expect(mockExportsSvc.delete).not.toHaveBeenCalled();
    });

    it('should delete an export job and reload the list after confirmation', async () => {
      await component['deleteExportJob'](baseExportJob as never);

      expect(mockExportsSvc.delete).toHaveBeenCalledWith(baseExportJob.id);
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Export deleted.');
    });

    it('should show an error alert when deleting an export job fails', async () => {
      mockExportsSvc.delete.mockRejectedValue(new Error('cannot delete'));

      await component['deleteExportJob'](baseExportJob as never);

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('We couldn’t delete the export. Try again.');
    });

    // Downloading and deleting an export are limited to the member who requested it plus
    // admins and owners, but the tab lists the whole workspace. The row must not offer a
    // button the server answers with a permission error.
    async function renderExportsTabWith(job: unknown): Promise<string> {
      mockExportsSvc.list.mockResolvedValue([job]);
      await fixture.whenStable();
      component['switchTab']('exports');
      TestBed.tick();
      await fixture.whenStable();
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).innerHTML;
    }

    it('should offer no download or delete button for a colleague’s export', async () => {
      const html = await renderExportsTabWith({ ...baseExportJob, downloadable: false, ownedByOther: true });

      expect(html).toContain('Owner only');
      expect(html).not.toContain('Download CSV');
      expect(html).not.toContain('Delete export');
    });

    it('should still offer the download and delete buttons for your own export', async () => {
      const html = await renderExportsTabWith(baseExportJob);

      expect(html).not.toContain('Owner only');
      expect(html).toContain('Download CSV');
      expect(html).toContain('Delete export');
    });

    it('should name the owner in the "Owner only" tooltip, and fall back when nobody is named', () => {
      expect(
        component['ownerOnlyHint']({ ...baseExportJob, createdBy: { id: 'u2', name: 'Rosa Diaz', email: null } }),
      ).toBe('Only Rosa Diaz, or a workspace admin, can download or delete this export.');
      expect(component['ownerOnlyHint']({ ...baseExportJob, createdBy: null })).toBe(
        'Only the member who requested this export, or a workspace admin, can download or delete it.',
      );
    });

    it('should toggle the "New export" guidance panel instead of opening a wizard', () => {
      expect(component['showNewExportInfo']()).toBe(false);

      component['toggleNewExportInfo']();
      expect(component['showNewExportInfo']()).toBe(true);

      component['goToPeopleGrid']();
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/people']);
    });
  });

  describe('numbers that are not known yet', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const tabText = (name: string): string | undefined =>
      Array.from(page().querySelectorAll('[role="tab"]'))
        .map((tab) => (tab.textContent ?? '').replace(/\s+/g, ' ').trim())
        .find((text) => text.startsWith(name));

    async function settle(): Promise<void> {
      await fixture.whenStable();
      fixture.detectChanges();
    }

    /** The page reads the imports as soon as it is made, so an answer set in a test needs a new page. */
    async function reopen(): Promise<void> {
      fixture.destroy();
      fixture = TestBed.createComponent(ImportsPage);
      component = fixture.componentInstance;
      await settle();
    }

    // F1:ADM-17
    it('gives no number of exports until they have been read', async () => {
      await settle();
      expect(tabText('Imports')).toMatch(/^Imports ?1$/);
      expect(tabText('Exports')).toBe('Exports');

      component['switchTab']('exports');
      TestBed.tick();
      await settle();
      expect(tabText('Exports')).toMatch(/^Exports ?1$/);
    });

    // F1:ADM-17
    it('does not say that there are no exports when they could not be read', async () => {
      mockExportsSvc.list.mockRejectedValue(new Error('offline'));
      await settle();
      component['switchTab']('exports');
      TestBed.tick();
      await settle();
      expect(tabText('Exports')).toBe('Exports');
      expect(page().textContent).not.toContain('No exports yet');
      expect(page().textContent).not.toContain('0 exports this year');
    });

    // F1:ADM-17
    it('does not say that there are no imports when they could not be read', async () => {
      mockImportsSvc.list.mockRejectedValue(new Error('offline'));
      await reopen();
      expect(tabText('Imports')).toBe('Imports');
      expect(page().textContent).not.toContain('No imports yet');
      expect(page().textContent).not.toContain('0 imports this year');
    });

    it('control: says that there are none once an empty list was read', async () => {
      mockImportsSvc.list.mockResolvedValue([]);
      mockExportsSvc.list.mockResolvedValue([]);
      await reopen();
      expect(tabText('Imports')).toMatch(/^Imports ?0$/);
      expect(page().textContent).toContain('No imports yet');
      component['switchTab']('exports');
      TestBed.tick();
      await settle();
      expect(tabText('Exports')).toMatch(/^Exports ?0$/);
      expect(page().textContent).toContain('No exports yet');
    });
  });
});
