import { Component } from '@angular/core';

import { SiteForm } from './site-form';
import { SiteTemplateView } from './site-template';

/** The Congregation template: a service time up front, a visit form, giving and ways to serve. */
@Component({
  selector: 'pc-site-church',
  imports: [SiteForm],
  templateUrl: './site-church.html',
})
export class SiteChurch extends SiteTemplateView {}
