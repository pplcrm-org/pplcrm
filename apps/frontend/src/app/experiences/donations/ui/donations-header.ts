import type { HelpArticleId } from '@common/help-index';
import { Component, input, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { TabBar } from '@uxcommon/components/tabs/tabs';
import { CanWriteDirective } from '@uxcommon/write-access';

import { DONATION_TABS } from './donation-tabs';
import { QuickBooksExportDialog } from './quickbooks-export-dialog';
import { RecordDonationDialog } from './record-donation-dialog';

/**
 * The top of every Donations tab: the count, the same buttons and the tabs. The tabs share it so that
 * nothing above the tab bar changes when the reader goes from one tab to another.
 */
@Component({
  selector: 'pc-donations-header',
  imports: [
    CanWriteDirective,
    GridHeaderComponent,
    Icon,
    QuickBooksExportDialog,
    RecordDonationDialog,
    RouterLink,
    TabBar,
  ],
  host: { class: 'block' },
  template: `
    <pc-grid-header
      title="Donations"
      [description]="description()"
      [helpArticle]="helpArticle()"
      [totalSentence]="sentence()"
    >
      <button
        *pcCanWrite
        id="quickbooks-export-btn"
        type="button"
        class="btn btn-outline btn-accent btn-sm"
        (click)="quickBooksDialog().open()"
      >
        <pc-icon name="arrow-down-tray" [size]="4"></pc-icon>
        QuickBooks export
      </button>
      <button
        *pcCanWrite
        id="record-donation-btn"
        type="button"
        class="btn btn-outline btn-primary btn-sm"
        (click)="openRecordDonation()"
      >
        <pc-icon name="plus" [size]="4"></pc-icon>
        Record donation
      </button>
      <a
        *pcCanWrite
        routerLink="/donation-pages/add"
        class="btn btn-primary btn-sm"
        title="Make a public page that takes card payments and records each gift here"
      >
        <pc-icon name="plus" [size]="4"></pc-icon>
        New donation page
      </a>
    </pc-grid-header>
    <pc-tab-bar class="mb-4" [tabs]="tabs" variant="underline" label="Donations" />
    <!-- A gift recorded here ticks DonationsChangedService, which reloads the pages that show gifts. -->
    <pc-record-donation-dialog />
    <pc-quickbooks-export-dialog />
  `,
})
export class DonationsHeader {
  public readonly description = input.required<string>();
  public readonly helpArticle = input<HelpArticleId | ''>('donations');
  /** The count of this tab, such as "3 active pledges"; null until it is known. */
  public readonly sentence = input<string | null>(null);

  protected readonly tabs = DONATION_TABS;
  protected readonly quickBooksDialog = viewChild.required(QuickBooksExportDialog);
  private readonly dialog = viewChild.required(RecordDonationDialog);

  public openRecordDonation(): void {
    this.dialog().open();
  }
}
