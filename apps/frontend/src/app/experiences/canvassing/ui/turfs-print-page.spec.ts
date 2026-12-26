import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OrgModeService } from '../../../services/org-mode.service';
import { JoinCodesService } from '../../volunteer-access/services/join-codes-service';
import { CanvassingService } from '../services/canvassing-service';
import { TurfsPrintPage } from './turfs-print-page';

describe('TurfsPrintPage', () => {
  const getTurf = vi.fn();
  const render = async (turfs: string) => {
    const fixture = TestBed.createComponent(TurfsPrintPage);
    fixture.componentRef.setInput('turfs', turfs);
    for (let i = 0; i < 12; i++) {
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r));
    }
    return fixture.nativeElement as HTMLElement;
  };

  beforeEach(() => {
    vi.resetAllMocks();
    getTurf.mockRejectedValue(new Error('gone'));
    TestBed.configureTestingModule({
      imports: [TurfsPrintPage],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: CanvassingService, useValue: { getTurfDetail: getTurf } },
        { provide: JoinCodesService, useValue: { getForCampaign: vi.fn().mockRejectedValue(new Error('no code')) } },
        { provide: OrgModeService, useValue: { term: () => 'Canvassing' } },
      ],
    });
  });

  it('reads each turf in the address once, in order, and leaves out what is not an id', async () => {
    await render('12,15,12,x');
    expect(getTurf.mock.calls.map(([id]) => id)).toEqual(['12', '15']);
  });

  it('can still be printed when a turf no longer loads, and says which sheet is missing', async () => {
    const el = await render('12,15');
    expect(el.textContent).toContain('We couldn’t load this turf');
    const button = el.querySelector('button');
    expect(button?.textContent).toContain('Print 2 walk sheets');
    expect(button?.disabled).toBe(false);
  });

  it('has one main heading', async () => {
    const el = await render('12,15');
    expect([...el.querySelectorAll('h1')].map((h) => h.textContent?.trim())).toEqual(['Print walk sheets']);
  });

  it('keeps printing disabled while a sheet is still being read', async () => {
    getTurf.mockReturnValue(new Promise(() => undefined));
    const el = await render('12,15');
    expect(getTurf).toHaveBeenCalledTimes(1);
    expect(el.querySelector('button')?.disabled).toBe(true);
  });

  it('points to Canvassing when the address names no turfs', async () => {
    const el = await render('');
    expect(el.textContent).toContain('No turfs to print');
    expect(getTurf).not.toHaveBeenCalled();
  });
});
