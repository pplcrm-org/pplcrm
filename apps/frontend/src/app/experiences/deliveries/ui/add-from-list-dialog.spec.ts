import { TestBed } from '@angular/core/testing';
import { ListsService } from '@experiences/lists/services/lists-service';
import { MANY_LISTS, answerWithManyLists } from '@frontend/testing/many-lists';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { DeliveriesRequestsService } from '../services/deliveries-requests-service';
import { AddFromListDialog } from './add-from-list-dialog';

describe('AddFromListDialog', () => {
  // P1:FE-4. The pickers asked for the first 100 or 200 lists, and the others could not be chosen.
  it('offers every list of the workspace', async () => {
    TestBed.configureTestingModule({
      imports: [AddFromListDialog],
      providers: [
        { provide: ListsService, useValue: { getAllWithCounts: vi.fn(answerWithManyLists) } },
        { provide: DeliveriesRequestsService, useValue: {} },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(AddFromListDialog);
    fixture.componentInstance.ngOnInit();
    await vi.waitFor(() => expect(fixture.componentInstance['lists']()).toHaveLength(MANY_LISTS));
  });

  // Same fault as F2:OPS-11: closed during the request, the page was told that nothing was created.
  describe('closed while the requests are being created', () => {
    async function closeDuringRequest(answer: () => Promise<unknown>) {
      let respond: () => void = () => undefined;
      const responded = new Promise<void>((resolve) => (respond = resolve));
      const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
      TestBed.configureTestingModule({
        imports: [AddFromListDialog],
        providers: [
          { provide: ListsService, useValue: { getAllWithCounts: vi.fn().mockResolvedValue({ rows: [] }) } },
          { provide: DeliveriesRequestsService, useValue: { addFromList: () => responded.then(answer) } },
          { provide: AlertService, useValue: alerts },
        ],
      });
      const fixture = TestBed.createComponent(AddFromListDialog);
      const told: number[] = [];
      fixture.componentInstance.done.subscribe((created) => {
        told.push(created);
        fixture.destroy(); // the page removes the dialog as soon as it hears from it
      });
      fixture.componentInstance['selectedListId'].set('9');
      const running = fixture.componentInstance['confirm']();
      fixture.componentInstance['cancel']();
      respond();
      await running;
      return { alerts, told };
    }

    it('tells the page how many were created, and shows no error', async () => {
      const { alerts, told } = await closeDuringRequest(() =>
        Promise.resolve({ created: 12, skipped_open: 0, skipped_barred: 0, capped: false }),
      );
      expect(told).toEqual([12]);
      expect(alerts.showSuccess).toHaveBeenCalled();
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('is removed from the page when creating them fails', async () => {
      const { alerts, told } = await closeDuringRequest(() => Promise.reject(new Error('offline')));
      expect(told).toEqual([0]);
      expect(alerts.showError).toHaveBeenCalledWith('offline');
    });
  });

  it('asks for the chosen list and item, and says which households were left out', async () => {
    const addFromList = vi.fn().mockResolvedValue({ created: 5000, skipped_open: 2, skipped_barred: 1, capped: true });
    const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    TestBed.configureTestingModule({
      imports: [AddFromListDialog],
      providers: [
        { provide: ListsService, useValue: { getAllWithCounts: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: DeliveriesRequestsService, useValue: { addFromList } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    const dialog = TestBed.createComponent(AddFromListDialog).componentInstance;
    await dialog['confirm']();
    expect(addFromList).not.toHaveBeenCalled();
    dialog['selectedListId'].set('9');
    dialog['purpose'].set('yard_sign');
    await dialog['confirm']();
    expect(addFromList.mock.calls).toEqual([[{ list_id: '9', purpose: 'yard_sign' }]]);
    const message = alerts.showSuccess.mock.calls[0]?.[0];
    expect(message).toContain('2 already had one open');
    expect(message).toContain('1 skipped for do-not-contact');
    expect(message).toContain('Run this again for the rest');
  });
});
