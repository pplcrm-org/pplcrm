import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { unsavedChangesGuard } from '../../../services/unsaved-changes-guard';
import { PersonsService } from '../../persons/services/persons-service';
import { CompaniesService } from '../services/companies-service';
import { CompanyForm } from './company-form';

const stored: Record<string, Record<string, string>> = {
  '1': { id: '1', name: 'Acme', notes: 'about Acme' },
  '2': { id: '2', name: 'Beta', notes: 'about Beta' },
};

/** Real router and real leave check: going from one company's edit page straight to another's (F5:REC-3). */
describe('CompanyForm when the address changes to another company', () => {
  let companies: Record<'getById' | 'update' | 'checkNameExists' | 'triggerRefresh', ReturnType<typeof vi.fn>>;
  let choose: ReturnType<typeof vi.fn>;
  let harness: RouterTestingHarness;
  let form: CompanyForm;

  beforeEach(async () => {
    companies = {
      getById: vi.fn(async (id: string) => stored[id]),
      update: vi.fn().mockResolvedValue({}),
      checkNameExists: vi.fn().mockResolvedValue(false),
      triggerRefresh: vi.fn(),
    };
    choose = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [{ path: 'companies/:id/edit', component: CompanyForm, canDeactivate: [unsavedChangesGuard] }],
          withComponentInputBinding(),
        ),
        { provide: CompaniesService, useValue: companies },
        {
          provide: PersonsService,
          useValue: { countByCompanyId: vi.fn().mockResolvedValue(0), triggerRefresh: vi.fn() },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { choose } },
      ],
    });
    harness = await RouterTestingHarness.create();
    form = await harness.navigateByUrl('/companies/1/edit', CompanyForm);
    await harness.fixture.whenStable();
  });

  const typeNotes = (text: string): void => {
    form['form'].notes().value.set(text);
    form['form'].notes().markAsDirty();
    harness.detectChanges();
  };
  const goToSecond = async (): Promise<void> => {
    await harness.navigateByUrl('/companies/2/edit');
    await harness.fixture.whenStable();
    harness.detectChanges();
  };

  it('shows the second company and saves only that one', async () => {
    await goToSecond();
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toContain('Beta');
    expect(form['payload']()).toMatchObject({ name: 'Beta', notes: 'about Beta' });
    typeNotes('new text');
    await form['save'](undefined, true);
    expect(companies.update.mock.calls).toEqual([['2', { notes: 'new text' }]]);
  });

  it('saves the typed text to the first company when the user chooses to save on leaving', async () => {
    typeNotes('new text');
    choose.mockResolvedValue('save');
    await goToSecond();
    expect(companies.update.mock.calls).toEqual([['1', { notes: 'new text' }]]);
    expect(form['payload']().notes).toBe('about Beta');
  });

  it('stays on the second company when a save of the first one finishes later', async () => {
    let finishSave: () => void = () => undefined;
    companies.update.mockReturnValue(new Promise<void>((resolve) => (finishSave = resolve)));
    typeNotes('new text');
    choose.mockResolvedValue('discard');
    const saving = form['save']();
    await goToSecond();
    typeNotes('about the second');
    finishSave();
    await saving;
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/companies/2/edit');
    expect(form['payload']().notes).toBe('about the second');
    expect(form['unsavedChanges'].dirtyCount()).toBe(1);
  });

  it('drops the typed text, and does not ask about it again, when the user discards it', async () => {
    typeNotes('new text');
    choose.mockResolvedValue('discard');
    await goToSecond();
    expect(form['unsavedChanges'].dirtyCount()).toBe(0);
    await harness.navigateByUrl('/companies/1/edit');
    expect(choose).toHaveBeenCalledTimes(1);
    expect(companies.update).not.toHaveBeenCalled();
  });

  it('stays on the first company, with the typed text, when the user keeps editing', async () => {
    typeNotes('new text');
    choose.mockResolvedValue(null);
    await goToSecond();
    expect(TestBed.inject(Router).url).toBe('/companies/1/edit');
    expect(form['payload']()).toMatchObject({ name: 'Acme', notes: 'new text' });
  });
});
