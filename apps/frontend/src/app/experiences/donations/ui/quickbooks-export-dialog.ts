import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormField, form, required, validate } from '@angular/forms/signals';
import { isPrivilegedRole } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';

import {
  QUICKBOOKS_DATE_FORMATS,
  quickBooksExportSettings,
  type QuickBooksExportSettings,
} from '../../../../../../../libs/common/src';
import { AuthService } from '../../../auth/auth-service';
import { DonationsService } from '../../../services/api/donations-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { focusFirstInvalidField } from '../../../services/focus-first-invalid-field';

const STORAGE_KEY = 'pplcrm.quickbooks-export';

/** The form's own shape: the Stripe accounts keep their names while the option is off. */
type DialogSettings = Omit<QuickBooksExportSettings, 'stripe'> & {
  includeStripe: boolean;
  feeAccount: string;
  bankAccount: string;
};
type RememberedSettings = Omit<DialogSettings, 'from' | 'to'>;

const FIRST_SETTINGS: RememberedSettings = {
  dateFormat: 'MM/DD/YYYY',
  cardAccount: 'Stripe Clearing',
  otherAccount: 'Undeposited Funds',
  incomeAccount: 'Donations',
  includeStripe: false,
  feeAccount: 'Stripe Fees',
  bankAccount: 'Checking',
};

/** The accounts and date format of the last export made in this browser. */
function rememberedSettings(): RememberedSettings {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    const parsed = quickBooksExportSettings.safeParse(stored);
    if (!parsed.success) return FIRST_SETTINGS;
    const { from: _from, to: _to, stripe, ...settings } = parsed.data;
    return { ...FIRST_SETTINGS, ...settings, ...stripe, includeStripe: stripe !== undefined };
  } catch {
    return FIRST_SETTINGS;
  }
}

/** A day of the viewer's own calendar as "YYYY-MM-DD". */
function isoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`;
}

function lastMonth(): Pick<QuickBooksExportSettings, 'from' | 'to'> {
  const now = new Date();
  return {
    from: isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
    // Day 0 of this month is the last day of the one before.
    to: isoDay(new Date(now.getFullYear(), now.getMonth(), 0)),
  };
}

/** Asks for the dates and accounts of a QuickBooks journal, and queues the export. */
@Component({
  selector: 'pc-quickbooks-export-dialog',
  // Only a dialog: out of the flow, so that a page's spacing does not count it as a block.
  host: { class: 'absolute' },
  imports: [FormField, Icon, ModalShell, NgTemplateOutlet],
  templateUrl: './quickbooks-export-dialog.html',
})
export class QuickBooksExportDialog {
  private readonly donationsSvc = inject(DonationsService);
  private readonly alertSvc = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dlgRef = viewChild.required<ModalShell>('dlg');
  private readonly _loading = createLoadingGate();

  protected readonly dateFormats = QUICKBOOKS_DATE_FORMATS;
  protected readonly submitting = signal(false);
  private readonly settings = signal<DialogSettings>({ ...lastMonth(), ...FIRST_SETTINGS });
  /** Payouts show the workspace's bank side. The server refuses them to anyone else too. */
  protected readonly canExportStripe = computed(() => isPrivilegedRole(this.auth.getUser()?.role));
  protected readonly settingsForm = form(this.settings, (p) => {
    required(p.from, { message: 'Choose the first day.' });
    required(p.to, { message: 'Choose the last day.' });
    validate(p.to, ({ value, valueOf }) =>
      value() && value() < valueOf(p.from)
        ? { kind: 'order', message: 'The last day must not be before the first.' }
        : undefined,
    );
    for (const account of [p.cardAccount, p.otherAccount, p.incomeAccount]) {
      validate(account, ({ value }) =>
        value().trim() ? undefined : { kind: 'account', message: 'Enter the account’s name in QuickBooks.' },
      );
    }
    for (const account of [p.feeAccount, p.bankAccount]) {
      validate(account, ({ value, valueOf }) =>
        !valueOf(p.includeStripe) || value().trim()
          ? undefined
          : { kind: 'account', message: 'Enter the account’s name in QuickBooks.' },
      );
    }
  });

  protected readonly accounts = [
    { id: 'qb-card', label: 'Account for card gifts', field: this.settingsForm.cardAccount },
    { id: 'qb-other', label: 'Account for cash, checks and transfers', field: this.settingsForm.otherAccount },
    { id: 'qb-income', label: 'Account for donation income', field: this.settingsForm.incomeAccount },
  ];
  private readonly stripeAccounts = [
    { id: 'qb-fees', label: 'Account for Stripe and pplCRM fees', field: this.settingsForm.feeAccount },
    { id: 'qb-bank', label: 'Bank account that receives payouts', field: this.settingsForm.bankAccount },
  ];
  protected readonly shownStripeAccounts = computed(() =>
    this.settingsForm.includeStripe().value() ? this.stripeAccounts : [],
  );

  public open(): void {
    const remembered = rememberedSettings();
    this.settings.set({
      ...lastMonth(),
      ...remembered,
      includeStripe: remembered.includeStripe && this.canExportStripe(),
    });
    this.settingsForm().reset();
    this.dlgRef().show();
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    this.settingsForm().markAsTouched();
    const { includeStripe, feeAccount, bankAccount, ...settings } = this.settings();
    const parsed = quickBooksExportSettings.safeParse({
      ...settings,
      ...(includeStripe ? { stripe: { feeAccount, bankAccount } } : {}),
    });
    if (this.settingsForm().invalid() || !parsed.success) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }
    this.submitting.set(true);
    using _ = this._loading.begin();
    try {
      await this.donationsSvc.queueQuickBooksExport(parsed.data);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed.data));
      this.alertSvc.showSuccess('Export queued. Download the file from Exports when it’s ready.');
      this.dlgRef().close();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t start the QuickBooks export. Try again.'));
    } finally {
      this.submitting.set(false);
    }
  }
}
