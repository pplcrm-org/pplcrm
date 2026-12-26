import { UpperCasePipe } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterLink, provideRouter } from '@angular/router';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { AuthService } from '../../../../auth/auth-service';
import { EmailPrinter } from '../../services/email-printer';
import { EmailsStore } from '../../services/store/emailstore';
import { PcDateTimePipe } from '../../../../shared/pipes/pc-date-time.pipe';
import { PcDatePipe } from '../../../../shared/pipes/pc-date.pipe';
import { EmailHeader } from './email-header';

const email = (id: string, overrides: Partial<EmailType> = {}): EmailType => ({
  id,
  folder_id: '1',
  from_email: `${id}@example.com`,
  is_favourite: false,
  attachment_count: 0,
  has_attachment: false,
  status: 'open',
  updated_at: new Date(0),
  ...overrides,
});

const PEOPLE: Record<string, { id: string; first_name: string | null; last_name: string }> = {
  A: { id: 'p-jane', first_name: 'Jane', last_name: 'Doe' },
  B: { id: 'p-bob', first_name: 'Bob', last_name: 'Ray' },
  S: { id: 'p-smith', first_name: null, last_name: 'Smith' },
};

// shared2-2: the header is reused for the next email, and kept the name being edited for the last one.
describe('EmailHeader name edit when the open email changes', () => {
  let fixture: ComponentFixture<EmailHeader>;
  const persons = { update: vi.fn(), attachTag: vi.fn(), detachTag: vi.fn(), triggerRefresh: vi.fn() };
  const store = {
    getEmailHeaderById: (id: string) => signal({ person: PEOPLE[id] }),
    refreshEmailHeader: vi.fn(),
    isBodyExpanded: signal(false),
    currentSelectedFolderId: signal('1'),
    updateEmailStatus: vi.fn(),
    moveToFolder: vi.fn(),
    closeMovedEmail: vi.fn(),
  };

  const nameInputs = (): HTMLInputElement[] => [
    ...fixture.nativeElement.querySelectorAll('input[placeholder$="name"]'),
  ];
  const component = () => fixture.componentInstance as any;

  async function open(value: EmailType): Promise<void> {
    fixture.componentRef.setInput('email', value);
    await fixture.whenStable();
  }

  async function editName(id: string): Promise<void> {
    component().startEditName(PEOPLE[id]);
    await fixture.whenStable();
  }

  /** Starts `run` against a request that ends only when the returned function is called. */
  function pending(mock: ReturnType<typeof vi.fn>): () => void {
    let finish: () => void = () => undefined;
    mock.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    return () => finish();
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      imports: [EmailHeader],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: persons },
        { provide: EmailsStore, useValue: store },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: AuthService, useValue: { getUser: () => ({ id: '1' }) } },
        { provide: EmailPrinter, useValue: {} },
      ],
    });
    // The child components are not under test; their elements stay in the page without behaviour.
    TestBed.overrideComponent(EmailHeader, {
      set: {
        imports: [Menu, MenuTrigger, PcDatePipe, PcDateTimePipe, UpperCasePipe, RouterLink],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    fixture = TestBed.createComponent(EmailHeader);
    await open(email('A'));
  });

  // G4-9: a connected app can add a person with a last name only.
  it('shows a person without a first name by the last name', async () => {
    await open(email('S'));
    const page: HTMLElement = fixture.nativeElement;
    const links = [...page.querySelectorAll('a[href="/people/p-smith"]')].map((link) => link.textContent?.trim());
    expect(links).toContain('Smith');
    expect(page.textContent).not.toContain('null');
  });

  it('ends the edit, so the name typed for one sender is not offered for the next', async () => {
    await editName('A');
    expect(nameInputs().map((i) => i.value)).toEqual(['Jane', 'Doe']);

    await open(email('B'));

    expect(nameInputs()).toEqual([]);
    expect(component().nameDraft()).toEqual({ first_name: '', last_name: '' });
  });

  it('keeps the edit when the same email is replaced, for example when it is marked read', async () => {
    await editName('A');
    await open(email('A', { is_read: true }));
    expect(nameInputs().map((i) => i.value)).toEqual(['Jane', 'Doe']);
  });

  it('a slow save refreshes the email it was made on and leaves the next edit open', async () => {
    const finish = pending(persons.update);
    await editName('A');
    const saving = component().saveName('p-jane');
    await open(email('B'));
    await editName('B');

    finish();
    await saving;
    await fixture.whenStable();

    expect(persons.update).toHaveBeenCalledExactlyOnceWith('p-jane', { first_name: 'Jane', last_name: 'Doe' });
    expect(store.refreshEmailHeader).toHaveBeenCalledExactlyOnceWith('A');
    expect(nameInputs().map((i) => i.value)).toEqual(['Bob', 'Ray']);
  });

  it('closes the edit after a save', async () => {
    persons.update.mockResolvedValue(undefined);
    await editName('A');
    await component().saveName('p-jane');
    await fixture.whenStable();
    expect(nameInputs()).toEqual([]);
    // F5:REC-6: the People page in memory shows the name.
    expect(persons.triggerRefresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['onTagAdded', persons.attachTag],
    ['onTagRemoved', persons.detachTag],
    ['onIssueAdded', persons.attachTag],
    ['onIssueRemoved', persons.detachTag],
  ])('%s: a slow change refreshes the email it was made on', async (method, request) => {
    const finish = pending(request);
    const saving = component()[method]('Donor');
    await open(email('B'));

    finish();
    await saving;

    expect(store.refreshEmailHeader).toHaveBeenCalledExactlyOnceWith('A');
    expect(persons.triggerRefresh).toHaveBeenCalledTimes(1); // People shows the tags and issues
  });

  it.each(['markAsSpam', 'moveToInbox'])('%s: a slow move closes only the email that was moved', async (method) => {
    const finish = pending(store.moveToFolder);
    const saving = component()[method]();
    await open(email('B'));

    finish();
    await saving;

    expect(store.closeMovedEmail).toHaveBeenCalledExactlyOnceWith('A');
  });

  it('a refused "Mark as done" does not change the button of the next email', async () => {
    let refuse: () => void = () => undefined;
    store.updateEmailStatus.mockReturnValue(
      new Promise<void>((_, reject) => (refuse = () => reject(new Error('refused')))),
    );
    const saving = component().toggleClosed();
    await open(email('B', { status: 'closed' }));

    refuse();
    await saving;

    expect(component().markAsDoneText()).toBe('Reopen');
  });
});
