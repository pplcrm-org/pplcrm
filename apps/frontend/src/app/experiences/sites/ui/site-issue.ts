import { Component } from '@angular/core';

import { SiteForm } from './site-form';
import { SiteTemplateView } from './site-template';

/** The Single-issue campaign template: the demand with its petition form, the reasons, a voice, key dates, shifts and donations. */
@Component({
  selector: 'pc-site-issue',
  imports: [SiteForm],
  templateUrl: './site-issue.html',
})
export class SiteIssue extends SiteTemplateView {}
