import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../auth/auth-service';
import { CommandPaletteService } from './command-palette.service';
import { KeyboardShortcutsService } from './keyboard-shortcuts.service';
import { PersonalSettingsDialogService } from './personal-settings-dialog.service';

/** UX-33: the search window and the keys offered pages and actions that the user's role does not have. */
describe('shortcuts by role', () => {
  const user = signal({ role: 'viewer', tenant_plan: 'movement' });
  const navigateByUrl = vi.fn();

  beforeEach(() => {
    navigateByUrl.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigateByUrl } },
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: CAN_WRITE, useFactory: () => computed(() => user().role !== 'viewer') },
      ],
    });
  });

  const as = (role: string): void => user.set({ role, tenant_plan: 'movement' });
  const press = (key: string): void =>
    TestBed.inject(KeyboardShortcutsService).handleKeydown(new KeyboardEvent('keydown', { key }));
  const labels = (): string[] =>
    TestBed.inject(CommandPaletteService)
      .actions()
      .map((action) => action.label);
  const listed = (title: string): string[] =>
    TestBed.inject(KeyboardShortcutsService)
      .sections()
      .filter((section) => section.title === title)
      .flatMap((section) => section.rows.map((row) => row.label));

  // `g` `m` is Users and `g` `y` is Activity, both under the ADMIN heading. `g` `r` is Approvals.
  it.each(['viewer', 'user'])('opens no admin page for the role "%s", and does not list its keys', (role) => {
    as(role);
    for (const key of ['m', 'y', 'r']) {
      press('g');
      press(key);
    }
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(listed('Go to')).toContain('People');
    expect(listed('Go to')).not.toContain('Users');
    expect(listed('Go to')).not.toContain('Activity');
    expect(labels()).not.toContain('Go to Users');
  });

  it('opens them for an admin', () => {
    as('admin');
    press('g');
    press('m');
    expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/users');
    expect(listed('Go to')).toContain('Users');
    expect(labels()).toContain('Go to Users');
  });

  it('offers a Viewer nothing that creates or changes something', () => {
    as('viewer');
    expect(labels().filter((label) => /^(New|Record) /.test(label))).toEqual([]);
    expect(listed('Inbox')).not.toContain('Compose');
    expect(listed('Inbox')).toContain('Next email');
    as('user');
    expect(labels()).toEqual(expect.arrayContaining(['New person', 'New task', 'New newsletter']));
    expect(listed('Inbox')).toContain('Compose');
  });

  it('offers no "New" command for a part the plan does not include', () => {
    user.set({ role: 'admin', tenant_plan: 'free' });
    expect(labels()).toContain('New person');
    expect(labels()).not.toEqual(expect.arrayContaining(['New list']));
    expect(labels()).not.toEqual(expect.arrayContaining(['Record donation']));
  });

  it('opens the personal settings over the current page', () => {
    const settings = TestBed.inject(PersonalSettingsDialogService);
    TestBed.inject(CommandPaletteService)
      .actions()
      .find((action) => action.id === 'open-settings')
      ?.run();
    expect(settings.isOpen()).toBe(true);
    expect(navigateByUrl).not.toHaveBeenCalled();
  });
});
