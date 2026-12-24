import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { AuthService } from '../../../../auth/auth-service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { UserService } from '../../../../services/user.service';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailComments } from './email-comments';

const email = (id: string, overrides: Partial<EmailType> = {}): EmailType => ({
  id,
  folder_id: '1',
  is_favourite: false,
  attachment_count: 0,
  has_attachment: false,
  status: 'open',
  updated_at: new Date(0),
  ...overrides,
});

// shared2-5: the panel stays open while the user moves between emails, and kept the text typed for
// the previous one.
describe('EmailComments when the open email changes', () => {
  let fixture: ComponentFixture<EmailComments>;
  const store = { getEmailHeaderById: () => signal(null), loadEmailWithHeaders: vi.fn(), addComment: vi.fn() };
  const textarea = (): HTMLTextAreaElement => fixture.nativeElement.querySelector('textarea');

  async function open(value: EmailType): Promise<void> {
    fixture.componentRef.setInput('email', value);
    await fixture.whenStable();
  }

  async function type(text: string): Promise<void> {
    textarea().value = text;
    textarea().setSelectionRange(text.length, text.length);
    textarea().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      imports: [EmailComments],
      providers: [
        { provide: AuthService, useValue: { getUser: () => ({ id: '1' }) } },
        { provide: UserService, useValue: { getUsers: () => Promise.resolve([]) } },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: EmailsStore, useValue: store },
      ],
    });
    fixture = TestBed.createComponent(EmailComments);
    await open(email('A'));
  });

  it('clears the unposted comment and closes the mention list', async () => {
    await type('for A @ja');
    expect(fixture.componentInstance.mc.open()).toBe(true);

    await open(email('B'));

    expect(textarea().value).toBe('');
    expect(fixture.componentInstance.newComment()).toBe('');
    expect(fixture.componentInstance.mc.open()).toBe(false);
  });

  it('keeps the comment being typed when the same email is replaced, for example when it is marked read', async () => {
    await type('for A');
    await open(email('A', { is_read: true }));
    expect(textarea().value).toBe('for A');
  });

  it('keeps the text typed for the next email when a slow save for the previous one ends', async () => {
    let finish: () => void = () => undefined;
    store.addComment.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    await type('for A');
    const saving = fixture.componentInstance.addComment();
    await open(email('B'));
    await type('for B');

    finish();
    await saving;

    expect(store.addComment).toHaveBeenCalledExactlyOnceWith('A', '1', 'for A');
    expect(fixture.componentInstance.newComment()).toBe('for B');
  });

  // REVIEW12, F3:INB-6: the box was emptied when the save ended, whatever had been typed since.
  it('keeps text typed for the same email while an earlier comment is being saved', async () => {
    let finish: () => void = () => undefined;
    store.addComment.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    await type('First comment');
    const saving = fixture.componentInstance.addComment();
    await fixture.whenStable();
    expect(textarea().value).toBe('');
    await type('Second comment');

    finish();
    await saving;
    await fixture.whenStable();

    expect(textarea().value).toBe('Second comment');
  });

  it.each([
    ['', 'First comment'],
    ['Second comment', 'First comment\nSecond comment'],
  ])('puts a comment that was refused back before what was typed since (%j)', async (typed, expected) => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    let refuse: (e: Error) => void = () => undefined;
    store.addComment.mockReturnValue(new Promise<void>((_, reject) => (refuse = reject)));
    await type('First comment');
    const saving = fixture.componentInstance.addComment();
    await fixture.whenStable();
    await type(typed);

    refuse(new Error('no'));
    await saving;
    await fixture.whenStable();

    expect(textarea().value).toBe(expected);
  });

  it('does not put a refused comment into the box of another email', async () => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    let refuse: (e: Error) => void = () => undefined;
    store.addComment.mockReturnValue(new Promise<void>((_, reject) => (refuse = reject)));
    await type('for A');
    const saving = fixture.componentInstance.addComment();
    await open(email('B'));
    refuse(new Error('no'));
    await saving;
    expect(fixture.componentInstance.newComment()).toBe('');
  });

  it('clears the box after a comment is saved', async () => {
    store.addComment.mockResolvedValue(undefined);
    await type('for A');
    await fixture.componentInstance.addComment();
    expect(fixture.componentInstance.newComment()).toBe('');
  });
});
