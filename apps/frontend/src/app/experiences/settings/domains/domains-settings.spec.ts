import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../services/settings-service';
import { DomainSettingsComponent } from './domains-settings';

describe('DomainSettingsComponent loading', () => {
  it('reports a failed load in place, never as "no domains yet", and can try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    const alerts = { showError: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [DomainSettingsComponent],
      providers: [
        { provide: SettingsService, useValue: { load, getValue: () => undefined } },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: {} },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(DomainSettingsComponent);
    const host = fixture.nativeElement as HTMLElement;

    const settle = async (): Promise<void> => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();

    expect(host.textContent).toContain('We couldn’t load your sending domains.');
    expect(host.textContent).not.toContain('No sending domains yet');
    expect(load).toHaveBeenCalledWith(false, { skipErrorHandler: true });
    expect(alerts.showError).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('[role="alert"] button')?.click();
    await settle();

    expect(host.textContent).not.toContain('We couldn’t load your sending domains.');
    expect(host.textContent).toContain('No sending domains yet');
  });
});
