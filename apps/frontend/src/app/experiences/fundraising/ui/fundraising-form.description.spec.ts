import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { FundraisingFormComponent } from './fundraising-form';

/** The description of a donation page is printed on its public page, above the amount. */
describe('description field of the donation page editor', () => {
  let fixture: ComponentFixture<FundraisingFormComponent>;
  const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
  const forms = { getById: vi.fn(), add: vi.fn(), update: vi.fn(), deleteDraft: vi.fn(), triggerRefresh: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [FundraisingFormComponent],
      providers: [
        { provide: FormsService, useValue: forms },
        { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
        { provide: AlertService, useValue: alerts },
        { provide: Router, useValue: { navigate: vi.fn().mockResolvedValue(true) } },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => 'add' } } } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        {
          provide: SettingsService,
          useValue: { getValue: () => '', load: vi.fn().mockResolvedValue({}), snapshotSignal: signal({}) },
        },
        { provide: AuthService, useValue: { getUser: () => ({ tenant_slug: 'testorg' }) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FundraisingFormComponent);
    fixture.detectChanges();
    await settle();
  });

  async function settle(): Promise<void> {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';

  async function saveWith(values: { name: string; description: string; redirect_url?: string }): Promise<void> {
    fixture.componentInstance['payload'].update((p) => ({ ...p, ...values }));
    await fixture.componentInstance['save']();
    await settle();
  }

  it('does not call the public text an internal note', () => {
    const field = (fixture.nativeElement as HTMLElement).querySelector('textarea');
    expect(field?.placeholder).toBeTruthy();
    expect(field?.placeholder).not.toMatch(/internal/i);
  });

  it('says what is wrong with a name that is too long', async () => {
    await saveWith({ name: 'n'.repeat(101), description: '' });
    expect(alerts.showError).toHaveBeenCalledWith('Check the highlighted fields before saving.');
    expect(text()).toContain('is too long');
  });

  it('says what is wrong with a description that is too long', async () => {
    await saveWith({ name: 'Spring appeal', description: 'd'.repeat(501) });
    expect(alerts.showError).toHaveBeenCalledWith('Check the highlighted fields before saving.');
    expect(text()).toContain('is too long');
  });

  it('says what is wrong with an address for after the payment that is not a web address', async () => {
    await saveWith({ name: 'Spring appeal', description: '', redirect_url: 'not an address' });
    expect(alerts.showError).toHaveBeenCalledWith('Check the highlighted fields before saving.');
    const field = (fixture.nativeElement as HTMLElement).querySelector('input[type="url"]');
    expect(
      document.getElementById(field?.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '')?.textContent?.trim(),
    ).toBeTruthy();
  });
});
