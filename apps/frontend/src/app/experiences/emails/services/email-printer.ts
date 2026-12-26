import { inject, Service } from '@angular/core';
import { allowsInlineImages } from '@common';

import type { EmailType } from '../../../../../../../libs/common/src/lib/models';
import { environment } from '../../../../environments/environment';
import { buildEmailFrameDocument } from '../ui/email-body/email-frame-document';
import { printDocument } from '../ui/email-body/print-document';
import { EmailImagesStore } from './store/email-images.store';
import { EmailsStore } from './store/emailstore';
import { DateFormatService } from '../../../shared/services/date-format.service';

interface Recipient {
  email?: string | null;
}

interface EmailDetails {
  date_sent?: string | Date | null;
  to_list?: Recipient[];
  cc_list?: Recipient[];
}

/**
 * Prints one email: its subject, sender, recipients and date, then the whole message. Printing the
 * page instead would print the inbox around it and only the visible part of the message.
 */
@Service()
export class EmailPrinter {
  private readonly dates = inject(DateFormatService);
  private readonly images = inject(EmailImagesStore);
  private readonly store = inject(EmailsStore);

  /** Rejects if the message cannot be loaded. */
  public async print(email: EmailType): Promise<void> {
    const id = String(email.id);
    const shown = this.store.getEmailBodyById(id)();
    const { body, header } =
      shown === undefined
        ? await this.store.loadEmailWithHeaders(id)
        : { body: shown, header: this.store.getEmailHeaderById(id)() };

    const { srcdoc } = buildEmailFrameDocument(body, {
      inlineImagePrefix: allowsInlineImages(email.folder_id)
        ? `${environment.apiUrl}/api/emails/${encodeURIComponent(id)}/attachments/cid/`
        : null,
      showRemoteImages: this.images.mayShow(email),
      heading: this.heading(email, header?.email),
    });
    await printDocument(srcdoc);
  }

  private heading(email: EmailType, details: EmailDetails | undefined): HTMLElement {
    const addresses = (list: Recipient[] | undefined): string =>
      (list ?? [])
        .map((recipient) => recipient.email)
        .filter(Boolean)
        .join(', ');
    const sent = details?.date_sent ?? email.date_sent;
    const lines: [string, string][] = [
      ['From', email.from_email ?? ''],
      ['To', addresses(details?.to_list) || (email.to_email ?? '')],
      ['Cc', addresses(details?.cc_list)],
      ['Date', sent ? `${this.dates.format(sent, 'weekday')}, ${this.dates.formatDateTimeForRecord(sent)}` : ''],
    ];

    const heading = document.createElement('header');
    heading.style.cssText = 'margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid #9ca3af';
    const title = document.createElement('h1');
    title.style.cssText = 'margin:0 0 8px;font-size:18px';
    title.textContent = email.subject || '(no subject)';
    heading.append(title);
    for (const [label, value] of lines) {
      if (!value) continue;
      const line = document.createElement('div');
      line.textContent = `${label}: ${value}`;
      heading.append(line);
    }
    return heading;
  }
}
