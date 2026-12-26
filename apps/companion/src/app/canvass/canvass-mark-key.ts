import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { CompanionHousehold } from '@common/companion';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';

import { hasVoted, householdStance, livingResidents, type DoorStance } from './canvass-derive';
import { stanceStyle } from './canvass-ui';

interface MarkKeyItem {
  icon: PcIconNameType;
  tone: string;
  label: string;
}

const STANCES: DoorStance[] = ['supporter', 'undecided', 'mixed', 'non_supporter'];

/**
 * Says in words what the marks on the door rows mean, because a phone has no hover to show an
 * icon's title. Lists only the marks on screen, so a list without marks has no key.
 */
@Component({
  selector: 'pc-canvass-mark-key',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    @if (items().length > 0) {
      <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-base-content/70" aria-label="What the marks mean">
        @for (item of items(); track item.label) {
          <li class="flex items-center gap-1">
            <pc-icon [name]="item.icon" [size]="4" [class]="item.tone" />{{ item.label }}
          </li>
        }
      </ul>
    }
  `,
})
export class CanvassMarkKey {
  public readonly households = input.required<CompanionHousehold[]>();

  protected readonly items = computed<MarkKeyItem[]>(() => {
    const doors = this.households();
    const items: MarkKeyItem[] = [];
    if (doors.some((h) => livingResidents(h).length > 0)) {
      items.push({ icon: 'user-group', tone: 'text-base-content/60', label: 'Number of people on file' });
    }
    if (doors.some((h) => h.yard_sign?.status === 'requested')) {
      items.push({ icon: 'yard-sign', tone: 'text-info', label: 'Owed a yard sign' });
    }
    if (doors.some(hasVoted)) {
      items.push({ icon: 'check-circle', tone: 'text-success', label: 'Already voted' });
    }
    const present = new Set(doors.map(householdStance));
    for (const stance of STANCES) {
      const style = present.has(stance) ? stanceStyle(stance) : null;
      if (style) items.push({ icon: style.icon, tone: style.tone, label: style.label });
    }
    return items;
  });
}
