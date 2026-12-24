import { computed, inject, type Signal, signal } from '@angular/core';
import { instantFromZonedInput, zonedInputText } from '@common';

import { DateFormatService } from '../../../shared/services/date-format.service';
import { SettingsService } from '../../settings/services/settings-service';

/** The texts of the start and end inputs of the event and shift forms. */
interface TimeTexts {
  start_time: string;
  end_time: string;
}

/** A stored moment and the text it was shown as. */
interface ShownTime {
  text: string;
  instant: Date;
}

/** The parts of a stored event the form shows as times. */
interface StoredTimes {
  start_time?: string | Date | null;
  end_time?: string | Date | null;
}

/**
 * The start and end of an event or shift form: typed on the workspace's clock, kept as instants.
 *
 * Call `waitForZone()` before the inputs are shown, and `show()` with a stored event. The zone is
 * read once: a text that was made in one zone must not be read back in another.
 */
export function injectTypedTimes(typed: Signal<TimeTexts>) {
  const settings = inject(SettingsService);
  const dates = inject(DateFormatService);
  const settingsAreKnown = Object.keys(settings.snapshotSignal()).length > 0;
  const zone = signal<string | null>(settingsAreKnown ? dates.timeZone() : null);
  const shown = signal<{ start: ShownTime | null; end: ShownTime | null }>({ start: null, end: null });

  /** The stored instant while its text is unchanged: the text has no seconds, and an hour can occur twice. */
  const read = (text: string, stored: ShownTime | null): Date | null => {
    if (stored?.text === text) return stored.instant;
    const timeZone = zone();
    return timeZone === null ? null : instantFromZonedInput(text, timeZone);
  };
  const start = computed(() => read(typed().start_time, shown().start));
  const end = computed(() => read(typed().end_time, shown().end));

  const showOne = (value: string | Date | null | undefined, timeZone: string): ShownTime | null => {
    const text = zonedInputText(value, timeZone);
    return value == null || text === '' ? null : { text, instant: new Date(value) };
  };

  return {
    start,
    end,
    /** The workspace's zone, or null until it is known. */
    zone: zone.asReadonly(),
    /** The moment whose zone name is shown: "EST" or "EDT" depends on the day. */
    zoneNameAt: computed(() => start() ?? new Date()),
    endsBeforeItStarts: computed(() => {
      const [from, to] = [start(), end()];
      return from !== null && to !== null && to <= from;
    }),
    /** Rejects when the settings cannot be read, with a message to show: the default zone could be hours away from the real one. */
    async waitForZone(): Promise<string> {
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
    /** The texts for a stored event. `timeZone` is the answer of `waitForZone()`. */
    show(event: StoredTimes, timeZone: string): TimeTexts {
      const next = { start: showOne(event.start_time, timeZone), end: showOne(event.end_time, timeZone) };
      shown.set(next);
      return { start_time: next.start?.text ?? '', end_time: next.end?.text ?? '' };
    },
  };
}
