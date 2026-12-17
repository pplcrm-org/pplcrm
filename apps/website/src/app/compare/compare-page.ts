import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { COMPARISONS, VERIFIED_ON } from './compare-content';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL } from '../ui/site-nav';

@Component({
  selector: 'pc-compare-page',
  imports: [SiteHeader, SiteFooter, RouterLink],
  templateUrl: './compare-page.html',
})
export class ComparePage {
  protected readonly signupUrl = SIGNUP_URL;
  protected readonly rows = COMPARISONS;
  protected readonly verifiedOn = VERIFIED_ON;
  protected readonly mailto = 'mailto:hello@pplcrm.com';
}
