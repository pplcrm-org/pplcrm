import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { DeliveriesRequestsService } from '../services/deliveries-requests-service';
import { YardSignStanding } from './yard-sign-standing';

/** Sweep frontend2-7: the dropdown has to show the saved status, whatever happened before. */
describe('YardSignStanding', () => {
  let fixture: ComponentFixture<YardSignStanding>;
  let svc: { getSignStatus: any; setStatus: any; add: any };

  const requestWith = (status: string) => ({
    request: { id: 'r1', status, source: 'manual', person_name: null, updated_at: null, turf_id: null },
    open_in_other_campaign: null,
  });
  const select = (): HTMLSelectElement => fixture.nativeElement.querySelector('select');
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  /** Pick a status, and wait for the save and the read that follows it. */
  const choose = async (value: string) => {
    select().value = value;
    select().dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(svc.getSignStatus).toHaveBeenCalledTimes(2));
    await settle();
    await settle();
  };

  beforeEach(async () => {
    svc = { getSignStatus: vi.fn(), setStatus: vi.fn(), add: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [YardSignStanding],
      providers: [
        provideRouter([]),
        { provide: DeliveriesRequestsService, useValue: svc },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        {
          provide: CampaignContextService,
          useValue: {
            isArchivedContext: signal(false),
            activeCampaignId: signal('c1'),
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(YardSignStanding);
    fixture.componentRef.setInput('householdId', 'h1');
  });

  it('goes back to the saved status when a change is refused', async () => {
    svc.getSignStatus.mockResolvedValue(requestWith('new'));
    svc.setStatus.mockRejectedValue(new Error('offline'));
    await settle();

    await choose('delivered');

    expect(svc.setStatus).toHaveBeenCalledWith(['r1'], 'delivered');
    expect(select().value).toBe('new');
  });

  it('goes back to "None requested" when a new request could not be recorded', async () => {
    svc.getSignStatus.mockResolvedValue({ request: null, open_in_other_campaign: null });
    svc.add.mockRejectedValue(new Error('offline'));
    await settle();

    await choose('approved');

    expect(svc.add).toHaveBeenCalledTimes(1);
    expect(select().value).toBe('');
  });

  it('shows the real status after a failed load is tried again', async () => {
    svc.getSignStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(requestWith('delivered'));
    await settle();
    expect(select()).toBeNull();

    fixture.nativeElement.querySelector('button').click();
    await settle();

    expect(select().value).toBe('delivered');
  });

  it('records a new request for this household, then gives it the chosen status', async () => {
    svc.getSignStatus.mockResolvedValue({ request: null, open_in_other_campaign: null });
    svc.add.mockResolvedValue({ id: 'r9' });
    svc.setStatus.mockResolvedValue(undefined);
    await settle();
    await choose('approved');
    expect(svc.add.mock.calls).toEqual([[{ household_id: 'h1', person_id: null, campaign_id: 'c1' }]]);
    expect(svc.setStatus.mock.calls).toEqual([[['r9'], 'approved']]);
  });

  it('cannot be changed while another campaign holds the open request, or in an archived campaign', async () => {
    svc.getSignStatus.mockResolvedValue({ request: null, open_in_other_campaign: { campaign_name: 'Ward 4' } });
    await settle();
    await settle();
    expect(select().disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Ward 4');

    svc.getSignStatus.mockResolvedValue(requestWith('new'));
    fixture.componentRef.setInput('householdId', 'h2');
    await settle();
    await settle();
    expect(select().disabled).toBe(false);
    (TestBed.inject(CampaignContextService) as any).isArchivedContext.set(true);
    await settle();
    expect(select().disabled).toBe(true);
  });

  it('drops the answer for the household that was open before', async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    svc.getSignStatus.mockImplementation((id: string) =>
      id === 'h1' ? new Promise((resolve) => (answerFirst = resolve)) : Promise.resolve(requestWith('delivered')),
    );
    fixture.detectChanges();
    fixture.componentRef.setInput('householdId', 'h2');
    await settle();
    answerFirst(requestWith('new'));
    await settle();
    expect(select().value).toBe('delivered');
  });
});
