import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { AuthService } from '../../../../auth/auth-service';
import { UserService } from '../../../../services/user.service';
import { noEmailSelection } from '../../../../testing/no-email-selection';
import { EmailPrinter } from '../../services/email-printer';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailList } from './email-list';

describe('EmailList search', () => {
  const folderId = signal<string>(ALL_FOLDERS.INBOX);
  const searchText = signal('');
  const setSearch = vi.fn();

  const render = (): HTMLElement => {
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  beforeEach(() => {
    folderId.set(ALL_FOLDERS.INBOX);
    searchText.set('');
    setSearch.mockReset();
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        { provide: AuthService, useValue: { getUser: () => ({ id: 'me' }) } },
        { provide: UserService, useValue: { getUsers: () => Promise.resolve([]) } },
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([]),
            currentSelectedFolderId: folderId,
            allFolders: signal([{ id: ALL_FOLDERS.INBOX, name: 'Inbox', icon: 'inbox' }]),
            currentSelectedEmailId: signal(null),
            sortOrder: signal('newest'),
            searchText,
            setSearch,
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            selectEmail: vi.fn(),
          },
        },
      ],
    });
  });

  it('says that nothing matches, and offers to clear the search', () => {
    searchText.set('budget');
    const page = render();
    expect(page.textContent).toContain('No emails in Inbox match “budget”');
    expect(page.textContent).not.toContain('Sync now');
    Array.from(page.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Clear search')
      ?.click();
    expect(setSearch).toHaveBeenCalledWith('');
  });

  it('control: an empty folder that is not searched keeps its own message', () => {
    expect(render().textContent).toContain('No emails in the Inbox');
  });

  it('names what is searched: the sender, or the recipient in a folder of mail the workspace wrote', () => {
    expect(render().querySelector('input[type=search]')?.getAttribute('aria-label')).toBe('Search sender or subject');
    folderId.set(ALL_FOLDERS.SENT);
    expect(render().querySelector('input[type=search]')?.getAttribute('aria-label')).toBe(
      'Search recipient or subject',
    );
  });
});
