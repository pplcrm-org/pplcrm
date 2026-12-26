import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { PublicPageMeta } from '../../public-page-meta';
import { PublicMessage } from './public-message';
import { PublicPage } from './public-page';

/** What a supporter sees at an address that is none of an organization's pages. */
@Component({
  selector: 'pc-public-not-found-page',
  imports: [PublicMessage, PublicPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pc-public-page>
      <pc-public-message heading="Page not found">
        <p>Check the address, or ask the organization that sent you here for a new link.</p>
      </pc-public-message>
    </pc-public-page>
  `,
})
export class PublicNotFoundPage {
  constructor() {
    inject(PublicPageMeta).setNotFound('page');
  }
}
