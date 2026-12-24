import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { HouseholdsService } from '../services/households-service';
import { GeocodeRetry, type GeocodeRetryResult } from './geocode-retry';

describe('GeocodeRetry', () => {
  let fixture: ComponentFixture<GeocodeRetry>;
  const user = signal<{ role: string } | null>(null);
  const retryGeocoding = vi.fn();
  const alerts = { showSuccess: vi.fn(), showWarn: vi.fn(), showError: vi.fn() };

  const button = (): HTMLButtonElement | null => (fixture.nativeElement as HTMLElement).querySelector('button');

  function show(status: string, role: string): void {
    user.set({ role });
    fixture.componentRef.setInput('householdId', 'h1');
    fixture.componentRef.setInput('status', status);
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [GeocodeRetry],
      providers: [
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: HouseholdsService, useValue: { retryGeocoding } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent(GeocodeRetry);
  });

  it('is offered only for a failed lookup, and never to a Viewer', () => {
    show('failed', 'user');
    expect(button()?.textContent?.trim()).toBe('Try again');
    show('failed', 'viewer');
    expect(button()).toBeNull();
    show('pending', 'owner');
    expect(button()).toBeNull();
  });

  it('sends one request and hands the new status to the page', async () => {
    const result: GeocodeRetryResult = { geocoding_status: 'pending', geocoding_over_limit: true };
    retryGeocoding.mockResolvedValue(result);
    const queued = vi.fn();
    fixture.componentInstance.queued.subscribe(queued);
    show('failed', 'user');

    button()?.click();
    button()?.click();
    await fixture.whenStable();

    expect(retryGeocoding).toHaveBeenCalledTimes(1);
    expect(retryGeocoding).toHaveBeenCalledWith('h1');
    expect(queued).toHaveBeenCalledWith(result);
    expect(alerts.showSuccess).toHaveBeenCalledWith(expect.stringContaining('on a later day'));
  });

  it('shows the error and stays available when the request fails', async () => {
    retryGeocoding.mockRejectedValue(new Error('This address is incomplete.'));
    show('failed', 'user');

    button()?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(button()?.disabled).toBe(false);
  });

  // F5:REC-7, same fault: the page can move to the next household while the request runs.
  it('does not hand the status of one household to the page of the next', async () => {
    let answer: (result: GeocodeRetryResult) => void = () => undefined;
    retryGeocoding.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const queued = vi.fn();
    fixture.componentInstance.queued.subscribe(queued);
    show('failed', 'user');
    button()?.click();
    fixture.componentRef.setInput('householdId', 'h2');
    fixture.detectChanges();
    answer({ geocoding_status: 'pending', geocoding_over_limit: false });
    await fixture.whenStable();
    expect(queued).not.toHaveBeenCalled();
  });
});
