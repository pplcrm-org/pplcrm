import { computed, inject, signal, type Signal } from '@angular/core';

import { SettingsService } from '../../settings/services/settings-service';

/**
 * What is known about the organization’s mailing address, which every newsletter must show. `unknown` is
 * not `missing`: the settings could not be read, so nothing may be said about what is in them.
 */
export type MailingAddressState = 'loading' | 'unknown' | 'missing' | 'set';

/** Whether the settings have been read by this page. */
export type SettingsReadState = 'loading' | 'failed' | 'done';

export interface SendingSettings {
  state: Signal<SettingsReadState>;
  mailingAddress: Signal<MailingAddressState>;
  /**
   * Why no newsletter can be sent as far as the settings tell, or null. Null also when the settings could
   * not be read: the server checks the address again and says what is wrong.
   */
  blocker: Signal<string | null>;
  /** Reads the settings. Resolves to false when they could not be read. */
  load: () => Promise<boolean>;
}

const BLOCKERS: Record<MailingAddressState, string | null> = {
  loading: 'Checking your workspace settings…',
  unknown: null,
  missing:
    'Set your organization’s mailing address under Workspace → Organization. It appears in the footer of every newsletter.',
  set: null,
};

/** The workspace settings that decide whether a newsletter can be sent. Call it in an injection context. */
export function injectSendingSettings(): SendingSettings {
  const settings = inject(SettingsService);
  const read = signal<SettingsReadState>('loading');

  const mailingAddress = computed<MailingAddressState>(() => {
    const snapshot = settings.snapshotSignal();
    const address = snapshot['organization.address'];
    if (typeof address === 'string' && address.trim().length > 0) return 'set';
    // Another page may have read the settings already.
    if (read() === 'done' || Object.keys(snapshot).length > 0) return 'missing';
    return read() === 'failed' ? 'unknown' : 'loading';
  });

  return {
    state: read.asReadonly(),
    mailingAddress,
    blocker: computed(() => BLOCKERS[mailingAddress()]),
    load: async () => {
      if (read() === 'failed') read.set('loading');
      try {
        await settings.load(false, { skipErrorHandler: true });
        read.set('done');
        return true;
      } catch {
        read.set('failed');
        return false;
      }
    },
  };
}
