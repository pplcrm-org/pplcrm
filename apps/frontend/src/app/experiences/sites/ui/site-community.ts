import { Component } from '@angular/core';

import { SiteForm } from './site-form';
import { SiteTemplateView } from './site-template';

/** The Community organization template: what a visitor can do as three doors, the programmes, a request form, shifts, events and giving. */
@Component({
  selector: 'pc-site-community',
  imports: [SiteForm],
  templateUrl: './site-community.html',
})
export class SiteCommunity extends SiteTemplateView {}
