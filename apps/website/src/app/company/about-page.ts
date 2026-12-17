import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL } from '../ui/site-nav';

@Component({
  selector: 'pc-about-page',
  imports: [RouterLink, SiteHeader, SiteFooter],
  templateUrl: './about-page.html',
})
export class AboutPage {
  protected readonly signupUrl = SIGNUP_URL;
  protected readonly mailto = 'mailto:hello@pplcrm.com';
}
