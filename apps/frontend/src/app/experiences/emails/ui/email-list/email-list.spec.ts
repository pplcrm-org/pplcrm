import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserService } from '../../../../services/user.service';
import { EmailPrinter } from '../../services/email-printer';
import { EmailsStore } from '../../services/store/emailstore';
import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { AuthService } from '../../../../auth/auth-service';
import { EmailList } from './email-list';
import { noEmailSelection } from '../../../../testing/no-email-selection';

const email = (id: string, subject: string, extra: Record<string, unknown> = {}) => ({
  id,
  subject,
  from_email: `${id}@example.org`,
  updated_at: new Date('2026-01-01T00:00:00Z'),
  is_read: true,
  ...extra,
});

/** A date in the current year, so the marker shows it as "Dec 21". */
const DEC_21 = new Date(new Date().getFullYear(), 11, 21, 15, 4);
/** The signed-in user the markers compare against. */
const auth = { provide: AuthService, useValue: { getUser: () => ({ id: '13' }) } };
/** Workspace users the assignee chip names; two share the first name Alex. */
const users = {
  provide: UserService,
  useValue: {
    getUsers: () =>
      Promise.resolve([
        { id: 'me', first_name: 'Sam', last_name: 'Lee', email: 'sam@example.org' },
        { id: 'u2', first_name: 'Devon', last_name: 'Clarke', email: 'devon@example.org' },
        { id: 'u3', first_name: 'Alex', last_name: 'Tremblay', email: 'alex.t@example.org' },
        { id: 'u4', first_name: 'Alex', last_name: 'Wong', email: 'alex.w@example.org' },
      ]),
  },
};

describe('EmailList assignee chip', () => {
  const rows = [
    { ...email('a', 'Mine'), assigned_to: 'me' },
    { ...email('b', 'Devon'), assigned_to: 'u2' },
    { ...email('c', 'Alex'), assigned_to: 'u3' },
    { ...email('d', 'Nobody') },
    { ...email('e', 'Gone'), assigned_to: 'deleted-user' },
  ];

  async function chips(folderId: string): Promise<string[]> {
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        { provide: AuthService, useValue: { getUser: () => ({ id: 'me' }) } },
        users,
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal(rows),
            currentSelectedFolderId: signal(folderId),
            allFolders: signal([]),
            currentSelectedEmailId: signal('a'),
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
    return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('span.rounded-full')).map(
      (el) => el.textContent?.trim() ?? '',
    );
  }

  it('names the assignee, says "You" for the signed-in user, and adds a last initial to shared first names', async () => {
    // Sorted newest first; all rows share one date, so the order is stable as given.
    expect(await chips('11')).toEqual(['You', 'Devon', 'Alex T.', 'Unassigned', 'Assigned']);
  });

  it('shows no chip in Mine or Unassigned, where the folder already says who owns the rows', async () => {
    expect(await chips('6')).toEqual([]);
    TestBed.resetTestingModule();
    expect(await chips('8')).toEqual([]);
  });
});

describe('EmailList rows', () => {
  const selectedId = signal<string | null>('a');

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        auth,
        users,
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([
              email('a', 'First'),
              email('b', 'Second'),
              email('c', 'Third', { replied_at: DEC_21, replied_by_id: '14', replied_by_name: 'Sam Lee' }),
              email('d', 'Fourth', { replied_at: DEC_21, replied_by_id: null }),
              email('e', 'Fifth', { forwarded_at: DEC_21, forwarded_by_id: '13', forwarded_by_name: 'Me' }),
              email('f', 'Sixth', {
                replied_at: DEC_21,
                replied_by_id: '13',
                forwarded_at: DEC_21,
                forwarded_by_id: '14',
              }),
            ]),
            currentSelectedFolderId: signal(null),
            allFolders: signal([]),
            currentSelectedEmailId: selectedId,
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            sortOrder: signal('newest'),
            searchText: signal(''),
            selectEmail: vi.fn(),
          },
        },
      ],
    });
  });

  it('opens an email from a focusable button and marks the open one', () => {
    const fixture = TestBed.createComponent(EmailList);
    const opened: string[] = [];
    fixture.componentInstance.emailSelected.subscribe((e) => opened.push(e.id));
    fixture.detectChanges();

    const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('@example.org'),
    );
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual(['true', null, null, null, null, null]);

    const second = rows.find((r) => r.textContent?.includes('Second'));
    expect(second?.tabIndex).toBe(0);
    second?.click();

    expect(opened).toEqual(['b']);
  });
});

describe('EmailList answered marker', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        auth,
        users,
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([
              email('a', 'First'),
              email('c', 'Third', { replied_at: DEC_21, replied_by_id: '14', replied_by_name: 'Sam Lee' }),
              email('d', 'Fourth', { replied_at: DEC_21, replied_by_id: null }),
              email('e', 'Fifth', { forwarded_at: DEC_21, forwarded_by_id: '13', forwarded_by_name: 'Me' }),
              email('f', 'Sixth', {
                replied_at: DEC_21,
                replied_by_id: '13',
                forwarded_at: DEC_21,
                forwarded_by_id: '14',
              }),
            ]),
            currentSelectedFolderId: signal(null),
            allFolders: signal([]),
            currentSelectedEmailId: signal('a'),
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            sortOrder: signal('newest'),
            searchText: signal(''),
            selectEmail: vi.fn(),
          },
        },
      ],
    });
  });

  it('shows a reply or forward icon on answered rows, saying who answered and when', () => {
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const markerOf = (subject: string) =>
      Array.from(root.querySelectorAll('button'))
        .find((b) => b.textContent?.includes(subject))
        ?.querySelector('[data-testid="email-answer-marker"]');
    const iconOf = (subject: string) => markerOf(subject)?.querySelector('pc-icon');

    expect(markerOf('First')).toBeNull();
    expect(markerOf('Third')?.getAttribute('title')).toBe('Replied by Sam Lee · Dec 21');
    expect(iconOf('Third')?.getAttribute('name')).toBe('reply');
    expect(markerOf('Fourth')?.getAttribute('title')).toBe('Replied from the mailbox · Dec 21');
    expect(markerOf('Fifth')?.getAttribute('title')).toBe('Forwarded by you · Dec 21');
    expect(iconOf('Fifth')?.getAttribute('name')).toBe('forward');
    // forward.svg already points right; mirroring it makes it look like the reply arrow.
    expect(iconOf('Fifth')?.classList.contains('scale-x-[-1]')).toBe(false);
    // Replied and forwarded: the reply is shown.
    expect(markerOf('Sixth')?.getAttribute('title')).toBe('Replied by you · Dec 21');
    expect(iconOf('Sixth')?.getAttribute('name')).toBe('reply');
  });
});

describe('EmailList selection', () => {
  function setup(loaded: ReturnType<typeof email>[], selected: string | null) {
    const emails = signal(loaded);
    const folder = signal<string | null>('11');
    const selectedId = signal(selected);
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        auth,
        users,
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: emails,
            currentSelectedFolderId: folder,
            allFolders: signal([]),
            currentSelectedEmailId: selectedId,
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            sortOrder: signal('newest'),
            searchText: signal(''),
            selectEmail: (e: { id: string } | null) => selectedId.set(e?.id ?? null),
            staysOpenUnlisted: () => false, // removed, so no longer loaded
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    return { emails, selectedId, fixture };
  }
  const [a, b] = [email('a', 'First'), email('b', 'Second')];

  it('keeps an email opened from a link while its folder loads', () => {
    const { emails, selectedId, fixture } = setup([], 'b');
    expect(selectedId()).toBe('b');
    emails.set([a, b]);
    fixture.detectChanges();
    expect(selectedId()).toBe('b');
  });

  it('keeps an email opened from a link when the folder was already loaded, or does not list it yet', () => {
    expect(setup([a, b], 'b').selectedId()).toBe('b');
    TestBed.resetTestingModule();
    expect(setup([a, b], 'older').selectedId()).toBe('older');
  });

  it('opens the first email of a folder, and the next one when the open email is removed', () => {
    const { emails, selectedId, fixture } = setup([a, b], null);
    expect(selectedId()).toBe('a');
    emails.set([b]);
    fixture.detectChanges();
    expect(selectedId()).toBe('b');
    emails.set([]);
    fixture.detectChanges();
    expect(selectedId()).toBeNull();
  });

  // UX-11. Closing an email in the middle of the folder jumped back to the first one.
  it('opens the email after the removed one, and the one before it at the end of the list', () => {
    const ten = Array.from({ length: 10 }, (_, i) => email(`m${i + 1}`, `Subject ${i + 1}`));
    const { emails, selectedId, fixture } = setup(ten, 'm6');
    // New mail that arrived in the same refresh does not shift the choice.
    emails.set([email('new', 'Just in'), ...ten.filter((e) => e.id !== 'm6')]);
    fixture.detectChanges();
    expect(selectedId()).toBe('m7');

    selectedId.set('m10');
    fixture.detectChanges();
    emails.update((list) => list.filter((e) => e.id !== 'm10'));
    fixture.detectChanges();
    expect(selectedId()).toBe('m9');
  });
});

describe('EmailList menu in Drafts', () => {
  const deleteEmail = vi.fn();
  const toggleEmailReadStatus = vi.fn();

  function setup(folderId: string) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: { print: vi.fn() } },
        auth,
        users,
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([email('42', 'Draft')]),
            currentSelectedFolderId: signal(folderId),
            allFolders: signal([]),
            currentSelectedEmailId: signal('42'),
            isLoadingMore: signal(false),
            isSyncing: signal(false),
            emailsFetching: signal(false),
            sortOrder: signal('newest'),
            searchText: signal(''),
            selectEmail: vi.fn(),
            deleteEmail,
            toggleEmailReadStatus,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    const list = fixture.componentInstance;
    list.onContextMenu(new MouseEvent('contextmenu'), email('42', 'Draft') as never);
    return list;
  }

  it('offers only draft actions, and Delete draft goes to the draft handler, never an email endpoint', () => {
    const list = setup(ALL_FOLDERS.DRAFTS);
    const labels = list.menuSections.flatMap((s) => s.items.map((i) => i.label));
    expect(labels).toEqual(['Edit draft', 'Delete draft']);

    const deleted: string[] = [];
    list.deleteDraft.subscribe((d) => deleted.push(d.id));
    list.menuSections[0]?.items[1]?.action();

    expect(deleted).toEqual(['42']);
    expect(deleteEmail).not.toHaveBeenCalled();
    expect(toggleEmailReadStatus).not.toHaveBeenCalled();
  });

  it('keeps the email actions outside Drafts', () => {
    const labels = setup(ALL_FOLDERS.INBOX).menuSections.flatMap((s) => s.items.map((i) => i.label));
    expect(labels).toContain('Delete');
    expect(labels).toContain('Print');
  });
});

describe('EmailList before the folders have been read', () => {
  it('does not say that a folder is empty while no folder is open yet', () => {
    const folderId = signal<string | null>(null);
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        { provide: EmailPrinter, useValue: {} },
        auth,
        users,
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([]),
            currentSelectedFolderId: folderId,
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
    const pageText = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
    fixture.detectChanges();
    expect(pageText()).not.toMatch(/No (open )?emails/);

    folderId.set(ALL_FOLDERS.INBOX);
    fixture.detectChanges();
    expect(pageText()).toContain('No emails in the Inbox');
  });
});
