import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AudienceBar } from '../story/audience-bar';
import { NetworkHero } from '../story/network-hero';

/** The top of every feature page: its name, one sentence about it and the plan that includes it. */
@Component({
  selector: 'pc-feature-hero',
  imports: [RouterLink, AudienceBar, NetworkHero],
  host: { class: 'block' },
  template: `
    <pc-audience-bar />
    <pc-network-hero [heading]="heading()" [summary]="summary()">
      <div heroNote class="mt-6 flex flex-wrap justify-center gap-x-6 gap-y-2 font-semibold text-mint">
        <a routerLink="/pricing" class="hover:underline">{{ plan() }} · View pricing →</a>
        <a routerLink="/features" class="hover:underline">All features →</a>
      </div>
    </pc-network-hero>
  `,
})
export class FeatureHero {
  public readonly heading = input.required<string>();
  public readonly summary = input.required<string>();
  public readonly plan = input.required<string>();
}
