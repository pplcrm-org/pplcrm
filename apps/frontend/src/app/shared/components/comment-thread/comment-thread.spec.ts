import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { IAuthUser } from '@common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { CommentThread, type ThreadComment } from './comment-thread';

const USERS = [
  { id: '1', first_name: 'Amira', last_name: 'Hassan', email: 'amira@example.org' },
  { id: '2', first_name: 'Sam', last_name: 'Lee', email: 'sam@example.org' },
] as IAuthUser[];

const comment = (id: string, authorId: string, text: string): ThreadComment => ({
  id,
  authorId,
  text,
  createdAt: null,
});

describe('CommentThread', () => {
  let fixture: ComponentFixture<CommentThread>;
  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const box = (): HTMLTextAreaElement => page().querySelector('textarea')!;
  const button = (text: string): HTMLButtonElement | undefined =>
    Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.includes(text) || b.title === text);

  async function type(text: string): Promise<void> {
    box().value = text;
    box().setSelectionRange(text.length, text.length);
    box().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { getUser: () => ({ id: '1' }) } },
        { provide: UserService, useValue: { resolveAvatarUrl: () => null } },
      ],
    });
    fixture = TestBed.createComponent(CommentThread);
    fixture.componentRef.setInput('threadId', 't1');
    fixture.componentRef.setInput('users', USERS);
    fixture.componentRef.setInput('comments', []);
    await fixture.whenStable();
  });

  it('says that there are no comments only once they were read', async () => {
    expect(page().textContent).toContain('No comments yet');
    fixture.componentRef.setInput('loaded', false);
    await fixture.whenStable();
    expect(page().textContent).not.toContain('No comments yet');
  });

  it('names who wrote each comment, and offers to delete only your own', async () => {
    fixture.componentRef.setInput('comments', [
      comment('a', '1', 'Called them'),
      comment('b', '2', 'Thanks'),
      comment('c', '9', 'Old one'),
    ]);
    fixture.componentRef.setInput('deletable', true);
    await fixture.whenStable();
    const text = page().textContent;
    expect(text).toContain('Amira Hassan');
    expect(text).toContain('Sam Lee');
    expect(text).toContain('Former user');

    const removed = vi.fn();
    fixture.componentInstance.removed.subscribe(removed);
    expect(page().querySelectorAll('[title="Delete comment"]')).toHaveLength(1);
    button('Delete comment')!.click();
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('completes a colleague’s name after @, and forgets it when another thread is shown', async () => {
    await type('Ask @sa');
    button('sam@example.org')!.dispatchEvent(new Event('mousedown', { cancelable: true }));
    await fixture.whenStable();
    expect(fixture.componentInstance.draft()).toBe('Ask @Sam ');

    await type('Ask @sa');
    expect(button('sam@example.org')).toBeDefined();
    fixture.componentRef.setInput('threadId', 't2');
    await fixture.whenStable();
    expect(button('sam@example.org')).toBeUndefined();
  });

  it('sends with the button and with Ctrl+Enter, but not an empty comment or a second time', async () => {
    const send = vi.fn();
    fixture.componentInstance.send.subscribe(send);
    const ctrlEnter = (): boolean =>
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }));
    ctrlEnter();
    expect(button('Add comment')!.disabled).toBe(true);
    expect(send).not.toHaveBeenCalled();

    await type('Called them');
    button('Add comment')!.click();
    ctrlEnter();
    expect(send).toHaveBeenCalledTimes(2);

    fixture.componentRef.setInput('busy', true);
    await fixture.whenStable();
    ctrlEnter();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
