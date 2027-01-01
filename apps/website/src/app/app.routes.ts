import type { Route } from '@angular/router';

import { COMPARE_TOOLS } from './compare/compare-tools';
import { docsPageResolver } from './docs/docs-page.resolver';
import { GUIDES } from './features/feature-list';
import { SHARED_PAGE } from './ui/page-reuse';
import { SITE_DESCRIPTION } from './ui/seo';

/** The homepage and the four audience pages are one page with different content. */
const HOME_PAGE = { [SHARED_PAGE]: 'home' } as const;

export const appRoutes: Route[] = [
  {
    path: 'features',
    title: 'CRM features | pplCRM',
    data: {
      description:
        'See everything pplCRM does, from contacts, newsletters and donations to events, volunteer shifts and canvassing, with the plan each one needs.',
    },
    loadComponent: () => import('./features/features-page').then((m) => m.FeaturesPage),
  },
  ...GUIDES.map((guide): Route => ({
    path: guide.href.slice(1),
    title: guide.title + ' | pplCRM',
    data: { description: guide.body },
    loadComponent: () => import('./features/feature-page').then((m) => m.FeaturePage),
  })),
  {
    path: '',
    pathMatch: 'full',
    title: 'pplCRM | CRM for offices, campaigns, non-profits and churches',
    data: {
      ...HOME_PAGE,
      description: SITE_DESCRIPTION,
    },
    loadComponent: () => import('./home/home-page').then((m) => m.HomePage),
  },
  {
    path: 'faq',
    title: 'FAQ — pplCRM',
    data: {
      description:
        'Answers on the free plan, the demo workspace, importing your list, data ownership, ' +
        'where your data lives, newsletters and how pplCRM pricing works.',
    },
    loadComponent: () => import('./faq/faq-page').then((m) => m.FaqPage),
  },
  {
    path: 'for/offices',
    title: 'Constituency case management software | pplCRM',
    data: {
      ...HOME_PAGE,
      audience: 'office',
      description:
        'Manage constituent requests in a shared inbox. Assign casework, review correspondence and track follow-up deadlines across your office.',
    },
    loadComponent: () => import('./home/home-page').then((m) => m.HomePage),
  },
  {
    path: 'for/campaigns',
    title: 'Campaign management and canvassing software | pplCRM',
    data: {
      ...HOME_PAGE,
      audience: 'campaign',
      description:
        'Use your voter file to plan turfs, print walk sheets, track sign requests and review field reports. Record visits offline and sync when connected.',
    },
    loadComponent: () => import('./home/home-page').then((m) => m.HomePage),
  },
  {
    path: 'for/nonprofits',
    title: 'Donor management software for non-profits | pplCRM',
    data: {
      ...HOME_PAGE,
      audience: 'nonprofit',
      description:
        'Manage donor records, recurring donations and volunteer shifts. Register guests for events and prepare receipts for eligible gifts.',
    },
    loadComponent: () => import('./home/home-page').then((m) => m.HomePage),
  },
  {
    path: 'for/churches',
    title: 'Church management software | pplCRM',
    data: {
      ...HOME_PAGE,
      audience: 'church',
      description:
        'Keep a member and family directory, coordinate ministry teams, follow up with visitors and track giving.',
    },
    loadComponent: () => import('./home/home-page').then((m) => m.HomePage),
  },
  {
    path: 'compare',
    title: 'Compare pplCRM with other tools',
    data: {
      description:
        'Compare pplCRM with NationBuilder, Mailchimp, HubSpot, Planning Center, Tithely, Ecanvasser and Help Scout. Choose your organization to see the prices and features that matter to it.',
    },
    loadComponent: () => import('./compare/compare-page').then((m) => m.ComparePage),
  },
  ...COMPARE_TOOLS.map((tool): Route => ({
    path: tool.href.slice(1),
    title: `pplCRM and ${tool.name} compared | pplCRM`,
    data: { tool: tool.slug, description: tool.description },
    loadComponent: () => import('./compare/compare-tool-page').then((m) => m.CompareToolPage),
  })),
  {
    path: 'canvassing',
    title: 'Canvassing software and walk sheets | pplCRM',
    data: {
      description:
        'Group mapped households into turfs using available electoral boundaries. Print walk sheets or record visits offline on a phone and sync later.',
    },
    loadComponent: () => import('./canvassing/canvassing-page').then((m) => m.CanvassingPage),
  },
  {
    path: 'deliveries',
    title: 'Yard sign and flyer deliveries | pplCRM',
    data: {
      description:
        'Group household requests into delivery outings. Assign volunteers, record delivery attempts from a phone and review outstanding stops.',
    },
    loadComponent: () => import('./deliveries/deliveries-page').then((m) => m.DeliveriesPage),
  },
  {
    path: 'districts',
    title: 'Ridings, wards and districts | pplCRM',
    data: {
      description:
        'Check available electoral maps in Canada and the US. Learn how to import district information or draw boundaries for local races.',
    },
    loadComponent: () => import('./districts/districts-page').then((m) => m.DistrictsPage),
  },
  {
    path: 'switch',
    title: 'Migrate to pplCRM',
    data: {
      description:
        'Prepare contact data from Breeze, Planning Center, NationBuilder or Mailchimp for a CSV import. Review field mappings and migration limits.',
    },
    loadComponent: () => import('./switch/switch-page').then((m) => m.SwitchPage),
  },
  {
    path: 'switch/breeze',
    title: 'Moving from Breeze to pplCRM',
    data: {
      guide: 'breeze',
      description:
        'Prepare your Breeze contact file, review which fields to include and check the results of a test import in pplCRM.',
    },
    loadComponent: () => import('./switch/switch-guide-page').then((m) => m.SwitchGuidePage),
  },
  {
    path: 'switch/planning-center',
    title: 'Moving from Planning Center to pplCRM',
    data: {
      guide: 'planning-center',
      description:
        'Prepare your Planning Center contact file, review which fields to include and check the results of a test import in pplCRM.',
    },
    loadComponent: () => import('./switch/switch-guide-page').then((m) => m.SwitchGuidePage),
  },
  {
    path: 'switch/nationbuilder',
    title: 'Moving from NationBuilder to pplCRM',
    data: {
      guide: 'nationbuilder',
      description:
        'Prepare your NationBuilder contact file, review which fields to include and check the results of a test import in pplCRM.',
    },
    loadComponent: () => import('./switch/switch-guide-page').then((m) => m.SwitchGuidePage),
  },
  {
    path: 'switch/mailchimp',
    title: 'Moving from Mailchimp to pplCRM',
    data: {
      guide: 'mailchimp',
      description:
        'Prepare your Mailchimp contact file, review which fields to include and check the results of a test import in pplCRM.',
    },
    loadComponent: () => import('./switch/switch-guide-page').then((m) => m.SwitchGuidePage),
  },
  {
    path: 'use-cases',
    title: 'How organizations use pplCRM',
    data: {
      description:
        'Explore practical examples of constituency casework, election canvassing, advocacy and non-profit fundraising.',
    },
    loadComponent: () => import('./use-cases/use-cases-page').then((m) => m.UseCasesPage),
  },
  {
    path: 'use-cases/federal-campaign',
    title: 'Federal riding campaigns | pplCRM',
    data: {
      useCase: 'federal-campaign',
      description:
        'Check riding coverage, import your voter file, assign canvassers and manage sign requests. Review the limits on financial reporting.',
    },
    loadComponent: () => import('./use-cases/use-case-page').then((m) => m.UseCasePage),
  },
  {
    path: 'use-cases/provincial-campaign',
    title: 'Provincial election campaigns | pplCRM',
    data: {
      useCase: 'provincial-campaign',
      description:
        'Check provincial map coverage and contribution receipting options. Import district data and compare canvassing progress by area.',
    },
    loadComponent: () => import('./use-cases/use-case-page').then((m) => m.UseCasePage),
  },
  {
    path: 'use-cases/municipal-campaign',
    title: 'Municipal election campaigns | pplCRM',
    data: {
      useCase: 'municipal-campaign',
      description: 'Import or draw ward boundaries, plan a neighbourhood canvass and track yard sign requests.',
    },
    loadComponent: () => import('./use-cases/use-case-page').then((m) => m.UseCasePage),
  },
  {
    path: 'use-cases/constituency-office',
    title: 'Constituency office casework | pplCRM',
    data: {
      useCase: 'constituency-office',
      description:
        'Follow a request from a resident through assignment, correspondence and follow-up. Keep office records separate from election work.',
    },
    loadComponent: () => import('./use-cases/use-case-page').then((m) => m.UseCasePage),
  },
  {
    path: 'use-cases/advocacy',
    title: 'Advocacy campaigns | pplCRM',
    data: {
      useCase: 'advocacy',
      description: 'Organize volunteers, collect newsletter consent and plan local outreach with forms and lists.',
    },
    loadComponent: () => import('./use-cases/use-case-page').then((m) => m.UseCasePage),
  },
  {
    path: 'use-cases/nonprofit',
    title: 'Non-profit fundraising and volunteers | pplCRM',
    data: {
      useCase: 'nonprofit',
      description:
        'Coordinate volunteer shifts, collect donations through Stripe and review receipt options for eligible charitable gifts.',
    },
    loadComponent: () => import('./use-cases/use-case-page').then((m) => m.UseCasePage),
  },
  {
    path: 'pricing',
    title: 'Plans and pricing | pplCRM',
    data: {
      description:
        'Keep everyone in your database and pay for newsletter subscribers only. 25,000 contacts with 2,500 subscribers cost $49 a month. See your price and what you could save.',
    },
    loadComponent: () => import('./pricing/pricing-page').then((m) => m.PricingPage),
  },
  {
    path: 'docs',
    pathMatch: 'full',
    title: 'Docs — pplCRM',
    data: {
      description:
        'Guides for pplCRM: getting started, importing your list, the shared inbox, canvassing, ' +
        'donations, newsletters, forms and the field companions.',
    },
    loadComponent: () => import('./docs/docs-home').then((m) => m.DocsHome),
  },
  {
    // Per-article title/meta/canonical are set inside the component from the
    // resolved article (see DocsArticle).
    path: 'docs/:id',
    title: 'Docs — pplCRM',
    resolve: { page: docsPageResolver },
    loadComponent: () => import('./docs/docs-article').then((m) => m.DocsArticle),
  },
  {
    path: 'about',
    title: 'About pplCRM',
    data: {
      description:
        'Learn why we built pplCRM for constituency offices, campaigns, non-profits and churches, and how to reach our Canadian team.',
    },
    loadComponent: () => import('./company/about-page').then((m) => m.AboutPage),
  },
  {
    path: 'careers',
    title: 'Careers — pplCRM',
    data: {
      description: 'Interested in helping build pplCRM? Learn how we work and how to get in touch.',
    },
    loadComponent: () => import('./company/careers-page').then((m) => m.CareersPage),
  },
  {
    path: 'data-ownership',
    title: 'Data ownership and exports | pplCRM',
    data: {
      description:
        'Learn which records you can export to CSV and what happens to your workspace data after a downgrade or deletion request.',
    },
    loadComponent: () => import('./company/data-ownership-page').then((m) => m.DataOwnershipPage),
  },
  {
    path: 'privacy',
    title: 'Privacy policy | pplCRM',
    data: {
      description:
        'Read how pplCRM collects, processes and retains data, which providers help operate the service and how to contact us about privacy.',
    },
    loadComponent: () => import('./legal/privacy-page').then((m) => m.PrivacyPage),
  },
  {
    path: 'eula',
    title: 'End user license agreement — pplCRM',
    data: { description: 'The end user license agreement for pplCRM.' },
    loadComponent: () => import('./legal/eula-page').then((m) => m.EulaPage),
  },
  {
    path: 'security',
    title: 'Security and infrastructure | pplCRM',
    data: {
      description:
        'Review workspace access controls, account security, encryption, Canadian hosting, backups and how external services process data.',
    },
    loadComponent: () => import('./legal/security-page').then((m) => m.SecurityPage),
  },
  {
    // Generic stub for footer links whose real page doesn't exist yet; the
    // heading comes from a ?pageTitle= query param (bound via component input).
    path: 'soon',
    title: 'Coming soon — pplCRM',
    loadComponent: () => import('./coming-soon/coming-soon-page').then((m) => m.ComingSoonPage),
  },
  {
    path: '**',
    redirectTo: '',
  },
];
