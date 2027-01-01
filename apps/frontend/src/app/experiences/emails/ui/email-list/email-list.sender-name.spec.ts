import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../../auth/auth-service';
import { UserService } from '../../../../services/user.service';
import { EmailPrinter } from '../../services/email-printer';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailList } from './email-list';
import { noEmailSelection } from '../../../../testing/no-email-selection';

/** The sender's name in the inbox list. A person can be stored with a last name only (G4-9). */
describe('EmailList: sender name', () => {
  async function sender(first: string | null, last: string | null): Promise<string> {
    const row = {
      id: 'a',
      subject: 'Hello',
      from_email: 'smith@example.org',
      updated_at: new Date('2026-01-01T00:00:00Z'),
      is_read: true,
      sender_first_name: first,
      sender_last_name: last,
    };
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
            emailsInSelectedFolder: signal([row]),
            currentSelectedFolderId: signal('11'),
            allFolders: signal([]),
            currentSelectedEmailId: signal(null),
            sortOrder: signal('newest'),
            searchText: signal(''),
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            selectEmail: vi.fn(),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const name = (fixture.nativeElement as HTMLElement).querySelector('li button > span > span');
    return name?.textContent?.trim() ?? '';
  }

  it('control: first and last name', async () => {
    expect(await sender('Mia', 'Smith')).toBe('Mia Smith');
  });

  it('control: first name only', async () => {
    expect(await sender('Mia', null)).toBe('Mia');
  });

  it('last name only', async () => {
    expect(await sender(null, 'Smith')).toBe('Smith');
  });
});
