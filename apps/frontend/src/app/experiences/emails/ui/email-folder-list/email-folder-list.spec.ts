import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { vi, describe, it, expect, beforeEach } from 'vitest';

import { EmailsStore } from '../../services/store/emailstore';
import { EmailFolderList } from './email-folder-list';

/**
 * The triage rail is open on first use and remembers the user's toggle after that,
 * so a collapsed rail survives a reload. The template mounts icons and the folder list,
 * neither of which the preference logic touches, so it is stubbed out.
 */
describe('EmailFolderList triage collapse preference', () => {
  const STORAGE_KEY = 'pc-email-triage-collapsed';

  function create(): EmailFolderList {
    const fixture = TestBed.createComponent(EmailFolderList);
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: EmailsStore,
          useValue: {
            allFolders: signal([]),
            currentSelectedFolderId: signal(null),
            isSyncing: signal(false),
            lastSyncedAt: signal(null),
            enterInbox: vi.fn().mockResolvedValue(undefined),
            stopAutoRefresh: vi.fn(),
          },
        },
      ],
    });
    TestBed.overrideComponent(EmailFolderList, { set: { template: '', imports: [] } });
  });

  it('starts open when the user has no stored preference', () => {
    expect(create().foldersCollapsed()).toBe(false);
  });

  it('persists the collapsed choice', () => {
    const component = create();

    component.toggleFolders();

    expect(component.foldersCollapsed()).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true');
  });

  it('restores an expanded rail on the next visit', () => {
    localStorage.setItem(STORAGE_KEY, 'false');

    expect(create().foldersCollapsed()).toBe(false);
  });

  it('restores a re-collapsed rail on the next visit', () => {
    localStorage.setItem(STORAGE_KEY, 'true');

    expect(create().foldersCollapsed()).toBe(true);
  });

  // The widened rail lies over the list, so it must not stay wide after a folder is chosen.
  it('shrinks once a folder is chosen', () => {
    const component = create();

    component.selectFolder({ id: '1', name: 'Inbox' } as any);

    expect((component as any).shrunk()).toBe(true);
  });
});
