import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { AuthService } from '../../../../auth/auth-service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { UserService } from '../../../../services/user.service';
import { CommentThread } from '../../../../shared/components/comment-thread/comment-thread';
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

// shared2-5: the panel stays open while the user moves between emails. The text typed for one must
// neither move to the next nor be lost.
describe('EmailComments when the open email changes', () => {
  let fixture: ComponentFixture<EmailComments>;
  const store = { getEmailHeaderById: () => signal(null), loadEmailWithHeaders: vi.fn(), addComment: vi.fn() };
  const textarea = (): HTMLTextAreaElement => fixture.nativeElement.querySelector('textarea');

  const picking = (): boolean =>
    fixture.debugElement.query(By.directive(CommentThread)).componentInstance['mentions'].open();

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

  it('gives each email its own text, and has it again when the email is opened later', async () => {
    await type('for A @ja');
    expect(picking()).toBe(true);

    await open(email('B'));

    expect(textarea().value).toBe('');
    expect(fixture.componentInstance.newComment()).toBe('');
    expect(picking()).toBe(false);

    await type('for B');
    await open(email('A'));
    expect(textarea().value).toBe('for A @ja');
  });

  it('has the text again after the comment panel, or the inbox, was left', async () => {
    await type('for A');
    fixture.destroy();
    fixture = TestBed.createComponent(EmailComments);
    await open(email('A'));
    expect(textarea().value).toBe('for A');
  });

  it('asks before the browser tab closes while a comment is not posted', async () => {
    const wouldWarn = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(wouldWarn()).toBe(false);
    await type('for A');
    expect(wouldWarn()).toBe(true);
    fixture.componentInstance['clearComposer']();
    expect(wouldWarn()).toBe(false);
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

  it('puts a refused comment back on its own email, not into the box of another one', async () => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    let refuse: (e: Error) => void = () => undefined;
    store.addComment.mockReturnValue(new Promise<void>((_, reject) => (refuse = reject)));
    await type('for A');
    const saving = fixture.componentInstance.addComment();
    await open(email('B'));
    refuse(new Error('no'));
    await saving;
    expect(fixture.componentInstance.newComment()).toBe('');
    await open(email('A'));
    expect(textarea().value).toBe('for A');
  });

  it('clears the box after a comment is saved', async () => {
    store.addComment.mockResolvedValue(undefined);
    await type('for A');
    await fixture.componentInstance.addComment();
    expect(fixture.componentInstance.newComment()).toBe('');
  });
});
