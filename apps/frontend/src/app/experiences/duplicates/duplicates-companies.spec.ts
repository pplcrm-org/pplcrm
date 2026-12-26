import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CompaniesService } from '@experiences/companies/services/companies-service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { DuplicatesService } from './services/duplicates-service';
import { CompanyDuplicatesComponent } from './duplicates-companies';

const company1 = { id: 'c1', name: 'Acme Corp', created_at: '2024-01-01T00:00:00Z' };
const company2 = { id: 'c2', name: 'Acme Corp', created_at: '2024-02-01T00:00:00Z' };

describe('CompanyDuplicatesComponent', () => {
  let component: CompanyDuplicatesComponent;
  let fixture: ComponentFixture<CompanyDuplicatesComponent>;
  let mockCompaniesSvc: any;
  let mockAlertSvc: any;
  let mockDialogSvc: any;
  let mockDuplicatesSvc: any;

  beforeEach(async () => {
    mockCompaniesSvc = {
      getPotentialDuplicates: vi.fn().mockResolvedValue({
        groups: [{ reason: 'Same name', group_key: 'gk1', companies: [company1, company2] }],
        total: 1,
      }),
      mergeCompanies: vi.fn().mockResolvedValue({ id: 'c1' }),
      triggerRefresh: vi.fn(),
    };

    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    mockDuplicatesSvc = {
      getSweepInfo: vi.fn().mockResolvedValue({ lastSweepAt: null, queueCount: 1 }),
      countQueue: vi.fn().mockResolvedValue(1),
      dismissGroups: vi.fn().mockResolvedValue(undefined),
      restoreGroups: vi.fn().mockResolvedValue(undefined),
    };

    await TestBed.configureTestingModule({
      imports: [CompanyDuplicatesComponent],
      providers: [
        provideRouter([]),
        { provide: CompaniesService, useValue: mockCompaniesSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: DuplicatesService, useValue: mockDuplicatesSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CompanyDuplicatesComponent);
    component = fixture.componentInstance;
  });

  it('should load company duplicate groups on init using the companies-specific raw group key', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockCompaniesSvc.getPotentialDuplicates).toHaveBeenCalledWith({ page: 1, pageSize: 10 });
    expect(component.groups()).toHaveLength(1);
    const [group] = component.groups();
    expect(group?.items).toEqual([company1, company2]);
    expect(group?.selectedTargetId).toBe('c1');
    expect(group?.selectedSourceId).toBe('c2');
  });

  it('should display the company name as its display name', () => {
    expect(component.getDisplayNameForId([company1, company2], 'c2')).toBe('Acme Corp');
    expect(component.getDisplayNameForId([company1, company2], undefined)).toBe('');
  });

  // S7:UI-4: these pages stay in memory and reload only when they are told to.
  it('reloads the Companies and People pages after a merge', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await component.mergeGroup(0);

    expect(mockCompaniesSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(PersonsService).refreshCount()).toBe(1);
  });

  it('should merge the selected company pair via mergeCompanies and remove the group', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    await component.mergeGroup(0);

    expect(mockCompaniesSvc.mergeCompanies).toHaveBeenCalledWith('c1', 'c2');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Merged into "Acme Corp"');
    expect(component.groups()).toEqual([]);
    expect(component.totalGroups()).toBe(0);
  });

  it('should report an entity-fetch error without throwing', async () => {
    mockCompaniesSvc.getPotentialDuplicates.mockRejectedValue(new Error('boom'));

    fixture.detectChanges();
    await fixture.whenStable();

    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('We couldn’t load the duplicates.');
    expect(component.isLoading()).toBe(false);
  });

  it('asks which record to keep when there are more than two, and offers the merge after the choice', async () => {
    mockCompaniesSvc.getPotentialDuplicates.mockResolvedValue({
      groups: [
        {
          reason: 'Matching Company Name: "Acme Corp"',
          group_key: 'gk1',
          companies: [company1, company2, { ...company2, id: 'c3', website: 'acme.example' }],
        },
      ],
      total: 1,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const buttons = (label: string): HTMLButtonElement[] =>
      [...page.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label);
    expect(buttons('Merge into one')[0]?.disabled).toBe(true);
    expect(page.textContent).toContain('Choose which record to keep and which to merge into it.');

    buttons('Keep')[0]?.click();
    buttons('Merge away')[2]?.click();
    fixture.detectChanges();
    expect(buttons('Merge into one')[0]?.disabled).toBe(false);
    expect(page.textContent).toContain('One record: Acme Corp · website filled in from the duplicate');
  });
});
