import { Component, input, output, signal, viewChild } from '@angular/core';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';

/**
 * The one question before a Google or Microsoft mailbox is disconnected: whether the emails that were
 * synced from it go too. Every way of closing it other than the red button changes nothing.
 */
@Component({
  selector: 'pc-mailbox-disconnect-dialog',
  imports: [ModalShell],
  template: `
    <pc-modal-shell #dlg [title]="'Disconnect this ' + provider() + ' mailbox?'" icon="x-circle" boxClass="max-w-md">
      <div class="space-y-4 text-xs">
        <p>
          pplCRM will stop receiving and sending email through
          <span class="font-semibold break-all">{{ address() || 'this mailbox' }}</span>. You can connect it again
          later.
        </p>
        <label class="flex cursor-pointer items-start gap-2">
          <input
            #box
            type="checkbox"
            class="checkbox checkbox-sm"
            [checked]="deleteEmails()"
            (change)="deleteEmails.set(box.checked)"
          />
          <span>
            Also delete the emails that were synced from it. They are removed from pplCRM for good and stay in the
            {{ provider() }} mailbox.
          </span>
        </label>
      </div>
      <div pc-modal-footer class="flex gap-2">
        <button type="button" class="btn btn-outline btn-accent" (click)="dlg.requestClose()">Cancel</button>
        <button type="button" class="btn btn-outline btn-error" (click)="confirm()">
          {{ deleteEmails() ? 'Disconnect and delete emails' : 'Disconnect' }}
        </button>
      </div>
    </pc-modal-shell>
  `,
})
export class MailboxDisconnectDialog {
  public readonly provider = input.required<'Google' | 'Microsoft'>();
  public readonly address = input<string | null | undefined>(null);
  /** The user agreed; the value says whether the synced emails go too. */
  public readonly confirmed = output<{ deleteEmails: boolean }>();

  protected readonly deleteEmails = signal(false);
  private readonly dlg = viewChild.required<ModalShell>('dlg');

  public open(): void {
    this.deleteEmails.set(false);
    this.dlg().show();
  }

  protected confirm(): void {
    this.dlg().close();
    this.confirmed.emit({ deleteEmails: this.deleteEmails() });
  }
}
