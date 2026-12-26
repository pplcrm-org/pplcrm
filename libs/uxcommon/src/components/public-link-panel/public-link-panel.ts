import { Component, inject, input } from '@angular/core';
import { AlertService } from '../alerts/alert-service';
import { Icon } from '../icons/icon';
import { Section } from '../section/section';

/** The address of a public page, to copy or open. Text between the tags stands below the address. */
@Component({
  selector: 'pc-public-link-panel',
  imports: [Icon, Section],
  // The separating line and space of a pc-section: the one inside is an only child, so it has neither.
  host: { class: 'block border-b border-line py-5 first:pt-0 last:border-b-0 last:pb-0' },
  templateUrl: './public-link-panel.html',
})
export class PublicLinkPanel {
  readonly url = input.required<string>();
  readonly label = input<string>('Public link');
  readonly subtitle = input<string>('Share this link so people can sign up.');

  private readonly alertSvc = inject(AlertService);

  protected copyUrl(): void {
    navigator.clipboard
      .writeText(this.url())
      .then(() => {
        this.alertSvc.showSuccess('Link copied');
      })
      .catch((_e) => this.alertSvc.showError('We couldn’t copy the link. Select it and copy it manually.'));
  }
}
