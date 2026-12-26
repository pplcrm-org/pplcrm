import { Component, input, output } from '@angular/core';
import type { InteractionType } from '@common';
import { Icon } from '@icons/icon';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';

import { INTERACTION_OPTIONS } from './interaction-options';

/**
 * Shared "Log an interaction" button: its menu offers the four interaction types (call / door knock /
 * note / meeting) and `chosen` says which one was picked. The page then opens `pc-log-interaction-window`,
 * which takes the note and writes the activity row. Used on person, household and company views.
 */
@Component({
  selector: 'pc-log-interaction',
  imports: [Icon, Menu, MenuTrigger],
  templateUrl: './log-interaction.html',
  styles: `
    :host {
      display: inline-block;
    }
  `,
})
export class LogInteraction {
  public readonly label = input<string>('Log an interaction');

  public readonly chosen = output<InteractionType>();

  protected readonly options = INTERACTION_OPTIONS;
}
