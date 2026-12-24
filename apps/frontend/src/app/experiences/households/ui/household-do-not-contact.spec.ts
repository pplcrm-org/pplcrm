import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { HouseholdsService } from '../services/households-service';
import { HouseholdDoNotContact } from './household-do-not-contact';

// C1:FIELD-1: the mark a canvasser sets for a whole household.
describe('HouseholdDoNotContact', () => {
  let fixture: ComponentFixture<HouseholdDoNotContact>;
  const user = signal<{ role: string } | null>(null);
  const clearDoNotContact = vi.fn();
  const confirm = vi.fn();
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const cleared = vi.fn();

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = (): HTMLButtonElement | null => (fixture.nativeElement as HTMLElement).querySelector('button');

  function show(marked: boolean, role = 'user'): void {
    user.set({ role });
    fixture.componentRef.setInput('householdId', 'h1');
    fixture.componentRef.setInput('marked', marked);
    fixture.componentRef.setInput('markedAt', new Date(2026, 11, 3, 12));
    fixture.componentRef.setInput('markedBy', 'Sam Volunteer');
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    confirm.mockResolvedValue(true);
    clearDoNotContact.mockResolvedValue({ cleared: true });
    TestBed.configureTestingModule({
      imports: [HouseholdDoNotContact],
      providers: [
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: HouseholdsService, useValue: { clearDoNotContact } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent(HouseholdDoNotContact);
    fixture.componentInstance.cleared.subscribe(cleared);
  });

  it('shows who recorded the mark and when, and nothing for a household without one', () => {
    show(false);
    expect(text()).toBe('');
    show(true);
    expect(text()).toContain('Recorded by Sam Volunteer on Dec 3, 2026 during canvassing.');
    expect(button()?.textContent?.trim()).toBe('Remove mark');
  });

  it('shows the mark to a Viewer without the button', () => {
    show(true, 'viewer');
    expect(text()).toContain('Do not contact this household');
    expect(button()).toBeNull();
  });

  it('removes the mark once the question is answered, and says that the residents keep theirs', async () => {
    show(true);
    button()?.click();
    button()?.click();
    await fixture.whenStable();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ message: expect.stringContaining('keep their own') });
    expect(clearDoNotContact).toHaveBeenCalledExactlyOnceWith('h1');
    expect(cleared).toHaveBeenCalledExactlyOnceWith('h1');
  });

  it('changes nothing when the question is cancelled', async () => {
    confirm.mockResolvedValue(false);
    show(true);
    button()?.click();
    await fixture.whenStable();
    expect(clearDoNotContact).not.toHaveBeenCalled();
    expect(cleared).not.toHaveBeenCalled();
  });

  it('keeps the mark on screen and shows the error when the request fails', async () => {
    clearDoNotContact.mockRejectedValue(new Error('Offline'));
    show(true);
    button()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(cleared).not.toHaveBeenCalled();
    expect(button()?.disabled).toBe(false);
  });
});
