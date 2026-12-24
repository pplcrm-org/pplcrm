import { inject, signal, type Signal } from '@angular/core';

import { SettingsService } from '../experiences/settings/services/settings-service';
import { DateFormatService } from './services/date-format.service';

export interface WorkspaceZone {
  /** The workspace's zone, or null until it is known. */
  zone: Signal<string | null>;
  /** Rejects when the settings cannot be read, with a message to show: the default zone could be hours away from the real one. */
  wait(): Promise<string>;
}

/**
 * The zone of the workspace for a form in which a time is typed. It is read once: a text that was made
 * in one zone must not be read back in another.
 */
export function injectWorkspaceZone(): WorkspaceZone {
  const settings = inject(SettingsService);
  const dates = inject(DateFormatService);
  const settingsAreKnown = Object.keys(settings.snapshotSignal()).length > 0;
  const zone = signal<string | null>(settingsAreKnown ? dates.timeZone() : null);

  return {
    zone: zone.asReadonly(),
    async wait(): Promise<string> {
      const known = zone();
      if (known !== null) return known;
      try {
        await settings.load(false, { skipErrorHandler: true });
      } catch {
        throw new Error('We couldn’t load your workspace’s time zone. Refresh the page to try again.');
      }
      const timeZone = dates.timeZone();
      zone.set(timeZone);
      return timeZone;
    },
  };
}
