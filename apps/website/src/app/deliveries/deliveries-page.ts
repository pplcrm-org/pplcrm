import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import {
  DRIVER_MOCK,
  LIMITS,
  PANEL_ROUTES,
  PLANNING_CARDS,
  REQUEST_STAGES,
  ROUTE_STOPS,
  STANDING_CARDS,
  VOLUNTEER_POINTS,
} from './deliveries-content';
import { FeatureHero } from '../features/feature-hero';
import { ClosingBand } from '../story/closing-band';
import { BrowserFrame } from '../ui/browser-frame';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';

/**
 * "Yard signs & deliveries" — the page that explains the request pipeline, preview-then-commit
 * route planning, and the one-stop-at-a-time volunteer page. Structure mirrors /districts:
 * problem → proof with inline mocks → honest limits → CTA. All copy lives in
 * deliveries-content.ts.
 */
@Component({
  selector: 'pc-deliveries-page',
  imports: [SiteHeader, SiteFooter, SiteIcon, BrowserFrame, RouterLink, FeatureHero, ClosingBand],
  templateUrl: './deliveries-page.html',
})
export class DeliveriesPage {
  protected readonly closing = {
    heading: 'Try planning an outing',
    body: 'Use the sample households to practise grouping stops.',
  };

  protected readonly stages = REQUEST_STAGES;
  protected readonly routeStops = ROUTE_STOPS;
  protected readonly panelRoutes = PANEL_ROUTES;
  protected readonly planningCards = PLANNING_CARDS;
  protected readonly volunteerPoints = VOLUNTEER_POINTS;
  protected readonly standingCards = STANDING_CARDS;
  protected readonly limits = LIMITS;
  protected readonly driver = DRIVER_MOCK;
}
