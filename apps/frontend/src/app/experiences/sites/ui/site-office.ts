import { Component } from '@angular/core';

import { SiteForm } from './site-form';
import { SiteTemplateView } from './site-template';

/** The Constituency office template: what the office helps with, a request form, events and contact details. */
@Component({
  selector: 'pc-site-office',
  imports: [SiteForm],
  templateUrl: './site-office.html',
})
export class SiteOffice extends SiteTemplateView {}
