import { Injectable, signal } from '@angular/core';

/**
 * Open-state of the personal settings dialog, which the navbar hosts. The avatar menu and the command
 * palette open it over the current page.
 */
@Injectable({ providedIn: 'root' })
export class PersonalSettingsDialogService {
  public readonly isOpen = signal(false);

  public open(): void {
    this.isOpen.set(true);
  }
}
