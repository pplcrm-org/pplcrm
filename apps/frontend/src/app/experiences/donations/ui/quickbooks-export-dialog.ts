import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormField, form, required, validate } from '@angular/forms/signals';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';

import {
  QUICKBOOKS_DATE_FORMATS,
  quickBooksExportSettings,
  type QuickBooksExportSettings,
} from '../../../../../../../libs/common/src';
import { DonationsService } from '../../../services/api/donations-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { focusFirstInvalidField } from '../../../services/focus-first-invalid-field';

const STORAGE_KEY = 'pplcrm.quickbooks-export';

type RememberedSettings = Omit<QuickBooksExportSettings, 'from' | 'to'>;

const FIRST_SETTINGS: RememberedSettings = {
  dateFormat: 'MM/DD/YYYY',
  cardAccount: 'Stripe Clearing',
  otherAccount: 'Undeposited Funds',
  incomeAccount: 'Donations',
};

/** The accounts and date format of the last export made in this browser. */
function rememberedSettings(): RememberedSettings {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    const parsed = quickBooksExportSettings.safeParse(stored);
    if (!parsed.success) return FIRST_SETTINGS;
    const { from: _from, to: _to, ...settings } = parsed.data;
    return settings;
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
  imports: [FormField, Icon, ModalShell],
  templateUrl: './quickbooks-export-dialog.html',
})
export class QuickBooksExportDialog {
  private readonly donationsSvc = inject(DonationsService);
  private readonly alertSvc = inject(AlertService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dlgRef = viewChild.required<ModalShell>('dlg');
  private readonly _loading = createLoadingGate();

  protected readonly dateFormats = QUICKBOOKS_DATE_FORMATS;
  protected readonly submitting = signal(false);
  private readonly settings = signal<QuickBooksExportSettings>({ ...lastMonth(), ...FIRST_SETTINGS });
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
  });

  protected readonly accounts = [
    { id: 'qb-card', label: 'Account for card gifts', field: this.settingsForm.cardAccount },
    { id: 'qb-other', label: 'Account for cash, checks and transfers', field: this.settingsForm.otherAccount },
    { id: 'qb-income', label: 'Account for donation income', field: this.settingsForm.incomeAccount },
  ];

  public open(): void {
    this.settings.set({ ...lastMonth(), ...rememberedSettings() });
    this.settingsForm().reset();
    this.dlgRef().show();
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    this.settingsForm().markAsTouched();
    const parsed = quickBooksExportSettings.safeParse(this.settings());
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
