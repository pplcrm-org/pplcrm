import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { ALL_FOLDERS, type ServerEmail } from '../../../../../../../../libs/common/src/lib/emails';
import { EmailStateStore } from './email-state.store';

const row = (id: string, folderId: string): ServerEmail => ({
  id,
  folder_id: folderId,
  subject: `Record ${id}`,
  is_favourite: false,
  updated_at: '2026-07-01T00:00:00.000Z',
});

/**
 * Drafts are numbered apart from emails, so a selected draft's id must never be used as an email
 * id: doing so marked an unrelated email as read, or failed with 'We couldn’t find that email. It may have been deleted.'.
 */
describe('EmailStateStore selection of drafts', () => {
  let state: EmailStateStore;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [EmailStateStore] });
    state = TestBed.inject(EmailStateStore);
  });

  it('gives the selected email id outside the Drafts folder', () => {
    state.activeFolderId.set(ALL_FOLDERS.INBOX);
    state.setEmailsForFolder(ALL_FOLDERS.INBOX, [row('5', ALL_FOLDERS.INBOX)]);
    state.selectEmail({ id: '5' });

    expect(state.selectedMailId()).toBe('5');
    expect(state.currentSelectedEmail()?.id).toBe('5');
  });

  it('gives no email id while a draft is selected', () => {
    state.activeFolderId.set(ALL_FOLDERS.DRAFTS);
    state.setEmailsForFolder(ALL_FOLDERS.DRAFTS, [row('5', ALL_FOLDERS.DRAFTS)]);
    state.selectEmail({ id: '5' });

    // The list still highlights the draft…
    expect(state.currentSelectedEmailId()).toBe('5');
    // …but nothing that loads or marks an email sees its id.
    expect(state.selectedMailId()).toBeNull();
    expect(state.currentSelectedEmail()).toBeNull();
  });
});
