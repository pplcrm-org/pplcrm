import { Component, input } from '@angular/core';

import { SiteIcon } from '../ui/site-icon';
import { chipClass } from './chip-class';
import type { FeatureArt } from './feature-types';
import { PageArtView } from './page-art';

/** A drawing of one screen of the CRM, to go inside a browser frame. */
@Component({
  selector: 'pc-feature-art',
  imports: [SiteIcon, PageArtView],
  host: { class: 'block' },
  templateUrl: './feature-art.html',
})
export class FeatureArtView {
  public readonly art = input.required<FeatureArt>();

  protected readonly chip = chipClass;
}
