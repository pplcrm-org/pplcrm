import { signal } from '@angular/core';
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

  // KNOWN DEFECT TR-A8-3: when the activity cannot be read, the panel says that there is none
  // (email-activities.ts, loadActivities only writes the failure to the console).
  it.fails('does not say that nothing was recorded when the activity could not be read', async () => {
    loadEmailActivities.mockRejectedValue(new Error('Could not reach the server'));
    expect(await shown()).not.toContain('No activity recorded yet');
  });
});
