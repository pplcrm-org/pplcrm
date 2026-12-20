import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { HouseholdsService } from '../../households/services/households-service';
import { DeliveriesRequestsService, type DeliveryRequestRow } from '../services/deliveries-requests-service';
import { DeliveriesRequests } from './deliveries-requests';

function request(id: string, geocoding_status: string, geocoding_over_limit = false): DeliveryRequestRow {
  return {
    id,
    status: 'new',
    source: 'staff',
    purpose: 'yard_sign',
    notes: null,
    created_at: '2026-01-05T12:00:00Z',
    person_id: null,
    person_name: null,
    household_id: `h${id}`,
    address: `${id} Main St`,
    geocoding_status,
    geocoding_over_limit,
    turf_id: null,
    turf_name: null,
  };
}

describe('DeliveriesRequests readiness', () => {
  it('names the daily limit, and shows a retried address as waiting', async () => {
    const rows = [request('1', 'pending', true), request('2', 'failed')];
    TestBed.configureTestingModule({
      imports: [DeliveriesRequests],
      providers: [
        provideRouter([]),
        {
          provide: DeliveriesRequestsService,
          useValue: {
            getAll: vi.fn().mockResolvedValue({ rows, count: rows.length }),
            getStatusCounts: vi.fn().mockResolvedValue({}),
            getReadyCount: vi.fn().mockResolvedValue(0),
          },
        },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showWarn: vi.fn() } },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role: 'user' }) } },
        {
          provide: HouseholdsService,
          useValue: {
            retryGeocoding: vi.fn().mockResolvedValue({ geocoding_status: 'pending', geocoding_over_limit: false }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(DeliveriesRequests);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.textContent).toContain('Waiting: daily limit');
    });
    expect(root.textContent).toContain('Address problem');
    expect(root.textContent).not.toContain('Locating…');

    root.querySelector<HTMLButtonElement>('pc-geocode-retry button')?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.textContent).toContain('Locating…');
    });
    expect(root.textContent).not.toContain('Address problem');
  });
});
