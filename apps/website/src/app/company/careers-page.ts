import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';

@Component({
  selector: 'pc-careers-page',
  imports: [RouterLink, SiteHeader, SiteFooter],
  templateUrl: './careers-page.html',
})
export class CareersPage {
  protected readonly mailto = 'mailto:hello@pplcrm.com?subject=Working%20at%20pplCRM';
}
