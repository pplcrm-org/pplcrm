import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AuthService } from '../../../auth/auth-service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { DonationsService } from '../../../services/api/donations-service';
import { TokenService } from '../../../services/api/token-service';
import { OrgModeService } from '../../../services/org-mode.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DonationViewComponent } from './donation-view';

describe('DonationViewComponent: a partly refunded gift', () => {
  let fixture: ComponentFixture<DonationViewComponent>;
  let donationsSvc: any;
  let receiptsSvc: any;
  let activitySvc: any;
  let alerts: any;
  let role: string;
  const dialogs = { confirm: vi.fn(), prompt: vi.fn() };

  const gift = {
    id: 'd1',
    amount: 5000,
    refunded_amount: 1000,
    kept_amount: 4000,
    status: 'succeeded',
    method: 'card',
    person_id: 'p1',
    person_first_name: 'Dana',
    person_last_name: 'Donor',
    receipt_status: 'reissue_required',
    created_at: new Date('2025-03-01T12:00:00Z'),
  };
  const oldAcknowledgement = {
    id: 'r1',
    kind: 'acknowledgement',
    status: 'cancelled',
    reissue_required: true,
    receipt_number: 'A-2025-00001',
    amount_cents: 5000,
    issued_at: new Date('2025-03-01T12:00:00Z'),
  };

  function pageText(): string {
    return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  }

  function open(): void {
    fixture = TestBed.createComponent(DonationViewComponent);
    fixture.componentRef.setInput('id', 'd1');
    fixture.detectChanges();
  }

  async function render(): Promise<string> {
    open();
    await vi.waitFor(() => expect(fixture.componentInstance['donation']()).not.toBeNull());
    await fixture.whenStable();
    fixture.detectChanges();
    return pageText();
  }

  beforeEach(async () => {
    role = 'admin';
    vi.clearAllMocks();
    dialogs.confirm.mockResolvedValue(true);
    dialogs.prompt.mockResolvedValue(null);
    activitySvc = { getActivities: vi.fn().mockResolvedValue({ rows: [], count: 0 }) };
    alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() };
    donationsSvc = { getDonation: vi.fn().mockResolvedValue(gift) };
    receiptsSvc = {
      listReceipts: vi.fn().mockResolvedValue([oldAcknowledgement]),
      reissueReceipt: vi.fn().mockResolvedValue({ receipt_number: 'A-2025-00002' }),
    };
    await TestBed.configureTestingModule({
      imports: [DonationViewComponent],
      providers: [
        provideRouter([]),
        { provide: DonationsService, useValue: donationsSvc },
        { provide: DonationReceiptsService, useValue: receiptsSvc },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: AuthService, useValue: { getUser: () => ({ role }) } },
        { provide: TokenService, useValue: { getAuthToken: () => null } },
        { provide: OrgModeService, useValue: { term: () => 'Donations' } },
        { provide: ActivityService, useValue: activitySvc },
      ],
    }).compileComponents();
  });

  it('shows the amount kept, what was refunded, and that the receipt must be reissued', async () => {
    const text = await render();
    expect(text).toContain('CA$40.00');
    expect(text).toContain('CA$10.00 of CA$50.00 was refunded');
    expect(text).toContain('Partly refunded');
    expect(text).toContain('Reissue it below for the amount that remains.');
    expect(text).toContain('The new receipt states CA$40.00.');
  });

  // M1:FIN-08: a partial refund cancelled the receipt, and the bank then rejected that refund.
  it('does not blame another gift for the cancelled receipt when the refund of this one failed', async () => {
    donationsSvc.getDonation.mockResolvedValue({ ...gift, refunded_amount: 0, kept_amount: 5000 });
    const text = await render();
    expect(text).toContain('was cancelled because an amount on it changed');
    expect(text).toContain('The new receipt states CA$50.00.');
    expect(text).not.toMatch(/another gift|refunded/i);
  });

  it('reissues the cancelled acknowledgement', async () => {
    await render();
    const button = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Reissue',
    );
    button?.click();
    await vi.waitFor(() =>
      expect(receiptsSvc.reissueReceipt).toHaveBeenCalledWith(expect.objectContaining({ receiptId: 'r1' })),
    );
  });

  it('tells staff who cannot reissue that an admin must', async () => {
    role = 'editor';
    expect(await render()).toContain('An administrator must reissue it for the amount that remains.');
  });

  it('says none of this for an ordinary gift', async () => {
    donationsSvc.getDonation.mockResolvedValue({
      ...gift,
      refunded_amount: 0,
      kept_amount: 5000,
      receipt_status: 'acknowledged',
    });
    receiptsSvc.listReceipts.mockResolvedValue([{ ...oldAcknowledgement, status: 'issued', reissue_required: false }]);
    const text = await render();
    expect(text).toContain('CA$50.00');
    expect(text).not.toMatch(/refunded|reissue/i);
  });

  // E1:EV-02
  it('names the donor without a link when the gift has no person', async () => {
    donationsSvc.getDonation.mockResolvedValue({ ...gift, person_id: null });
    expect(await render()).toContain('Dana Donor');
    const links = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a'));
    expect(links.filter((link) => link.textContent?.includes('Dana Donor'))).toHaveLength(0);
  });

  // money2-6
  it('shows the gift in the currency it was charged in, whatever the workspace uses now', async () => {
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.currency': 'CAD' });
    donationsSvc.getDonation.mockResolvedValue({ ...gift, currency: 'GBP' });
    const text = await render();
    expect(text).toContain('£40.00');
    expect(text).toContain('£10.00 of £50.00 was refunded');
    expect(text).toContain('The new receipt states £40.00.');
    expect(text).not.toContain('CA$');
  });

  // money2-5
  it('says why the receipt was not emailed', async () => {
    const reason = 'Not emailed, because this workspace is suspended.';
    receiptsSvc.listReceipts.mockResolvedValue([
      {
        ...oldAcknowledgement,
        status: 'issued',
        reissue_required: false,
        email_failed_at: new Date('2025-03-01T12:00:00Z'),
        email_error: reason,
      },
    ]);
    const text = await render();
    expect(text).toContain(reason);
    expect(text).not.toContain('The email could not be delivered');
    expect(text).toContain('Download the PDF and send it.');
  });

  describe('the official tax receipt', () => {
    const live = { ...oldAcknowledgement, id: 'r2', kind: 'per_gift', status: 'issued', reissue_required: false };
    const cancelled = { ...live, id: 'r3', status: 'cancelled' };
    const labels = (): string[] =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).map((b) =>
        (b.textContent ?? '').trim(),
      );
    const press = async (label: string): Promise<void> => {
      const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
      const button = buttons.find((b) => b.textContent?.trim() === label);
      if (!button) throw new Error(`no button "${label}"`);
      button.click();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };

    beforeEach(() => {
      donationsSvc.getDonation.mockResolvedValue({ ...gift, receipt_status: 'acknowledged' });
      receiptsSvc.listReceipts.mockResolvedValue([]);
      receiptsSvc.issueReceipt = vi.fn().mockResolvedValue({ receipt_number: 'R-1' });
      receiptsSvc.cancelReceipt = vi.fn().mockResolvedValue({});
    });

    it('is issued once for this gift, after a question that names the amount kept', async () => {
      await render();
      await press('Issue receipt');
      expect(dialogs.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('receipt for CA$40.00') }),
      );
      expect(receiptsSvc.issueReceipt.mock.calls).toEqual([[{ donationId: 'd1' }]]);
      expect(donationsSvc.getDonation, 'the gift is read again').toHaveBeenCalledTimes(2);
    });

    it('is not issued twice while the first request is running', async () => {
      receiptsSvc.issueReceipt.mockReturnValue(new Promise(() => undefined));
      await render();
      await press('Issue receipt');
      void fixture.componentInstance['issueReceipt']();
      await new Promise((resolve) => setTimeout(resolve));
      expect(receiptsSvc.issueReceipt).toHaveBeenCalledTimes(1);
    });

    it('is not said to be issued when the server refuses it', async () => {
      receiptsSvc.issueReceipt.mockRejectedValue(new Error('offline'));
      await render();
      await press('Issue receipt');
      expect(alerts.showError).toHaveBeenCalledTimes(1);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });

    it.each([
      ['a gift that was given back', 'admin', { status: 'refunded' }, []],
      ['a gift that has one', 'admin', {}, [live]],
      ['a reader who is not an admin', 'user', {}, []],
    ])('is not offered for %s', async (_case, who, changes, receipts) => {
      role = who;
      donationsSvc.getDonation.mockResolvedValue({ ...gift, ...changes });
      receiptsSvc.listReceipts.mockResolvedValue(receipts);
      await render();
      expect(labels()).not.toContain('Issue receipt');
    });

    it('is cancelled with the reason that was typed', async () => {
      receiptsSvc.listReceipts.mockResolvedValue([live]);
      dialogs.prompt.mockResolvedValue(' Wrong address ');
      await render();
      await press('Cancel receipt');
      expect(receiptsSvc.cancelReceipt.mock.calls).toEqual([[{ receiptId: 'r2', reason: 'Wrong address' }]]);
    });

    it('is replaced with the reason that was typed', async () => {
      receiptsSvc.listReceipts.mockResolvedValue([live]);
      dialogs.prompt.mockResolvedValue(' Name misspelled ');
      await render();
      await press('Replace');
      expect(receiptsSvc.reissueReceipt.mock.calls).toEqual([[{ receiptId: 'r2', reason: 'Name misspelled' }]]);
    });

    it.each([
      ['Issue receipt', []],
      ['Cancel receipt', [live]],
      ['Replace', [live]],
      ['Reissue', [cancelled]],
    ])('stays as it is when the question of "%s" is closed or left empty', async (label, receipts) => {
      receiptsSvc.listReceipts.mockResolvedValue(receipts);
      dialogs.confirm.mockResolvedValue(false);
      await render();
      for (const answer of [null, '  ']) {
        dialogs.prompt.mockResolvedValue(answer);
        await press(label);
      }
      expect(dialogs.confirm.mock.calls.length + dialogs.prompt.mock.calls.length).toBe(2);
      for (const send of [receiptsSvc.issueReceipt, receiptsSvc.cancelReceipt, receiptsSvc.reissueReceipt])
        expect(send).not.toHaveBeenCalled();
    });

    // It covers the whole year of the donor, so cancelling it here would void it for the other gifts.
    it('is the only document that can be cancelled here, not the statement of the whole year', async () => {
      receiptsSvc.listReceipts.mockResolvedValue([{ ...live, kind: 'statement', year: 2025 }]);
      expect(await render()).toContain('Year-end giving statement');
      expect(labels()).toContain('Issue receipt');
      expect(labels().filter((label) => /cancel|replace|reissue/i.test(label))).toEqual([]);
    });
  });

  it('asks for the history of this gift, not of its donor', async () => {
    await render();
    await vi.waitFor(() => expect(activitySvc.getActivities).toHaveBeenCalled());
    for (const [entity, id] of activitySvc.getActivities.mock.calls) expect([entity, id]).toEqual(['donations', 'd1']);
  });

  it('says that the gift could not be loaded, stays on the page, and loads it on Try again', async () => {
    donationsSvc.getDonation.mockRejectedValueOnce(new Error('connection lost'));
    open();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(pageText()).toContain('We couldn’t load this gift.');
    });
    expect(alerts.showError).not.toHaveBeenCalled();
    const again = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Try again',
    );
    again?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(pageText()).toContain('CA$40.00');
    });
  });

  it('does not offer to try again for a gift that does not exist', async () => {
    donationsSvc.getDonation.mockRejectedValue(
      Object.assign(new TRPCClientError('gone'), { data: { code: 'NOT_FOUND' } }),
    );
    open();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(pageText()).toContain('It may have been deleted');
    });
    expect(pageText()).not.toContain('Try again');
  });
});
