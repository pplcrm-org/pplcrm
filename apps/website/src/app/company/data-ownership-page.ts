import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { SIGNUP_URL } from '../ui/site-nav';

interface DataPolicy {
  readonly body: string;
  readonly icon: string;
  readonly title: string;
}

@Component({
  selector: 'pc-data-ownership-page',
  imports: [RouterLink, SiteHeader, SiteFooter, SiteIcon],
  templateUrl: './data-ownership-page.html',
})
export class DataOwnershipPage {
  protected readonly signupUrl = SIGNUP_URL;
  protected readonly mailto = 'mailto:hello@pplcrm.com';

  protected readonly policies: readonly DataPolicy[] = [
    {
      icon: 'lock-closed',
      title: 'How we use your data',
      body: 'We process your records to run pplCRM for you. We do not sell or rent your list.',
    },
    {
      icon: 'globe-americas',
      title: 'Canadian hosting',
      body: 'Workspace databases and backups are in Canada. Service providers may process some information abroad, including card payments and newsletter drafts.',
    },
    {
      icon: 'user-group',
      title: 'Staff access',
      body: 'Assign staff roles in each workspace. Use separate workspaces for constituency casework and campaigning because owners and administrators can access every campaign within one workspace.',
    },
    {
      icon: 'phone',
      title: 'Volunteer devices',
      body: 'The companion app shows household details for field assignments and saves results locally until they sync. Revoke access promptly if a device goes missing.',
    },
    {
      icon: 'arrow-down-tray',
      title: 'CSV exports',
      body: 'All plans let authorized users export records such as people, households and tasks. Check that the available columns cover what you need before closing your workspace.',
    },
    {
      icon: 'trash-forever',
      title: 'Workspace deletion',
      body: 'You have 30 days to cancel scheduled deletion. After that, the deletion job removes workspace records from the live database. Database backups expire after seven days.',
    },
  ];
}
