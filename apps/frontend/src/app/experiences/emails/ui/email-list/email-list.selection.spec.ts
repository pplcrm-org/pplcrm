import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS, EMAIL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { AuthService } from '../../../../auth/auth-service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { UserService } from '../../../../services/user.service';
import { EmailPrinter } from '../../services/email-printer';
import { EmailActionsStore } from '../../services/store/email-actions.store';
import { EmailCacheStore } from '../../services/store/email-cache.store';
import { EmailStateStore } from '../../services/store/email-state.store';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailsService } from '../../services/emails-service';
import { EmailList } from './email-list';

const person = (id: string, first_name: string, role = 'user') => ({ id, first_name, email: `${id}@x.org`, role });

describe('EmailList: ticking emails, and empty folders', () => {
  const canWrite = signal(true);
  const emails = signal<{ id: string; subject: string }[]>([]);
  const folder = signal<string>(ALL_FOLDERS.INBOX);
  const assignMany = vi.fn();
  const syncEmails = vi.fn();
  let fixture: ComponentFixture<EmailList>;
  let opened: ReturnType<typeof vi.fn>;

  const root = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const boxes = () => Array.from(root().querySelectorAll<HTMLInputElement>('li input[type="checkbox"]'));
  const button = (name: string) =>
    Array.from(root().querySelectorAll('button')).find((b) => b.textContent?.trim() === name);

  beforeEach(async () => {
    vi.resetAllMocks();
    canWrite.set(true);
    folder.set(ALL_FOLDERS.INBOX);
    const rows = ['1', '2'].map((id) => ({ id, subject: `Subject ${id}`, updated_at: '2026-01-01T00:00:00Z' }));
    emails.set(rows);
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: EmailPrinter, useValue: {} },
        { provide: EmailsService, useValue: { assignMany } },
        { provide: EmailActionsStore, useValue: { refreshAfterChange: () => Promise.resolve(true) } },
        { provide: EmailCacheStore, useValue: { invalidateActivities: () => undefined } },
        { provide: AuthService, useValue: { getUser: () => ({ id: 'me' }) } },
        { provide: CampaignContextService, useValue: { activeCampaignId: signal(null), campaigns: signal([]) } },
        {
          provide: UserService,
          useValue: {
            getUsers: () => Promise.resolve([person('me', 'Sam'), person('u2', 'Devon'), person('u3', 'Vi', 'viewer')]),
          },
        },
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: emails,
            currentSelectedFolderId: folder,
            allFolders: signal(EMAIL_FOLDERS),
            currentSelectedEmailId: signal(null),
            sortOrder: signal('newest'),
            searchText: signal(''),
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            selectEmail: vi.fn(),
            syncEmails,
          },
        },
      ],
    });
    const state = TestBed.inject(EmailStateStore);
    state.activeFolderId.set(ALL_FOLDERS.INBOX);
    state.setEmailsForFolder(
      ALL_FOLDERS.INBOX,
      rows.map((r) => ({ ...r, folder_id: ALL_FOLDERS.INBOX, is_favourite: false })),
    );
    fixture = TestBed.createComponent(EmailList);
    opened = vi.fn();
    fixture.componentInstance.emailSelected.subscribe(opened);
    fixture.detectChanges();
    await settle();
  });

  it('ticks an email without opening it, and offers the actions for the group', async () => {
    boxes()[0]!.click();
    await settle();
    expect(opened).not.toHaveBeenCalled();
    expect(root().querySelector('pc-email-selection-bar')?.textContent).toContain('1 selected');
    expect(root().querySelector('h2')).toBeNull();
  });

  it('assigns the ticked emails to a person who can act on them; a Viewer is not offered', async () => {
    assignMany.mockResolvedValue(['1', '2']);
    root().querySelector<HTMLInputElement>('input[aria-label="Select all 2 loaded emails"]')!.click();
    await settle();
    const menu = root().querySelector<HTMLElement>('pc-email-selection-bar ul')!;
    menu.hidePopover = vi.fn();
    expect(Array.from(menu.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Me',
      'Devon',
      'Unassign',
    ]);
    button('Devon')!.click();
    await settle();
    expect(assignMany).toHaveBeenCalledWith(['1', '2'], 'u2');
    expect(boxes().some((box) => box.checked)).toBe(false);
  });

  it('gives a Viewer no checkboxes', async () => {
    canWrite.set(false);
    await settle();
    expect(root().querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it('an empty folder says which one it is and offers one next step', async () => {
    const wanted = vi.fn();
    fixture.componentInstance.folderWanted.subscribe(wanted);
    emails.set([]);
    await settle();
    expect(root().textContent).toContain('No emails in the Inbox');
    button('Sync now')!.click();
    expect(syncEmails).toHaveBeenCalledTimes(1);

    folder.set(ALL_FOLDERS.ASSIGNED_TO_ME);
    await settle();
    button('See unassigned emails')!.click();
    expect(wanted).toHaveBeenCalledWith(expect.objectContaining({ id: ALL_FOLDERS.UNASSIGNED }));
  });
});
