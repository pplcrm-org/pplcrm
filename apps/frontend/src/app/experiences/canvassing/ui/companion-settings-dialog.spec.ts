import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CanvassingService } from '../services/canvassing-service';
import { CompanionSettingsDialog } from './companion-settings-dialog';

const STORED = {
  campaign_id: 'c1',
  campaign_name: 'Office',
  issues: ['Housing'],
  script: 'Hi there',
  gotv_script: 'Vote today',
  delivery_script: 'Leave at the door',
  location_precision: 'turf',
};

describe('CompanionSettingsDialog', () => {
  let fixture: ComponentFixture<CompanionSettingsDialog>;
  let deliver: (settings: typeof STORED) => void;
  let svc: { getCompanionSettings: ReturnType<typeof vi.fn>; updateCompanionSettings: ReturnType<typeof vi.fn> };

  const saveButton = (): HTMLButtonElement => {
    const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('.modal-action button'));
    const button = buttons.find((b) => b.textContent?.trim() === 'Save settings');
    if (!button) throw new Error('Save button not found');
    return button;
  };

  const confirm = vi.fn();

  beforeEach(() => {
    stubDialogMethods();
    confirm.mockReset();
    svc = {
      getCompanionSettings: vi.fn().mockReturnValue(new Promise((resolve) => (deliver = resolve))),
      updateCompanionSettings: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      imports: [CompanionSettingsDialog],
      providers: [
        { provide: CanvassingService, useValue: svc },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
      ],
    });
    fixture = TestBed.createComponent(CompanionSettingsDialog);
    fixture.detectChanges();
  });

  it('cannot save while the stored settings are still loading, which would erase them', async () => {
    expect(saveButton().disabled).toBe(true);
    await fixture.componentInstance['save']();
    expect(svc.updateCompanionSettings).not.toHaveBeenCalled();
  });

  it('saves the stored settings back unchanged once they have loaded', async () => {
    deliver(STORED);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(saveButton().disabled).toBe(false);

    await fixture.componentInstance['save']();

    expect(svc.updateCompanionSettings).toHaveBeenCalledWith({
      campaign_id: 'c1',
      issues: ['Housing'],
      script: 'Hi there',
      gotv_script: 'Vote today',
      delivery_script: 'Leave at the door',
      location_precision: 'turf',
    });
  });

  // The dialog reads the selected campaign, which can be an archived one that the server refuses. (C1:FIELD-12)
  it('says why the settings of the selected campaign cannot be opened', async () => {
    const refusal = 'This campaign is archived and read-only. Unarchive it to make changes.';
    svc.getCompanionSettings.mockRejectedValue(new Error(refusal));
    const other = TestBed.createComponent(CompanionSettingsDialog);
    other.detectChanges();
    await other.whenStable();
    expect(TestBed.inject(AlertService).showError).toHaveBeenCalledWith(refusal);
  });

  // UX-18: a click outside dropped a rewritten door script.
  it('asks before a changed door script is dropped, and not when nothing changed', async () => {
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    deliver(STORED);
    await fixture.whenStable();
    fixture.detectChanges();
    const clickOutside = async (): Promise<void> => {
      fixture.nativeElement.querySelector('.modal-backdrop button').click();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    const script: HTMLTextAreaElement = fixture.nativeElement.querySelector('textarea');
    script.value = 'A new script';
    script.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    confirm.mockResolvedValue(false);
    await clickOutside();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();

    script.value = STORED.script;
    script.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await clickOutside();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('adds an issue once, and no more of them than the server accepts', async () => {
    const MAX_ISSUES = 30; // CompanionSettingsObj refuses a longer list
    const full = Array.from({ length: MAX_ISSUES - 1 }, (_, i) => `Issue ${i}`);
    deliver({ ...STORED, issues: full });
    await fixture.whenStable();
    const c = fixture.componentInstance;
    for (const typed of ['Issue 0', '  ', ' Transit ', 'One too many']) {
      c['draft'].set(typed);
      c['addIssue'](new Event('keydown'));
    }
    await c['save']();
    expect(svc.updateCompanionSettings).toHaveBeenCalledWith(expect.objectContaining({ issues: [...full, 'Transit'] }));
  });
});
