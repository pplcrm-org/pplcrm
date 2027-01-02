import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AuthService } from '../../../auth/auth-service';
import { CompaniesService } from '../services/companies-service';
import { CompanyForm } from './company-form';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

describe('CompanyForm', () => {
  const user = signal<{ role: string; tenant_plan: string }>({ role: 'owner', tenant_plan: 'movement' });
  let component: CompanyForm;
  let fixture: ComponentFixture<CompanyForm>;
  let mockCompaniesSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockConfirmDialogSvc: any;

  beforeEach(() => {
    user.set({ role: 'owner', tenant_plan: 'movement' });
    mockCompaniesSvc = {
      getById: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      triggerRefresh: vi.fn(),
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };

    mockRouter = {
      navigate: vi.fn(),
    };

    mockConfirmDialogSvc = {
      confirm: vi.fn().mockResolvedValue(true),
    };
  });

  afterEach(() => {
    history.replaceState({}, '');
  });

  async function createComponent() {
    await TestBed.configureTestingModule({
      imports: [CompanyForm],
      providers: [
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: CompaniesService, useValue: mockCompaniesSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: {} },
        { provide: ConfirmDialogService, useValue: mockConfirmDialogSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CompanyForm);
    component = fixture.componentInstance;
  }

  it('should initialize an empty form when there is no id (new mode)', async () => {
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['isNewMode']()).toBe(true);
    expect(mockCompaniesSvc.getById).not.toHaveBeenCalled();
    expect(component['payload']()).toEqual({
      name: '',
      description: '',
      website: '',
      industry: '',
      email: '',
      phone: '',
      notes: '',
    });
  });

  it('should load an existing company and populate the form in edit mode', async () => {
    const mockCompany = {
      id: 'c-1',
      name: 'Acme Corp',
      description: 'Widgets',
      website: 'https://acme.example.com',
      industry: 'Technology',
      email: 'info@acme.example.com',
      phone: '555-0100',
      notes: 'VIP',
    };
    mockCompaniesSvc.getById.mockResolvedValue(mockCompany);

    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['isNewMode']()).toBe(false);
    expect(mockCompaniesSvc.getById).toHaveBeenCalledWith('c-1', { skipErrorHandler: true });
    expect(component['payload']()).toEqual({
      name: 'Acme Corp',
      description: 'Widgets',
      website: 'https://acme.example.com',
      industry: 'Technology',
      email: 'info@acme.example.com',
      phone: '555-0100',
      notes: 'VIP',
    });
  });

  it('should pre-fill a "(Copy)" name from cloneData when creating from a clone in new mode', async () => {
    history.replaceState(
      {
        cloneData: {
          name: 'Acme Corp',
          description: 'Widgets',
          website: 'https://acme.example.com',
          industry: 'Technology',
          email: 'info@acme.example.com',
          phone: '555-0100',
          notes: 'VIP',
        },
      },
      '',
    );

    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['payload']().name).toBe('Acme Corp (Copy)');
    expect(component['payload']().website).toBe('https://acme.example.com');
  });

  it('should compute breadcrumbs for new mode', async () => {
    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['crumbs']()).toEqual([{ label: 'Companies', route: '/companies' }, { label: 'New company' }]);
  });

  it('should compute breadcrumbs for edit mode once the company loads', async () => {
    mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme Corp' });

    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['crumbs']()).toEqual([
      { label: 'Companies', route: '/companies' },
      { label: 'Acme Corp', route: ['/companies', 'c-1'] },
      { label: 'Edit' },
    ]);
  });

  it('should call add and navigate to the list on successful save in new mode', async () => {
    mockCompaniesSvc.add.mockResolvedValue({ id: 'new-id' });

    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    component['payload'].set({
      name: 'New Co',
      description: '',
      website: '',
      industry: '',
      email: '',
      phone: '',
      notes: '',
    });

    await component['save']();

    expect(mockCompaniesSvc.add).toHaveBeenCalledWith({
      name: 'New Co',
      description: '',
      website: '',
      industry: '',
      email: '',
      phone: '',
      notes: '',
    });
    expect(mockCompaniesSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Company added.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/companies']);
  });

  it('creates only once when Save is double-clicked (immediate saving guard)', async () => {
    let resolveAdd!: (value: unknown) => void;
    mockCompaniesSvc.add.mockReturnValue(new Promise((r) => (resolveAdd = r)));

    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();

    component['payload'].set({
      name: 'New Co',
      description: '',
      website: '',
      industry: '',
      email: '',
      phone: '',
      notes: '',
    });

    // Two rapid clicks before the first add resolves: the loading gate stays invisible
    // for its first 300ms, so only the immediate `saving` guard can block the second.
    const firstSave = component['save']();
    void component['save']();

    expect(mockCompaniesSvc.add).toHaveBeenCalledTimes(1);

    resolveAdd({ id: 'new-id' });
    await firstSave;

    // Guard clears after the save settles, so a later save can proceed.
    expect(component['saving']()).toBe(false);
  });

  it('should call update and show a success alert on successful save in edit mode', async () => {
    mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme Corp' });
    mockCompaniesSvc.update.mockResolvedValue({ id: 'c-1', name: 'Acme Corp Updated' });

    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();

    component['payload'].update((p) => ({ ...p, name: 'Acme Corp Updated' }));

    await component['save']();

    expect(mockCompaniesSvc.update).toHaveBeenCalledWith('c-1', expect.objectContaining({ name: 'Acme Corp Updated' }));
    expect(mockCompaniesSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Company updated.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/companies', 'c-1']);
  });

  it('should call the done callback instead of navigating when save is invoked with one', async () => {
    mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme Corp' });
    mockCompaniesSvc.update.mockResolvedValue({ id: 'c-1' });

    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();

    const done = vi.fn();
    await component['save'](done);

    expect(done).toHaveBeenCalled();
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  describe('the Save button', () => {
    const button = (text: string): HTMLButtonElement | undefined =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('on an empty new company sends nothing and moves the cursor to the name', async () => {
      await createComponent();
      document.body.appendChild(fixture.nativeElement);
      await settle();
      expect(button('Create company')?.disabled).toBe(false);
      button('Create company')?.click();
      await settle();
      await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'));
      expect(mockCompaniesSvc.add).not.toHaveBeenCalled();
      (fixture.nativeElement as HTMLElement).remove();
    });

    it('stores a clone that was not edited', async () => {
      window.history.replaceState({ cloneData: { name: 'Acme Corp' } }, '');
      mockCompaniesSvc.add.mockResolvedValue({ id: 'c-2' });
      await createComponent();
      await settle();
      expect(await component['save'](undefined, true)).toBe(true);
      expect(mockCompaniesSvc.add).toHaveBeenCalledWith(expect.objectContaining({ name: 'Acme Corp (Copy)' }));
      window.history.replaceState(null, '');
    });

    it('sends nothing for a stored company in which nothing changed, and leaves the page', async () => {
      mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme Corp' });
      await createComponent();
      fixture.componentRef.setInput('id', 'c-1');
      await settle();
      const done = vi.fn();
      expect(await component['save'](done)).toBe(true);
      expect(mockCompaniesSvc.update).not.toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
      expect(done).toHaveBeenCalledOnce();
    });
  });

  it('should show an error alert when save fails', async () => {
    mockCompaniesSvc.add.mockRejectedValue(new Error('Save exploded'));

    await createComponent();
    fixture.detectChanges();
    await fixture.whenStable();
    component['payload'].update((p) => ({ ...p, name: 'Acme' }));

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Save exploded');
  });

  it('should delete the company after confirmation and navigate back to the list', async () => {
    mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme Corp' });
    mockCompaniesSvc.delete.mockResolvedValue(true);

    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();

    await component['deleteCompany']();

    expect(mockConfirmDialogSvc.confirm).toHaveBeenCalled();
    expect(mockCompaniesSvc.delete).toHaveBeenCalledWith('c-1');
    expect(mockCompaniesSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Company deleted');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/companies']);
  });

  it('should not delete the company when the confirmation dialog is cancelled', async () => {
    mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme Corp' });
    mockConfirmDialogSvc.confirm.mockResolvedValue(false);

    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();

    await component['deleteCompany']();

    expect(mockCompaniesSvc.delete).not.toHaveBeenCalled();
  });

  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const typeName = (value: string): HTMLInputElement => {
    const input = fixture.nativeElement.querySelector('pc-input input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    return input;
  };

  // F5:REC-4: every field is sent, so saving a form that was never filled in erased the record.
  it('shows an error instead of the form when the company cannot be loaded, and saves nothing', async () => {
    mockCompaniesSvc.getById.mockRejectedValueOnce(new Error('network'));
    await createComponent();
    fixture.componentRef.setInput('id', 'c-1');
    await settle();

    component['payload'].update((p) => ({ ...p, name: 'Acme Two' }));
    expect(await component['save']()).toBe(false);
    expect(mockCompaniesSvc.update).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();

    mockCompaniesSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Acme', notes: 'N' });
    const retry = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Try again'),
    );
    retry?.click();
    await settle();
    typeName('Acme Two');
    await component['save']();
    expect(component['payload']().notes).toBe('N');
    expect(mockCompaniesSvc.update).toHaveBeenCalledWith('c-1', { name: 'Acme Two' });
  });

  // F5:REC-10
  describe('the Google lookup for the typed name', () => {
    const google = (website: string) => ({ website, phone: '', industry: '', description: '' });
    let answer: Record<string, (value: unknown) => void>;

    beforeEach(async () => {
      answer = {};
      mockCompaniesSvc.checkNameExists = vi.fn().mockResolvedValue(false);
      mockCompaniesSvc.lookupEnrichment = vi.fn((name: string) => new Promise((resolve) => (answer[name] = resolve)));
      await createComponent();
      await settle();
      typeName('Acme').dispatchEvent(new Event('blur'));
    });

    it('does not fill in the form after the name was changed', async () => {
      const input = typeName('Beta');
      answer['Acme']?.(google('https://acme.test'));
      await settle();
      expect(component['payload']().website).toBe('');

      input.dispatchEvent(new Event('blur'));
      answer['Beta']?.(google('https://beta.test'));
      await settle();
      expect(component['payload']()).toMatchObject({ name: 'Beta', website: 'https://beta.test' });
    });

    it('keeps saying that it is looking while a newer lookup is still running', async () => {
      typeName('Beta').dispatchEvent(new Event('blur'));
      answer['Acme']?.(google('https://acme.test'));
      await settle();
      expect(component['lookingUp']()).toBe(true);
    });

    it('looks the first name up again when the user types it again', async () => {
      const input = typeName('Beta');
      answer['Acme']?.(google('https://acme.test'));
      await settle();
      typeName('Acme');
      input.dispatchEvent(new Event('blur'));
      answer['Acme']?.(google('https://acme.test'));
      await settle();
      expect(component['payload']()).toMatchObject({ name: 'Acme', website: 'https://acme.test' });
    });

    // The same fault in the check beside it: a late answer about the old name set the message for the new one.
    it('does not say that the new name exists already because the old one does', async () => {
      let answerAcme: (exists: boolean) => void = () => undefined;
      mockCompaniesSvc.checkNameExists.mockImplementation((name: string) =>
        name === 'Acme' ? new Promise((resolve) => (answerAcme = resolve)) : Promise.resolve(false),
      );
      typeName('Acme').dispatchEvent(new Event('blur'));
      typeName('Beta').dispatchEvent(new Event('blur'));
      await settle();
      answerAcme(true);
      await settle();
      expect(component['duplicateName']()).toBe(false);
      typeName('Acme').dispatchEvent(new Event('blur'));
      answerAcme(true);
      await settle();
      expect(component['duplicateName']()).toBe(true);
    });

    it('asks nothing of Google on a plan without company lookups', async () => {
      user.set({ role: 'owner', tenant_plan: 'grassroots' });
      mockCompaniesSvc.lookupEnrichment.mockClear();
      typeName('Gamma').dispatchEvent(new Event('blur'));
      await settle();
      expect(mockCompaniesSvc.lookupEnrichment).not.toHaveBeenCalled();
      expect(mockCompaniesSvc.checkNameExists).toHaveBeenCalledWith('Gamma', undefined);
      expect(fixture.nativeElement.textContent).not.toContain('filled in from Google');
    });

    it('control: fills in the blank fields while the name is the same', async () => {
      answer['Acme']?.(google('https://acme.test'));
      await settle();
      expect(component['payload']().website).toBe('https://acme.test');
    });
  });
});
