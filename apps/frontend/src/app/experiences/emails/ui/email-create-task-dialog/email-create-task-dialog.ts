import { Component, inject, input, viewChild } from '@angular/core';
import { escapeHtml } from '@common';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { DateFormatService } from '../../../../shared/services/date-format.service';
import { NewTaskDialog } from '../../../tasks/ui/new-task-dialog';

/** Fills in the New task window from an email: a title, a link to the thread, and the sender as the person. */
@Component({
  selector: 'pc-email-create-task-dialog',
  imports: [NewTaskDialog],
  template: `<pc-new-task-dialog />`,
})
export class EmailCreateTaskDialog {
  private readonly dates = inject(DateFormatService);
  private readonly dialog = viewChild.required(NewTaskDialog);

  public readonly email = input.required<EmailType>();
  /** The person in the CRM who sent the email, if there is one. */
  public readonly person = input<{ id: string; first_name?: string | null; last_name?: string | null } | null>(null);

  public open(): void {
    const em = this.email();
    const sender = this.person();
    const subject = em.subject || '(no subject)';
    this.dialog().open(
      {
        // Prefill a sensible title so the task reads as a follow-up on this thread (§3).
        name: `Follow up: ${subject}`,
        details: this.detailsOf(em, subject),
        person: sender && {
          id: String(sender.id),
          name: [sender.first_name, sender.last_name].filter(Boolean).join(' ') || em.from_email || 'The sender',
        },
      },
      { note: 'The email thread stays linked to the task.', richDetails: true },
    );
  }

  /** The sender controls the name, address and subject, and the task page shows details as HTML, so all are escaped. */
  private detailsOf(em: EmailType, subject: string): string {
    const date = em.date_sent ? new Date(em.date_sent) : new Date(em.updated_at);
    const datePart = `${this.dates.format(date, 'shortWeekday')}, ${this.dates.formatDateTimeForRecord(date, 'compact')}`;
    const address = escapeHtml(em.from_email ?? '');
    const fromPart = em.from_name ? `${escapeHtml(em.from_name)} &lt;${address}&gt;` : address;
    const safeSubject = escapeHtml(subject);
    return (
      `<p><a href="/inbox?email=${encodeURIComponent(em.id)}">View email thread: ${safeSubject}</a></p>` +
      `<p>From: ${fromPart}<br>Date: ${escapeHtml(datePart)}<br>Subject: ${safeSubject}</p>`
    );
  }
}
