import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { RecordDonationDialog } from './record-donation-dialog';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { DonationsService } from '../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { RecordListsService } from '../../../services/record-lists.service';
import { PersonsService } from '../../persons/services/persons-service';

describe('RecordDonationDialog', () => {
  let component: RecordDonationDialog;
  let fixture: ComponentFixture<RecordDonationDialog>;
  let mockDonationsSvc: any;
  let mockPersonsSvc: any;
  let mockAlertSvc: any;
  let mockDialogs: any;

  const donor = { id: 'p1', first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' };

  /**
   * The gift date the dialog defaults to: today in the viewer's own timezone as YYYY-MM-DD.
   * Built from the local calendar parts, matching the component — `toISOString()` would give the
   * UTC day and disagree with the component after 7pm in Toronto.
   */
  const todayIso = (): string => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  };

  beforeEach(async () => {
    mockDonationsSvc = {
      recordDonation: vi.fn().mockResolvedValue({ id: 'd1' }),
    };
    mockPersonsSvc = {
      getAllWithAddress: vi.fn().mockResolvedValue({ rows: [donor] }),
      add: vi.fn().mockResolvedValue({ id: 'p9' }),
    };
    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };

    mockDialogs = { confirm: vi.fn().mockResolvedValue(true) };

    await TestBed.configureTestingModule({
      imports: [RecordDonationDialog],
      providers: [
        { provide: DonationsService, useValue: mockDonationsSvc },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ConfirmDialogService, useValue: mockDialogs },
        { provide: RecordListsService, useValue: { reload: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(RecordDonationDialog);
    component = fixture.componentInstance;
    fixture.detectChanges();
    // jsdom doesn't implement <dialog>.showModal/close — stub them so open()/close() don't throw.
    const dlgEl = fixture.nativeElement.querySelector('dialog');
    dlgEl.showModal = vi.fn();
    dlgEl.close = vi.fn();
  });

  // money2-11: no setting turns on automatic tax receipts.
  it('says what the donor receives, and where official tax receipts come from', () => {
    const text = ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain(
      'If the donor has an email address on file, they are emailed a donation receipt when you save.',
    );
    expect(text).toContain(
      'Official tax receipts are separate: the year-end run issues them, or you issue one from the gift’s page.',
    );
    expect(text).not.toContain('auto-issue');
  });

  // G8-3: the background of the field covered the code, because the field came later in the page.
  it('places the currency code after the amount field, so that the field does not cover it', () => {
    const input = (fixture.nativeElement as HTMLElement).querySelector('#rd-amount');
    expect(input?.nextElementSibling?.textContent?.trim()).toBe('CAD');
  });

  it('should not submit without a selected donor or a positive amount', async () => {
    await component['submit']();
    expect(mockDonationsSvc.recordDonation).not.toHaveBeenCalled();
    expect(component['donorInvalid']()).toBe(true);
  });

  /** Fill the required mailing-address block — no gift is recorded without one (receipts print it). */
  const fillAddress = () => {
    component['street'].set('12 Maple Ave');
    component['city'].set('Ottawa');
    component['province'].set('ON');
    component['postal'].set('K1A 0A1');
    component['country'].set('CA');
  };

  it('should not submit without the donor mailing address', async () => {
    component['selectDonor'](donor);
    component['amount'].set(50);
    component['street'].set('');
    component['city'].set('');

    await component['submit']();

    expect(mockDonationsSvc.recordDonation).not.toHaveBeenCalled();
    expect(component['addressInvalid']()).toBe(true);
  });

  it('should record the donation with the donor, amount in cents, method, gift date, and mailing address', async () => {
    component['selectDonor'](donor);
    component['amount'].set(50);
    component['method'].set('cash');
    fillAddress();

    await component['submit']();

    // No `campaign_id`: no campaign context has loaded here, so the gift is left for the backend
    // to file under the office fund rather than sent with an empty campaign.
    expect(mockDonationsSvc.recordDonation).toHaveBeenCalledWith({
      personId: 'p1',
      amountCents: 5000,
      method: 'cash',
      gift_date: todayIso(),
      // The country goes out as the ISO code, which is the spelling the server's residency rules
      // compare against — a gift submitted as "Canada" was refused by a workspace allowing "CA".
      address: { street: '12 Maple Ave', apt: null, city: 'Ottawa', state: 'ON', zip: 'K1A 0A1', country: 'CA' },
    });
    // No receipt claim in the toast: whether a receipt is issued depends on workspace settings.
    // The amount is formatted in the workspace currency — here the CAD default, so "CA$".
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Saved. CA$50.00 from Jane Doe recorded');
  });

  describe('a large gift', () => {
    const submitAmount = async (dollars: number): Promise<void> => {
      component['selectDonor'](donor);
      component['amount'].set(dollars);
      fillAddress();
      await component['submit']();
    };

    it('is read back before it is recorded', async () => {
      await submitAmount(10_000.01);

      expect(mockDialogs.confirm).toHaveBeenCalledWith({
        title: 'Record a gift of CA$10,000.01?',
        message: 'This gift from Jane Doe is above CA$10,000.00. Check that CA$10,000.01 is the right amount.',
        confirmText: 'Record CA$10,000.01',
        cancelText: 'Go back',
      });
      expect(mockDonationsSvc.recordDonation).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 1_000_001 }));
    });

    it('is not recorded when staff go back, and can be submitted again', async () => {
      mockDialogs.confirm.mockResolvedValue(false);
      await submitAmount(100_000);
      expect(mockDonationsSvc.recordDonation).not.toHaveBeenCalled();
      expect(component['submitting']()).toBe(false);
      expect(component['amount']()).toBe(100_000);
    });

    it('of exactly 10,000.00 is recorded without a question', async () => {
      await submitAmount(10_000);
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(mockDonationsSvc.recordDonation).toHaveBeenCalledTimes(1);
    });
  });

  it('turns a household country name into its ISO code when prefilling from the donor', () => {
    component['selectDonor']({ ...donor, country: 'Canada' });
    expect(component['country']()).toBe('CA');
  });

  it('recognises a donor from India, a country the workspace can accept donors from', () => {
    component['selectDonor']({ ...donor, country: 'India' });
    expect(component['country']()).toBe('IN');
  });

  it('submits a country the app does not list exactly as it was recorded', async () => {
    component['selectDonor']({ ...donor, country: 'Kenya' });
    component['amount'].set(50);
    component['street'].set('12 Maple Ave');
    component['city'].set('Nairobi');
    component['province'].set('Nairobi');
    component['postal'].set('00100');

    await component['submit']();

    expect(mockDonationsSvc.recordDonation).toHaveBeenCalledWith(
      expect.objectContaining({ address: expect.objectContaining({ country: 'Kenya' }) }),
    );
    // …and the picker keeps offering it, so opening the dialog does not blank the field.
    expect(component['countryOptions']()[0]).toEqual({ code: 'Kenya', name: 'Kenya' });
  });

  it('should show an error alert when the save fails', async () => {
    mockDonationsSvc.recordDonation.mockRejectedValue(new Error('Choose who gave this gift. Receipts need a name.'));
    component['selectDonor'](donor);
    component['amount'].set(50);
    fillAddress();

    await component['submit']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Choose who gave this gift. Receipts need a name.');
  });

  it('should search for donors and populate results', async () => {
    vi.useFakeTimers();
    try {
      component['onDonorSearchChange']('jane');
      await vi.advanceTimersByTimeAsync(300);
    } finally {
      // Without the finally, a failure above leaves fake timers active for the rest of the file.
      vi.useRealTimers();
    }
    await fixture.whenStable();

    expect(mockPersonsSvc.getAllWithAddress).toHaveBeenCalledWith({ searchStr: 'jane', startRow: 0, endRow: 10 });
    expect(component['donorResults']()).toEqual([donor]);
  });

  // UX-06, UX-07
  it('sends the address and the date typed in the fields, but no date after today', async () => {
    const type = (id: string, value: string, event = 'input'): void => {
      const field = fixture.nativeElement.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement;
      field.value = value;
      field.dispatchEvent(new Event(event));
    };
    component['selectDonor'](donor);
    component['amount'].set(50);
    type('rd-street', '5 Rue Haute');
    type('rd-city', 'Lille');
    type('rd-province', 'HDF');
    type('rd-postal', '59000');
    type('rd-country', 'FR', 'change');
    type('rd-gift-date', '2999-01-01');
    await component['submit']();
    expect(mockDonationsSvc.recordDonation).not.toHaveBeenCalled();

    type('rd-gift-date', '2025-12-31');
    await component['submit']();
    expect(mockDonationsSvc.recordDonation.mock.calls).toEqual([
      [
        expect.objectContaining({
          gift_date: '2025-12-31',
          address: { street: '5 Rue Haute', apt: null, city: 'Lille', state: 'HDF', zip: '59000', country: 'FR' },
        }),
      ],
    ]);
  });

  describe('opened for a known donor, new donors and several gifts in a row', () => {
    const jane = {
      ...donor,
      street_num: '12',
      street1: 'Maple Ave',
      apt: '4',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
    };
    const janesAddress = {
      street: '12 Maple Ave',
      apt: '4',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'CA',
    };
    const recorded = (): any[] => mockDonationsSvc.recordDonation.mock.calls.map(([gift]: [any]) => gift);
    const pageText = (): string => {
      fixture.detectChanges();
      return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
    };

    beforeEach(() => {
      vi.spyOn(TestBed.inject(CampaignContextService), 'ensureLoaded').mockResolvedValue(undefined);
      mockDonationsSvc.getResidencyContext = vi.fn().mockResolvedValue({ country: 'CA' });
    });

    /** Types a name in the donor search and waits until its search has finished. */
    async function searchFor(typed: string, found: unknown[]): Promise<void> {
      mockPersonsSvc.getAllWithAddress.mockResolvedValue({ rows: found });
      component['onDonorSearchChange'](typed);
      await vi.waitFor(() => expect(component['newPersonText']()).toBe(typed));
    }

    it('records a cheque from the donor it was opened for, at their address', async () => {
      component.open(jane);
      component['method'].set('check');
      component['amount'].set(25.55);
      await component['submit']();

      expect(recorded()).toEqual([
        expect.objectContaining({ personId: 'p1', amountCents: 2555, method: 'check', address: janesAddress }),
      ]);
    });

    it('records two gifts from that donor, and keeps an address corrected for the first one', async () => {
      const close = vi.spyOn(component, 'close');
      component.open(jane);
      component['street'].set('14 Maple Ave');
      component['method'].set('check');
      component['giftDate'].set('2026-01-05');
      component['amount'].set(25);
      await component['submit'](true);
      expect(close).not.toHaveBeenCalled();
      expect(component['amount']()).toBeNull();

      component['amount'].set(25.5);
      await component['submit']();
      expect(close).toHaveBeenCalledTimes(1);
      expect(recorded()).toEqual(
        [2500, 2550].map((amountCents) =>
          expect.objectContaining({
            personId: 'p1',
            amountCents,
            method: 'check',
            gift_date: '2026-01-05',
            address: { ...janesAddress, street: '14 Maple Ave' },
          }),
        ),
      );
    });

    it('asks for the next donor and address when it was not opened for anybody', async () => {
      component.open();
      component['selectDonor'](jane);
      component['amount'].set(25);
      await component['submit'](true);

      expect(component['selectedDonor']()).toBeNull();
      expect(component['street']()).toBe('');
      expect(pageText()).not.toContain('Choose who gave this gift');
      component['amount'].set(25);
      await component['submit'](true);
      expect(recorded()).toHaveLength(1);
    });

    it('offers to add the typed name only after the search for it has finished', async () => {
      component.open();
      component['onDonorSearchChange']('Sam Lee');
      expect(pageText()).not.toContain('No match');
      await searchFor('Sam Lee', []);
      expect(pageText()).toMatch(/No match\. ?Add Sam Lee as a new person/);
    });

    it('does not say that nobody matches when the search failed', async () => {
      component.open();
      mockPersonsSvc.getAllWithAddress.mockRejectedValue(new Error('offline'));
      component['onDonorSearchChange']('Sam');
      await vi.waitFor(() => expect(mockPersonsSvc.getAllWithAddress).toHaveBeenCalled());
      await fixture.whenStable();
      expect(pageText()).not.toContain('No match');
    });

    it('adds the new person together with the gift, and records the gift for them', async () => {
      component.open();
      await searchFor('Sam van Lee', []);
      component['startNewPerson']('Sam van Lee');
      expect(mockPersonsSvc.add).not.toHaveBeenCalled();
      fillAddress();
      component['amount'].set(40);
      await component['submit']();

      expect(mockPersonsSvc.add).toHaveBeenCalledTimes(1);
      expect(mockPersonsSvc.add.mock.calls[0][0]).toEqual({ first_name: 'Sam', last_name: 'van Lee', email: null });
      expect(recorded()).toEqual([expect.objectContaining({ personId: 'p9', amountCents: 4000 })]);
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Saved. CA$40.00 from Sam van Lee recorded');
    });

    it('does not add the new person twice when the gift is refused the first time', async () => {
      component.open();
      component['startNewPerson']('Sam Lee');
      fillAddress();
      component['amount'].set(40);
      mockDonationsSvc.recordDonation.mockRejectedValueOnce(new Error('offline'));
      await component['submit']();
      await component['submit']();

      expect(mockPersonsSvc.add).toHaveBeenCalledTimes(1);
      expect(recorded().map((gift) => gift.personId)).toEqual(['p9', 'p9']);
    });

    it('records nothing when the new person has no name, or cannot be stored', async () => {
      component.open();
      component['startNewPerson']('sam@example.com');
      expect(component['newPerson']()).toEqual({ first_name: '', last_name: '', email: 'sam@example.com' });
      fillAddress();
      component['amount'].set(40);
      await component['submit']();
      expect(mockPersonsSvc.add).not.toHaveBeenCalled();

      component['newPerson'].update((p) => ({ ...p, first_name: 'Sam' }));
      mockPersonsSvc.add.mockRejectedValue(new Error('taken'));
      await component['submit']();
      expect(mockAlertSvc.showError).toHaveBeenCalled();
      expect(recorded()).toEqual([]);
      expect(component['addingPerson']()).toBe(true);
    });

    it('has a visible label for every address field', () => {
      const labels = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLLabelElement>('fieldset label')];
      expect(labels.map((label) => [label.htmlFor, label.textContent?.trim()])).toEqual([
        ['rd-street', 'Street'],
        ['rd-apt', 'Unit (optional)'],
        ['rd-city', 'City'],
        ['rd-province', 'Province or state'],
        ['rd-postal', 'Postal code'],
        ['rd-country', 'Country'],
      ]);
    });
  });

  // P1:FE-6
  describe('a donor search that answers late', () => {
    const SEARCH_PAUSE_MS = 300;
    const sam = { id: 'p2', first_name: 'Sam', last_name: 'Lee', email: 'sam@example.com' };
    let answerSlow: (result: { rows: unknown[] }) => void;

    const shownDonors = (): (string | null)[] => component['donorResults']().map((p) => p.first_name);

    /** Types "ja" and waits until its request, which does not answer yet, was sent. */
    async function searchSlowly(): Promise<void> {
      mockPersonsSvc.getAllWithAddress.mockReturnValueOnce(new Promise((resolve) => (answerSlow = resolve)));
      component['onDonorSearchChange']('ja');
      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      expect(mockPersonsSvc.getAllWithAddress).toHaveBeenCalledTimes(1);
    }

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('does not replace the donors found for the text typed after it', async () => {
      await searchSlowly();
      mockPersonsSvc.getAllWithAddress.mockResolvedValue({ rows: [sam] });
      component['onDonorSearchChange']('sam');
      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      expect(shownDonors()).toEqual(['Sam']);

      answerSlow({ rows: [donor] });
      await vi.advanceTimersByTimeAsync(0);
      expect(shownDonors()).toEqual(['Sam']);
    });

    it.each([
      ['a donor was chosen', () => component['selectDonor'](sam)],
      ['the search box was emptied', () => component['onDonorSearchChange']('')],
      ['the dialog was opened again', () => component.open()],
    ])('shows nothing after %s', async (_what, act) => {
      vi.spyOn(TestBed.inject(CampaignContextService), 'ensureLoaded').mockResolvedValue(undefined);
      mockDonationsSvc.getResidencyContext = vi.fn().mockResolvedValue({ country: null });
      await searchSlowly();
      act();
      answerSlow({ rows: [donor] });
      await vi.advanceTimersByTimeAsync(SEARCH_PAUSE_MS);
      expect(shownDonors()).toEqual([]);
      expect(component['isSearching']()).toBe(false);
    });
  });

  // The address printed on a tax receipt must be the donor's own.
  describe('mailing address when the donor changes', () => {
    const withAddress = {
      ...donor,
      street_num: '12',
      street1: 'Maple Ave',
      apt: '4',
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      country: 'Canada',
    };
    const other = { id: 'p2', first_name: 'Sam', last_name: 'Lee', email: 'sam@example.com' };
    const address = () => ({
      street: component['street'](),
      apt: component['apt'](),
      city: component['city'](),
      province: component['province'](),
      postal: component['postal'](),
    });
    const blank = { street: '', apt: '', city: '', province: '', postal: '' };

    it('does not keep the first donor’s address for a second donor who has none', async () => {
      component['selectDonor'](withAddress);
      expect(component['street']()).toBe('12 Maple Ave');

      component['clearDonor']();
      expect(address()).toEqual(blank);
      component['selectDonor'](other);
      component['amount'].set(50);
      await component['submit']();

      expect(address()).toEqual(blank);
      expect(mockDonationsSvc.recordDonation).not.toHaveBeenCalled();
    });

    it('replaces the whole address, so a part the second donor lacks is not left over', () => {
      component['selectDonor'](withAddress);
      component['selectDonor']({ ...other, street_num: '9', street1: 'Oak St', city: 'Guelph', state: 'ON' });

      expect(address()).toEqual({ street: '9 Oak St', apt: '', city: 'Guelph', province: 'ON', postal: '' });
    });

    it('keeps an address typed before a donor with no address is chosen', () => {
      fillAddress();
      component['selectDonor'](other);

      expect(component['street']()).toBe('12 Maple Ave');
    });
  });

  describe('closing', () => {
    const page = () => fixture.nativeElement as HTMLElement;
    beforeEach(() => {
      vi.spyOn(TestBed.inject(CampaignContextService), 'ensureLoaded').mockResolvedValue(undefined);
      const dialog = page().querySelector('dialog')!;
      dialog.showModal = () => (dialog.open = true);
      dialog.close = vi.fn(() => (dialog.open = false));
    });
    const press = async (name: string) => {
      fixture.detectChanges();
      Array.from(page().querySelectorAll('button'))
        .find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.trim() === name)
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const closed = () => vi.mocked(page().querySelector('dialog')!.close).mock.calls.length;

    it.each(['Cancel', 'Close'])('asks first when something was filled in (%s)', async (name) => {
      mockDialogs.confirm.mockResolvedValue(false);
      component.open(donor);
      component['amount'].set(50);
      await press(name);
      expect(mockDialogs.confirm).toHaveBeenCalledOnce();
      expect(closed()).toBe(0);

      mockDialogs.confirm.mockResolvedValue(true);
      await press(name);
      expect(closed()).toBe(1);
    });

    it('does not ask when the dialog holds only what it filled in by itself', async () => {
      mockDonationsSvc.getResidencyContext = vi.fn().mockResolvedValue({ country: 'CA' });
      component.open(donor);
      await vi.waitFor(() => expect(component['country']()).toBe('CA'));
      await press('Cancel');
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(closed()).toBe(1);
    });

    it('does not ask after “Record and add another” when the next gift was not started', async () => {
      component.open(donor);
      component['amount'].set(50);
      fillAddress();
      await component['submit'](true);
      await press('Cancel');
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(closed()).toBe(1);
    });
  });
});
