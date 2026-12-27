import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EmailsStore } from '../../services/store/emailstore';
import { EmailActivities, activityKind, type EmailActivityRow } from './email-activities';

const TRASH_FOLDER_ID = '5';

describe('activityKind', () => {
  it.each([
    [{ activity: 'delete', metadata: { folder_id: '5' } }, 'trash'],
    [{ activity: 'delete', metadata: { permanent: true } }, 'delete-forever'],
    [{ activity: 'update', metadata: { action: 'restore' } }, 'restore'],
    [{ activity: 'update', metadata: { is_favourite: true } }, 'star'],
    [{ activity: 'update', metadata: { is_favourite: false } }, 'unstar'],
    [{ activity: 'update', metadata: { action: 'comment', comment_id: '9' } }, 'comment'],
    [{ activity: 'update', metadata: { action: 'reply' } }, 'reply'],
    [{ activity: 'update', metadata: { action: 'forward' } }, 'forward'],
    [{ activity: 'update', metadata: { folder_id: '4' } }, 'move'],
    [{ activity: 'update', metadata: '{"folder_id":"5"}' }, 'trash'],
    [{ activity: 'assign', metadata: { assigned_to_name: 'Ann' } }, 'assign'],
    [{ activity: 'close' }, 'close'],
    [{ activity: 'update' }, 'other'],
  ])('%o is %s', (row, kind) => {
    expect(activityKind(row)).toBe(kind);
  });
});

/** The panel under an open email that lists what was done to it. */
describe('EmailActivities', () => {
  const stored = signal<EmailActivityRow[] | undefined>(undefined);
  const loadEmailActivities = vi.fn<(id: string) => Promise<void>>();

  beforeEach(() => {
    stored.set(undefined);
    loadEmailActivities.mockReset();
    TestBed.configureTestingModule({
      imports: [EmailActivities],
      providers: [{ provide: EmailsStore, useValue: { getEmailActivitiesById: () => stored, loadEmailActivities } }],
    });
  });

  async function shown(): Promise<string> {
    const fixture = TestBed.createComponent(EmailActivities);
    fixture.componentRef.setInput('email', { id: 'm-1' });
    fixture.componentRef.setInput('headerless', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(loadEmailActivities).toHaveBeenCalledWith('m-1');
    return (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
  }

  // The server writes "delete" for a move to Trash and for a permanent delete; only the details differ.
  it('tells a move to Trash from a permanent delete, and names who was given the email', async () => {
    loadEmailActivities.mockImplementation(() => {
      stored.set([
        { id: '1', activity: 'delete', first_name: 'Ana', last_name: 'Ray', metadata: { folder_id: TRASH_FOLDER_ID } },
        { id: '2', activity: 'delete', first_name: 'Ana', last_name: 'Ray', metadata: { permanent: true } },
        { id: '3', activity: 'assign', first_name: 'Ana', last_name: 'Ray', metadata: { assigned_to_name: 'Bo Li' } },
      ]);
      return Promise.resolve();
    });
    const text = await shown();
    expect(text).toContain('moved this email to Trash');
    expect(text).toContain('deleted this email permanently');
    expect(text).toContain('assigned this email to Bo Li');
  });

  it('control: says that nothing was recorded for an email without activity', async () => {
    loadEmailActivities.mockResolvedValue();
    expect(await shown()).toContain('No activity recorded yet');
  });

  it('does not say that nothing was recorded when the activity could not be read', async () => {
    loadEmailActivities.mockRejectedValue(new Error('Could not reach the server'));
    expect(await shown()).not.toContain('No activity recorded yet');
  });

  describe('after the first reading', () => {
    let fixture: ComponentFixture<EmailActivities>;
    const text = (): string => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
    async function settle(): Promise<void> {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }
    async function open(): Promise<void> {
      fixture = TestBed.createComponent(EmailActivities);
      fixture.componentRef.setInput('email', { id: 'm-1' });
      fixture.componentRef.setInput('headerless', true);
      await settle();
    }
    const closed = { id: '1', activity: 'close', first_name: 'Ana', last_name: 'Ray' };

    it('says that the activity could not be loaded, and shows it after Try again', async () => {
      loadEmailActivities.mockRejectedValueOnce(new Error('Could not reach the server'));
      await open();
      expect(text()).toContain('We couldn’t load the activity of this email.');

      loadEmailActivities.mockImplementation(() => {
        stored.set([closed]);
        return Promise.resolve();
      });
      (fixture.nativeElement as HTMLElement).querySelector('button')?.click();
      await settle();

      expect(loadEmailActivities).toHaveBeenCalledTimes(2);
      expect(text()).toContain('closed this email');
      expect(text()).not.toContain('We couldn’t load the activity of this email.');
    });

    it('reads the activity of the next email when another email is opened in the same panel', async () => {
      loadEmailActivities.mockResolvedValue();
      await open();
      fixture.componentRef.setInput('email', { id: 'm-2' });
      await settle();
      expect(loadEmailActivities.mock.calls.map(([id]) => id)).toEqual(['m-1', 'm-2']);
    });

    it('with its own Show button, reads the activity once, when the panel is first opened', async () => {
      loadEmailActivities.mockResolvedValue();
      fixture = TestBed.createComponent(EmailActivities);
      fixture.componentRef.setInput('email', { id: 'm-1' });
      await settle();
      expect(loadEmailActivities).not.toHaveBeenCalled();

      const toggle = (): void => (fixture.nativeElement as HTMLElement).querySelector('button')?.click();
      toggle();
      await settle();
      toggle();
      await settle();
      toggle();
      await settle();
      expect(loadEmailActivities.mock.calls).toEqual([['m-1']]);
      expect(text()).toContain('No activity recorded yet');
    });

    it('does not show the failure of one email under the next one', async () => {
      loadEmailActivities.mockRejectedValueOnce(new Error('Could not reach the server'));
      await open();
      loadEmailActivities.mockResolvedValue();
      fixture.componentRef.setInput('email', { id: 'm-2' });
      await settle();
      expect(text()).toContain('No activity recorded yet');
    });
  });
});
