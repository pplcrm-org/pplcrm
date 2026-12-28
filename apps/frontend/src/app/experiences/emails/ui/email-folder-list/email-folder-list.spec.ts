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
  const WIDTH_KEY = 'pc-email-folders-width';

  function create(): EmailFolderList {
    const fixture = TestBed.createComponent(EmailFolderList);
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(WIDTH_KEY);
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

  /** Drags the right edge of a list that is `from` pixels wide until it is `to` pixels wide. */
  function drag(component: EmailFolderList, from: number, to: number): void {
    const list = document.createElement('aside');
    list.getBoundingClientRect = () => new DOMRect(0, 0, from, 500);
    const handle = document.createElement('div');
    handle.setPointerCapture = vi.fn();
    list.appendChild(handle);
    const c = component as any;
    c.startResize({ button: 0, pointerId: 1, clientX: from, currentTarget: handle });
    c.resize({ clientX: to });
    c.endResize();
  }

  it('keeps the dragged width on the next visit', () => {
    drag(create(), 192, 260);

    expect(create().foldersWidth()).toBe(260);
  });

  it('opens a collapsed list when its edge is dragged out', () => {
    localStorage.setItem(STORAGE_KEY, 'true');
    const component = create();

    drag(component, 48, 200);

    expect(component.foldersCollapsed()).toBe(false);
    expect(component.foldersWidth()).toBe(200);
  });

  it('collapses when dragged very narrow and keeps the last open width', () => {
    const component = create();

    drag(component, 192, 60);

    expect(component.foldersCollapsed()).toBe(true);
    expect(component.foldersWidth()).toBe(192);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true');
  });

  it('does not open a collapsed list on a press without a drag', () => {
    localStorage.setItem(STORAGE_KEY, 'true');
    const component = create();

    drag(component, 192, 192);

    expect(component.foldersCollapsed()).toBe(true);
  });

  it('keeps the width within its limits', () => {
    const component = create();

    drag(component, 192, 900);
    expect(component.foldersWidth()).toBe(320);

    drag(component, 320, 110);
    expect(component.foldersWidth()).toBe(144);
  });

  it('resizes with the arrow keys', () => {
    const component = create();

    (component as any).resizeWithKey(new KeyboardEvent('keydown', { key: 'ArrowRight' }));

    expect(component.foldersWidth()).toBe(208);
  });
});
