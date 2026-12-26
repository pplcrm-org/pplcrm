import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormField, email, form, maxLength, min, required } from '@angular/forms/signals';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import {
  CONFIRM_DONATION_ABOVE_CENTS,
  DONATION_METHODS,
  DONATION_METHOD_LABELS,
  ADDRESS_COUNTRIES,
  PERSON_NAME_MAX_LENGTH,
  type DonationMethod,
} from '../../../../../../../libs/common/src';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { focusFirstInvalidField } from '../../../services/focus-first-invalid-field';
import { RecordListsService } from '../../../services/record-lists.service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { DonationsService } from '../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { dollarsToCents } from '../../../shared/dollars-to-cents';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { PersonsService } from '../../persons/services/persons-service';

/** The person a gift is from, as a search row or a person's own page describes them. */
export type DonorSearchResult = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  /** Household address fields when the search row carries them — prefills the address block. */
  street_num?: string | null;
  street1?: string | null;
  apt?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
};

interface NewPerson {
  first_name: string;
  last_name: string;
  email: string;
}

const NO_PERSON: NewPerson = { first_name: '', last_name: '', email: '' };

/** What was typed in the donor search, as the start of a new person: an email address or a name. */
function toNewPerson(typed: string): NewPerson {
  if (typed.includes('@')) return { ...NO_PERSON, email: typed };
  const [first = '', ...rest] = typed.split(/\s+/);
  return { ...NO_PERSON, first_name: first, last_name: rest.join(' ') };
}

/**
 * Today in the viewer's own timezone, as "YYYY-MM-DD". Built from the local calendar parts rather
 * than `toISOString()`, which returns the UTC day and would call a gift entered at 9pm in Toronto
 * tomorrow's.
 */
function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * A country written either way — the ISO code ("CA") or the printed name ("Canada") — to the ISO
 * code, when it is one this app knows. Household records and older gifts carry the name, while the
 * residency rules the server enforces are written in codes, so a gift submitted as "Canada" used to
 * be refused for a workspace that allows "CA". An unrecognized spelling is returned untouched so a
 * country outside the list is still recorded as typed.
 */
function toCountryCode(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  const upper = value.toUpperCase();
  return ADDRESS_COUNTRIES.find((c) => c.code === upper || c.name.toUpperCase() === upper)?.code ?? value;
}

/**
 * Fig. 15 "Record donation" dialog — records an offline gift (cash, check, bank transfer, or a
 * card payment taken outside Stripe checkout) against a donor. Distinct from "Take a card
 * payment" on the person page, which redirects to Stripe Checkout for a real card charge.
 */
@Component({
  selector: 'pc-record-donation-dialog',
  // Only a dialog: out of the flow, so that a page's spacing does not count it as a block.
  host: { class: 'absolute' },
  imports: [Icon, FormField, ModalShell, UserAvatarComponent],
  templateUrl: './record-donation-dialog.html',
})
export class RecordDonationDialog {
  private readonly donationsSvc = inject(DonationsService);
  private readonly personsSvc = inject(PersonsService);
  private readonly alertSvc = inject(AlertService);
  private readonly context = inject(CampaignContextService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly recordLists = inject(RecordListsService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Campaigns §15 — a manually recorded gift joins the fund the recorder is working in, the same
   * way every other record they create does. Named in the dialog so it is never a surprise.
   */
  protected readonly fundName = computed(() => this.context.activeCampaign()?.name ?? 'the office fund');

  /**
   * The workspace's currency code, shown against the Amount field. It was a hardcoded "$", so a
   * workspace billing in pounds asked for an amount under a dollar sign and then confirmed
   * "£50.00 recorded" — the same quoted-one-currency-billed-another problem the workspace currency
   * service exists to end.
   */
  protected readonly currencyCode = computed(() => this.money.currency());

  private readonly dlgRef = viewChild.required<ModalShell>('dlg');
  private readonly _loading = createLoadingGate();

  public readonly saved = output<void>();

  protected readonly methods = DONATION_METHODS;
  protected readonly methodLabels = DONATION_METHOD_LABELS;

  protected readonly donorSearch = signal('');
  protected readonly donorResults = signal<DonorSearchResult[]>([]);
  protected readonly selectedDonor = signal<DonorSearchResult | null>(null);
  protected readonly isSearching = signal(false);
  protected readonly touchedDonor = signal(false);
  /** The text the listed donors were found for. Null until a search for it has finished. */
  private readonly searchedFor = signal<string | null>(null);
  /** The typed text, once its search has finished: only then is it known whether anybody matches. */
  protected readonly newPersonText = computed<string | null>(() => {
    const typed = this.donorSearch().trim();
    return typed && this.searchedFor() === typed ? typed : null;
  });

  /** True while the gift is from somebody who is not in the workspace yet. Stored with the gift. */
  protected readonly addingPerson = signal(false);
  protected readonly newPerson = signal<NewPerson>({ ...NO_PERSON });
  protected readonly newPersonForm = form(this.newPerson, (p) => {
    maxLength(p.first_name, PERSON_NAME_MAX_LENGTH);
    maxLength(p.last_name, PERSON_NAME_MAX_LENGTH);
    email(p.email);
  });
  protected readonly newPersonNamed = computed(() =>
    Boolean(this.newPerson().first_name.trim() || this.newPerson().last_name.trim()),
  );

  /** Who the dialog was opened for, when that is known. The next gift is from the same person. */
  private openedFor: DonorSearchResult | null = null;

  protected readonly amount = signal<number | null>(null);
  /** Signal form over the amount — required, and at least one cent (mirrors the input's min/step). */
  protected readonly amountForm = form(this.amount, (a) => {
    required(a);
    min(a, 0.01);
  });

  protected readonly method = signal<DonationMethod>('card');
  protected readonly submitting = signal(false);
  protected readonly isLoading = this._loading.visible;

  /**
   * The day the money was received, not the day it was typed in. A cheque dropped off on
   * December 31st and entered in January belongs to December's tax year on the receipt, so the
   * field defaults to today and accepts any earlier date.
   */
  protected readonly giftDate = signal(todayIso());
  /** Recomputed each time the dialog opens, so a tab left open overnight still refuses tomorrow. */
  protected readonly latestGiftDate = signal(todayIso());

  protected readonly giftDateError = computed<string | null>(() => {
    const value = this.giftDate().trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Enter the date this gift was received, as YYYY-MM-DD.';
    if (value > this.latestGiftDate()) return 'A gift cannot be dated in the future. Use today or an earlier date.';
    return null;
  });

  // Donor mailing address — required (no gift without an address; receipts must print one).
  // Prefilled from the donor's household when the search row carries it; staff can edit.
  protected readonly street = signal('');
  protected readonly apt = signal('');
  protected readonly city = signal('');
  protected readonly province = signal('');
  protected readonly postal = signal('');
  /** Holds the ISO country code the gift is submitted with, not the printed country name. */
  protected readonly country = signal('');
  protected readonly touchedAddress = signal(false);

  /**
   * What the country picker offers: the known countries by name, plus — when a donor's household
   * carries a country this app does not list — that value as its own option, so prefilling from
   * the household never silently blanks the field.
   */
  protected readonly countryOptions = computed<ReadonlyArray<{ code: string; name: string }>>(() => {
    const current = this.country().trim();
    if (!current || ADDRESS_COUNTRIES.some((c) => c.code === current)) return ADDRESS_COUNTRIES;
    return [{ code: current, name: current }, ...ADDRESS_COUNTRIES];
  });

  /**
   * The workspace's own country as an ISO code, resolved once from the residency context and
   * reused on every later open. It replaces a hardcoded "Canada" that was wrong for every other
   * workspace, and it only fills the field while that field is still blank — the donor's own
   * address always wins. Left blank when the workspace has no country recorded, so staff choose
   * one rather than be handed a country the receipt would then print.
   */
  private readonly workspaceCountry = signal('');

  protected readonly addressInvalid = (): boolean =>
    this.touchedAddress() &&
    !(
      this.street().trim() &&
      this.city().trim() &&
      this.province().trim() &&
      this.postal().trim() &&
      this.country().trim()
    );

  private addressComplete(): boolean {
    return Boolean(
      this.street().trim() &&
      this.city().trim() &&
      this.province().trim() &&
      this.postal().trim() &&
      this.country().trim(),
    );
  }

  /** Everything that can be filled in here, as one text to compare. */
  private readonly entered = computed(() =>
    JSON.stringify([
      this.donorSearch().trim(),
      this.selectedDonor()?.id,
      this.addingPerson() && this.newPerson(),
      this.amount(),
      this.method(),
      this.giftDate(),
      [this.street(), this.apt(), this.city(), this.province(), this.postal(), this.country()],
    ]),
  );
  /** What the dialog filled in by itself. */
  private readonly untouched = signal('');
  /** Closing asks first when something was filled in for a gift that is not recorded. */
  protected readonly hasUnsavedWork = computed(() => !this.submitting() && this.entered() !== this.untouched());

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly searchGuard = createRequestGuard();

  protected readonly donorInvalid = () => this.touchedDonor() && !this.selectedDonor() && !this.addingPerson();
  protected readonly newPersonUnnamed = () => this.touchedDonor() && this.addingPerson() && !this.newPersonNamed();
  protected readonly amountInvalid = () => this.amountForm().invalid() && this.amountForm().touched();
  /** Pass the donor when it is known, as on a person's own page. Nobody has to be searched for then. */
  public open(donor?: DonorSearchResult): void {
    this.openedFor = donor ?? null;
    this.resetForm();
    if (donor) this.selectDonor(donor);
    this.untouched.set(this.entered());
    void this.context.ensureLoaded();
    void this.applyWorkspaceCountry();
    this.dlgRef().show();
    // The search field, which the dialog would start on, is not there when the donor is known.
    this.focusField(donor ? 'rd-amount' : 'rd-donor');
  }

  /** Seeds the country field from the workspace's own country; see {@link workspaceCountry}. */
  private async applyWorkspaceCountry(): Promise<void> {
    if (!this.workspaceCountry()) {
      try {
        const ctx = await this.donationsSvc.getResidencyContext();
        const code = (ctx.country ?? '').trim().toUpperCase();
        this.workspaceCountry.set(ADDRESS_COUNTRIES.some((c) => c.code === code) ? code : '');
      } catch {
        // Leave it blank — an unreachable setting is no reason to guess a country onto a receipt.
        return;
      }
    }
    const code = this.workspaceCountry();
    if (!code || this.country().trim()) return;
    const isUntouched = !this.hasUnsavedWork();
    this.country.set(code);
    if (isUntouched) this.untouched.set(this.entered());
  }

  public close(): void {
    this.dlgRef().close();
  }

  protected nameOf(p: DonorSearchResult): string {
    return `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim();
  }

  protected onDonorSearchChange(value: string): void {
    this.donorSearch.set(value);
    const isCurrent = this.stopSearch();
    if (!value.trim()) {
      this.donorResults.set([]);
      return;
    }
    this.isSearching.set(true);
    this.searchTimer = setTimeout(() => void this.executeSearch(value, isCurrent), 250);
  }

  /** A search for the earlier text must not fill the list any more. Returns the check for a new one. */
  private stopSearch(): () => boolean {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.isSearching.set(false);
    this.searchedFor.set(null);
    return this.searchGuard.begin();
  }

  private async executeSearch(value: string, isCurrent: () => boolean): Promise<void> {
    try {
      const result = await this.personsSvc.getAllWithAddress({ searchStr: value, startRow: 0, endRow: 10 });
      if (!isCurrent()) return;
      const rows = (result as { rows?: unknown[] })?.rows ?? [];
      this.donorResults.set(
        rows.map((raw) => {
          const p = raw as DonorSearchResult & { id: string };
          return {
            id: String(p.id),
            first_name: p.first_name,
            last_name: p.last_name,
            email: p.email,
            street_num: p.street_num,
            street1: p.street1,
            apt: p.apt,
            city: p.city,
            state: p.state,
            zip: p.zip,
            country: p.country,
          };
        }),
      );
      this.searchedFor.set(value.trim());
    } catch {
      if (isCurrent()) this.donorResults.set([]);
    } finally {
      if (isCurrent()) this.isSearching.set(false);
    }
  }

  protected selectDonor(p: DonorSearchResult): void {
    // The address belongs to the donor it was filled in for, never to the next one chosen.
    if (this.selectedDonor() && this.selectedDonor()?.id !== p.id) this.resetAddress();
    this.selectedDonor.set(p);
    this.stopSearch();
    this.donorSearch.set('');
    this.donorResults.set([]);
    // Prefill the mailing address from the donor's household. When the household has one, it
    // replaces the whole block, so two addresses are never mixed on a receipt. When it has none,
    // an address staff typed before choosing the donor is kept.
    const streetLine = [p.street_num, p.street1].filter(Boolean).join(' ');
    if (streetLine || p.city || p.state || p.zip) {
      this.street.set(streetLine);
      this.apt.set(p.apt ?? '');
      this.city.set(p.city ?? '');
      this.province.set(p.state ?? '');
      this.postal.set(p.zip ?? '');
    }
    // Households store the printed country name; the picker and the gift both speak ISO codes.
    if (p.country) this.country.set(toCountryCode(p.country));
  }

  protected clearDonor(): void {
    this.selectedDonor.set(null);
    this.clearNewPerson();
    this.resetAddress();
    this.donorSearch.set('');
    this.donorResults.set([]);
    this.focusField('rd-donor');
  }

  /** The gift is from the person whose name or email address was typed. An address typed so far is kept. */
  protected startNewPerson(typed: string): void {
    this.stopSearch();
    this.donorSearch.set('');
    this.donorResults.set([]);
    this.touchedDonor.set(false);
    this.newPerson.set(toNewPerson(typed));
    this.newPersonForm().reset();
    this.addingPerson.set(true);
    this.focusField('rd-first-name');
  }

  private clearNewPerson(): void {
    this.addingPerson.set(false);
    this.newPerson.set({ ...NO_PERSON });
    this.newPersonForm().reset();
  }

  /** Moves the cursor to a field that may only appear with the next render. */
  private focusField(id: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(`#${id}`)?.focus(), {
      injector: this.injector,
    });
  }

  protected donorName(p: DonorSearchResult): string {
    return `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || p.email || 'this donor';
  }

  /** Records the gift. With `another` the dialog stays open for the next one. */
  protected async submit(another = false): Promise<void> {
    if (this.submitting()) return;
    this.touchedDonor.set(true);
    this.touchedAddress.set(true);
    this.amountForm().markAsTouched();
    this.newPersonForm().markAsTouched();
    const amt = this.amount();
    const donorName = this.enteredDonorName();
    // The date is refused here as well as on the server so the recorder is told before the round-trip.
    const incomplete = this.amountForm().invalid() || !this.addressComplete() || this.giftDateError() !== null;
    if (donorName === null || amt === null || amt <= 0 || incomplete) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }

    const amountCents = dollarsToCents(amt);
    this.submitting.set(true);
    if (amountCents > CONFIRM_DONATION_ABOVE_CENTS && !(await this.confirmLargeGift(amountCents, donorName))) {
      this.submitting.set(false);
      return;
    }
    const end = this._loading.begin();
    const campaignId = this.context.activeCampaignId();
    try {
      const personId = await this.storedDonorId();
      if (!personId) return;
      await this.donationsSvc.recordDonation({
        personId,
        amountCents,
        method: this.method(),
        // Omitted when no context has loaded — the backend then files the gift under the office.
        ...(campaignId ? { campaign_id: campaignId } : {}),
        gift_date: this.giftDate().trim(),
        address: {
          street: this.street().trim(),
          apt: this.apt().trim() || null,
          city: this.city().trim(),
          state: this.province().trim(),
          zip: this.postal().trim(),
          // The ISO code, which is the spelling the workspace's residency rules are written in.
          country: toCountryCode(this.country()),
        },
      });
      this.alertSvc.showSuccess(`Saved. ${this.money.formatUnits(amt)} from ${donorName} recorded`);
      this.saved.emit();
      if (another) this.prepareNextGift();
      else this.close();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t record the donation. Try again.'));
    } finally {
      this.submitting.set(false);
      end();
    }
  }

  /** Who the gift is from, or null while nobody is chosen or the new person is not complete. */
  private enteredDonorName(): string | null {
    if (!this.addingPerson()) {
      const donor = this.selectedDonor();
      return donor && this.donorName(donor);
    }
    if (!this.newPersonNamed() || this.newPersonForm().invalid()) return null;
    const { first_name, last_name } = this.newPerson();
    return `${first_name.trim()} ${last_name.trim()}`.trim();
  }

  /**
   * The chosen donor's id. A new person is stored first and is the chosen donor from then on, so
   * trying again after the gift was refused does not add them a second time. Null when the person
   * could not be stored; the user was told why.
   */
  private async storedDonorId(): Promise<string | null> {
    if (!this.addingPerson()) return this.selectedDonor()?.id ?? null;
    const typed = this.newPerson();
    const person = {
      first_name: typed.first_name.trim() || null,
      last_name: typed.last_name.trim() || null,
      email: typed.email.trim() || null,
    };
    try {
      const created = await this.personsSvc.add(person, { context: { skipErrorHandler: true } });
      const id = String(created.id);
      this.selectedDonor.set({ id, ...person });
      this.clearNewPerson();
      this.recordLists.reload('persons');
      return id;
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t add the person. Try again.'));
      return null;
    }
  }

  /**
   * Makes the dialog ready for the next gift. The method and the date stay, because a stack of
   * cheques is usually entered in one go. The donor and their address stay only when the dialog was
   * opened for that donor.
   */
  private prepareNextGift(): void {
    this.amount.set(null);
    this.amountForm().reset();
    this.touchedDonor.set(false);
    this.touchedAddress.set(false);
    if (!this.openedFor || this.selectedDonor()?.id !== this.openedFor.id) {
      this.selectedDonor.set(null);
      this.resetAddress();
      if (this.openedFor) this.selectDonor(this.openedFor);
    }
    this.untouched.set(this.entered());
    this.focusField(this.openedFor ? 'rd-amount' : 'rd-donor');
  }

  /** There is no upper limit on a gift staff type in, so a large one is read back first. */
  private confirmLargeGift(amountCents: number, donorName: string): Promise<boolean> {
    const amount = this.money.format(amountCents);
    return this.dialogs.confirm({
      title: `Record a gift of ${amount}?`,
      message: `This gift from ${donorName} is above ${this.money.format(CONFIRM_DONATION_ABOVE_CENTS)}. Check that ${amount} is the right amount.`,
      confirmText: `Record ${amount}`,
      cancelText: 'Go back',
    });
  }

  /** Applies a country choice from the picker. Choosing counts as touching the address block. */
  protected setCountry(value: string): void {
    this.country.set(value);
    this.touchedAddress.set(true);
  }

  /** Applies a method choice from the select, narrowing the raw DOM string to DonationMethod. */
  protected setMethod(value: string): void {
    const match = this.methods.find((m) => m === value);
    if (match) this.method.set(match);
  }

  private resetForm(): void {
    this.stopSearch();
    this.donorSearch.set('');
    this.donorResults.set([]);
    this.selectedDonor.set(null);
    this.clearNewPerson();
    this.touchedDonor.set(false);
    this.amount.set(null);
    this.amountForm().reset();
    this.method.set('card');
    this.latestGiftDate.set(todayIso());
    this.giftDate.set(todayIso());
    this.submitting.set(false);
    this.resetAddress();
  }

  private resetAddress(): void {
    this.street.set('');
    this.apt.set('');
    this.city.set('');
    this.province.set('');
    this.postal.set('');
    this.country.set(this.workspaceCountry());
    this.touchedAddress.set(false);
  }
}
