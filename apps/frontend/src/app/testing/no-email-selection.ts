import { type Provider, signal } from '@angular/core';

import { EmailSelectionStore } from '../experiences/emails/services/store/email-selection.store';

/** For tests of the inbox that tick no emails: a list without checkboxes. */
export function noEmailSelection(): Provider {
  return {
    provide: EmailSelectionStore,
    useValue: { available: signal(false), count: signal(0), clear: () => undefined },
  };
}
