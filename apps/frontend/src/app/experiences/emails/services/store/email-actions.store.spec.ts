import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS, type ServerEmail } from '../../../../../../../../libs/common/src/lib/emails';
import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import type { ComposePayload } from '../../ui/email-compose/email-compose';
import { EmailsService } from '../emails-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import {
  EmailActionsStore,
  SENT_BUT_NOT_REFRESHED_MESSAGE,
  SendCancelledError,
  doNotContactMessage,
} from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { EmailFoldersStore } from './email-folders.store';
import { EmailStateStore } from './email-state.store';

/**
 * Regression: assigning an email must NOT yank the user's selection away.
 *
 * The bug: assigning used `refreshFolder: true`, which reloaded the current
 * folder right after the assign. In a filtered virtual folder (e.g. "Mine" or
 * "Unassigned"), the just-assigned email no longer matches the filter, so it
 * dropped out of the reloaded list. email-list's auto-select effect then saw the
 * selected email vanish and either cleared the selection or jumped to the next
 * (unassigned → "Noone") email. The user's assignment persisted on the server but
 * the UI appeared to "revert to Noone". See email-list.ts auto-select effect.
 *
 * The fix: assigning only patches the row optimistically and refreshes counts —
 * it does NOT force a folder reload. Folder membership reconciles on next visit.
 */
describe('EmailActionsStore.assignEmailToUser', () => {
  const FOLDER = 'mine'; // a filtered virtual folder (assigned-to-me)
  const EMAIL_ID = '23';

  function seededState(): EmailStateStore {
    const state = new EmailStateStore();
    const serverEmail: ServerEmail = {
      id: EMAIL_ID,
      folder_id: FOLDER,
      subject: 'Meet-and-greet',
      is_favourite: false,
      assigned_to: '13', // currently owned by the signed-in user
      updated_at: '2026-07-16T00:00:00.000Z',
    };
    state.setEmailsForFolder(FOLDER, [serverEmail], false);
    state.activeFolderId.set(FOLDER);
    state.selectEmail({ id: EMAIL_ID });
    return state;
  }

  function makeStore(state: EmailStateStore) {
    const folders = {
      currentSelectedFolderId: vi.fn(() => FOLDER),
      refreshFolder: vi.fn().mockResolvedValue(undefined),
      refreshFolderCounts: vi.fn().mockResolvedValue(undefined),
    };
    const svc = { assign: vi.fn().mockResolvedValue(undefined) };
    const alerts = { showError: vi.fn(), showSuccess: vi.fn() };

    const store = Object.create(EmailActionsStore.prototype) as EmailActionsStore;
    (store as unknown as { state: EmailStateStore }).state = state;
    (store as unknown as { folders: typeof folders }).folders = folders;
    (store as unknown as { svc: typeof svc }).svc = svc;
    (store as unknown as { alerts: typeof alerts }).alerts = alerts;
    (store as unknown as { cache: { invalidateActivities: () => void } }).cache = { invalidateActivities: vi.fn() };
    return { store, folders, svc };
  }

  it('persists the assignment and reflects the new owner optimistically', async () => {
    const state = seededState();
    const { store, svc } = makeStore(state);

    await store.assignEmailToUser(EMAIL_ID, '14', 'Natalie');

    expect(svc.assign).toHaveBeenCalledWith(EMAIL_ID, '14', 'Natalie');
    expect(state.readEmail(EMAIL_ID)?.assigned_to).toBe('14');
  });

  it('does NOT reload the folder (so the selected email is not yanked away)', async () => {
    const state = seededState();
    const { store, folders } = makeStore(state);

    await store.assignEmailToUser(EMAIL_ID, '14', 'Natalie');

    // The regression guard: no folder reload on assign.
    expect(folders.refreshFolder).not.toHaveBeenCalled();
    // The email you were looking at is still selected and still present.
    expect(state.currentSelectedEmailId()).toBe(EMAIL_ID);
    expect(state.readEmail(EMAIL_ID)).toBeDefined();
    // Counts still refresh so the sidebar ("Mine 1" → "Mine 0") stays honest.
    expect(folders.refreshFolderCounts).toHaveBeenCalled();
  });

  it('unassigning clears the owner without reloading the folder', async () => {
    const state = seededState();
    const { store, svc, folders } = makeStore(state);

    await store.assignEmailToUser(EMAIL_ID, null, null);

    expect(svc.assign).toHaveBeenCalledWith(EMAIL_ID, null, null);
    expect(state.readEmail(EMAIL_ID)?.assigned_to).toBeUndefined();
    expect(folders.refreshFolder).not.toHaveBeenCalled();
    expect(state.currentSelectedEmailId()).toBe(EMAIL_ID);
  });

  it('rolls the row back and rethrows if the server assign fails', async () => {
    const state = seededState();
    const { store, svc } = makeStore(state);
    svc.assign.mockRejectedValueOnce(new Error('boom'));

    await expect(store.assignEmailToUser(EMAIL_ID, '14', 'Natalie')).rejects.toThrow('boom');

    // Optimistic patch is reverted to the previous owner.
    expect(state.readEmail(EMAIL_ID)?.assigned_to).toBe('13');
  });
});

// ---------------------------------------------------------------------------------------------
// The rule the tests below pin down: an action rejects only when the server refused the change
// itself. The reload of the folder list and counts that follows an accepted change can fail
// without the change being reported as failed, or undone.
// ---------------------------------------------------------------------------------------------

const OPEN_FOLDER = 'inbox';
const ROW_ID = '23';

/** Mirrors SYNC_AFTER_SEND_DELAY_MS in email-actions.store.ts. */
const SYNC_AFTER_SEND_DELAY_MS = 4000;

const SENT_EMAIL = { id: 'sent-1' } as unknown as EmailType;

const COMPOSED: ComposePayload = {
  to: ['ada@example.org'],
  cc: [],
  bcc: [],
  subject: 'Volunteer shift',
  html: '<p>See you Saturday.</p>',
  attachments: [],
};

/** The real store, built by Angular, with the server and the folder reloads replaced by fakes. */
function buildStore(openFolder: string = OPEN_FOLDER) {
  const folders = {
    currentSelectedFolderId: vi.fn(() => openFolder),
    refreshFolder: vi.fn().mockResolvedValue(undefined),
    refreshFolderCounts: vi.fn().mockResolvedValue(undefined),
  };
  const svc = {
    delete: vi.fn().mockResolvedValue(undefined),
    deleteDraft: vi.fn().mockResolvedValue(undefined),
    moveToFolder: vi.fn().mockResolvedValue(undefined),
    restoreFromTrash: vi.fn().mockResolvedValue(1),
    saveDraft: vi.fn().mockResolvedValue({ id: 'draft-1' }),
    sendEmail: vi.fn().mockResolvedValue(SENT_EMAIL),
    setStatus: vi.fn().mockResolvedValue(undefined),
    syncEmails: vi.fn().mockResolvedValue({ failedProviders: [], needsReconnect: false }),
    api: {
      emails: {
        checkRecipients: { mutate: vi.fn().mockResolvedValue({ doNotContact: [] as string[] }) },
      },
    },
  };
  const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
  const dialogs = { confirm: vi.fn().mockResolvedValue(true) };
  const campaignContext = {
    ensureLoaded: vi.fn().mockResolvedValue(undefined),
    activeCampaignId: vi.fn(() => '7'),
  };

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      EmailActionsStore,
      EmailStateStore,
      { provide: AlertService, useValue: alerts },
      { provide: EmailCacheStore, useValue: { invalidateActivities: vi.fn() } },
      { provide: EmailFoldersStore, useValue: folders },
      { provide: EmailsService, useValue: svc },
      { provide: ConfirmDialogService, useValue: dialogs },
      { provide: CampaignContextService, useValue: campaignContext },
    ],
  });

  const state = TestBed.inject(EmailStateStore);
  const row: ServerEmail = {
    id: ROW_ID,
    folder_id: openFolder,
    subject: 'Meet-and-greet',
    is_favourite: false,
    status: 'open',
    updated_at: '2026-07-16T00:00:00.000Z',
  };
  state.setEmailsForFolder(openFolder, [row], false);

  return { store: TestBed.inject(EmailActionsStore), state, folders, svc, alerts, dialogs };
}

type Built = ReturnType<typeof buildStore>;

/** The two requests a reload makes. Either one failing is "the reload failed". */
const RELOAD_STEPS = ['refreshFolder', 'refreshFolderCounts'] as const;

describe('EmailActionsStore while an email is being sent', () => {
  const closeTab = (): Event => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

  // REVIEW12, F3:INB-9: the compose window may close during a send, without a draft, so its own
  // warning is gone while the text exists only in the running request.
  it('has the browser ask before the tab closes, and not after the send has ended', async () => {
    vi.useFakeTimers();
    const { store, svc } = buildStore();
    expect(closeTab().defaultPrevented).toBe(false);
    let refuse: (e: Error) => void = () => undefined;
    svc.sendEmail.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    const sending = store.sendEmail(COMPOSED).catch(() => undefined);
    expect(closeTab().defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    refuse(new Error('no'));
    await sending;
    expect(closeTab().defaultPrevented).toBe(false);
    vi.useRealTimers();
  });
});

describe('EmailActionsStore.sendEmail', () => {
  /** Lets the reload that sendEmail started (and does not await) run to its end. */
  const letReloadFinish = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    // sendEmail schedules a mailbox sync four seconds later; fake timers keep it under the test's control.
    vi.useFakeTimers();
    // A failed reload is logged with console.error by design; keep it out of the test output.
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sent and reloaded: returns the email, reloads the open folder and the counts, shows no message', async () => {
    const { store, folders, svc, alerts } = buildStore();

    await expect(store.sendEmail(COMPOSED)).resolves.toBe(SENT_EMAIL);
    await letReloadFinish();

    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
    expect(svc.sendEmail).toHaveBeenCalledWith(COMPOSED);
    expect(folders.refreshFolder).toHaveBeenCalledWith(OPEN_FOLDER);
    expect(folders.refreshFolderCounts).toHaveBeenCalledTimes(1);
    expect(alerts.showError).not.toHaveBeenCalled();
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(store.sendingCount()).toBe(0);
  });

  it.each(RELOAD_STEPS)(
    'sent, then %s fails: still resolves, says the email was sent, shows no error, sends once',
    async (step) => {
      const { store, folders, svc, alerts } = buildStore();
      folders[step].mockRejectedValue(new Error('reload failed'));

      await expect(store.sendEmail(COMPOSED)).resolves.toBe(SENT_EMAIL);
      await letReloadFinish();

      expect(svc.sendEmail).toHaveBeenCalledTimes(1);
      expect(alerts.showError).not.toHaveBeenCalled();
      expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
      expect(alerts.showSuccess).toHaveBeenCalledWith(SENT_BUT_NOT_REFRESHED_MESSAGE);
      expect(store.sendingCount()).toBe(0);
    },
  );

  it('shows the original as replied at once, from what the server marked', async () => {
    const { store, state, svc } = buildStore();
    svc.sendEmail.mockResolvedValue({
      id: 'sent-2',
      answered_original: {
        email_id: ROW_ID,
        kind: 'reply',
        at: '2026-12-21T15:04:00.000Z',
        by_id: '13',
        by_name: 'Ann Kay',
      },
    });
    // The reload never answers, so only the immediate patch can show the marker.
    await store.sendEmail({ ...COMPOSED, inReplyToEmailId: ROW_ID });

    expect(state.readEmail(ROW_ID)).toMatchObject({
      replied_at: new Date('2026-12-21T15:04:00.000Z'),
      replied_by_id: '13',
      replied_by_name: 'Ann Kay',
    });
  });

  it('resolves when the server accepts the email, without waiting for the reload', async () => {
    const { store, folders, alerts } = buildStore();
    // A reload that never answers.
    folders.refreshFolder.mockReturnValue(new Promise<void>(() => undefined));

    await expect(store.sendEmail(COMPOSED)).resolves.toBe(SENT_EMAIL);

    expect(folders.refreshFolder).toHaveBeenCalledWith(OPEN_FOLDER);
    expect(alerts.showError).not.toHaveBeenCalled();
    expect(store.sendingCount()).toBe(0);
  });

  it('send refused: rejects with the reason shown, and reloads nothing', async () => {
    const { store, folders, svc, alerts } = buildStore();
    // Not a plain Error, so the store's own wording is used instead of the error's text.
    const refused = new TypeError('Failed to fetch');
    svc.sendEmail.mockRejectedValue(refused);

    await expect(store.sendEmail(COMPOSED)).rejects.toBe(refused);
    await vi.advanceTimersByTimeAsync(SYNC_AFTER_SEND_DELAY_MS);

    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(alerts.showError).toHaveBeenCalledWith('Could not send the email. Please try again.');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(folders.refreshFolder).not.toHaveBeenCalled();
    expect(folders.refreshFolderCounts).not.toHaveBeenCalled();
    expect(svc.syncEmails).not.toHaveBeenCalled();
    expect(store.sendingCount()).toBe(0);
  });

  it('counts the send as in flight until the server answers', async () => {
    const { store, svc } = buildStore();
    let accept: (email: EmailType) => void = () => undefined;
    svc.sendEmail.mockReturnValue(
      new Promise<EmailType>((resolve) => {
        accept = resolve;
      }),
    );

    const sending = store.sendEmail(COMPOSED);
    expect(store.sendingCount()).toBe(1);

    accept(SENT_EMAIL);
    await sending;
    expect(store.sendingCount()).toBe(0);
  });

  it('syncs the mailbox a few seconds after a send, then reloads again, even when the first reload failed', async () => {
    const { store, folders, svc } = buildStore();
    folders.refreshFolder.mockRejectedValueOnce(new Error('reload failed'));

    await store.sendEmail(COMPOSED);
    await vi.advanceTimersByTimeAsync(SYNC_AFTER_SEND_DELAY_MS - 1);
    expect(svc.syncEmails).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(svc.syncEmails).toHaveBeenCalledTimes(1);
    expect(folders.refreshFolder).toHaveBeenCalledTimes(2); // the failed one, then the one after the sync
    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('a draft deleted straight after a send reloads only once the reload from the send has finished', async () => {
    const { store, folders, svc } = buildStore(ALL_FOLDERS.DRAFTS);
    let finishSendReload: () => void = () => undefined;
    folders.refreshFolder.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSendReload = resolve;
      }),
    );

    await store.sendEmail(COMPOSED);
    const deleting = store.deleteDraft('draft-9');
    await letReloadFinish();

    expect(svc.deleteDraft).toHaveBeenCalledWith('draft-9'); // the draft itself is deleted at once
    expect(folders.refreshFolder).toHaveBeenCalledTimes(1); // only the reload from the send so far

    finishSendReload();
    await deleting;

    expect(folders.refreshFolder).toHaveBeenCalledTimes(2);
    expect(folders.refreshFolder).toHaveBeenLastCalledWith(ALL_FOLDERS.DRAFTS);
  });
});

describe('EmailActionsStore.sendEmail: do-not-contact warning', () => {
  const WITH_ALL: ComposePayload = { ...COMPOSED, cc: ['bo@example.org'], bcc: ['cy@example.org'] };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    vi.spyOn(console, 'warn').mockImplementation((): void => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('checks To, Cc and Bcc in the active campaign and sends without asking when none is do-not-contact', async () => {
    const { store, svc, dialogs } = buildStore();

    await expect(store.sendEmail(WITH_ALL)).resolves.toBe(SENT_EMAIL);

    expect(svc.api.emails.checkRecipients.mutate).toHaveBeenCalledWith(
      { campaignId: '7', addresses: ['ada@example.org', 'bo@example.org', 'cy@example.org'] },
      { context: { skipErrorHandler: true } },
    );
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('names the do-not-contact recipients and sends when the user chooses to send anyway', async () => {
    const { store, svc, dialogs } = buildStore();
    svc.api.emails.checkRecipients.mutate.mockResolvedValue({ doNotContact: ['bo@example.org'] });
    dialogs.confirm.mockResolvedValue(true);

    await expect(store.sendEmail(WITH_ALL)).resolves.toBe(SENT_EMAIL);

    expect(dialogs.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: doNotContactMessage(['bo@example.org']), confirmText: 'Send anyway' }),
    );
    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('does not send, and shows no error, when the user cancels', async () => {
    const { store, svc, dialogs, alerts } = buildStore();
    svc.api.emails.checkRecipients.mutate.mockResolvedValue({ doNotContact: ['ada@example.org'] });
    dialogs.confirm.mockResolvedValue(false);

    await expect(store.sendEmail(COMPOSED)).rejects.toBeInstanceOf(SendCancelledError);

    expect(svc.sendEmail).not.toHaveBeenCalled();
    expect(alerts.showError).not.toHaveBeenCalled();
    expect(store.sendingCount()).toBe(0);
  });

  it('sends anyway when the check itself fails', async () => {
    const { store, svc, dialogs, alerts } = buildStore();
    svc.api.emails.checkRecipients.mutate.mockRejectedValue(new Error('network'));

    await expect(store.sendEmail(COMPOSED)).resolves.toBe(SENT_EMAIL);

    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(alerts.showError).not.toHaveBeenCalled();
    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('lists ten addresses and counts the rest', () => {
    const many = Array.from({ length: 12 }, (_, i) => `p${i}@example.org`);
    expect(doNotContactMessage(many)).toContain('p9@example.org and 2 more');
    expect(doNotContactMessage(many)).not.toContain('p10@example.org');
  });
});

describe('EmailActionsStore: a reload that fails after an accepted change', () => {
  /** The three actions that take a row out of the open folder. */
  const REMOVALS = [
    { name: 'deleteEmail', serverCall: 'delete', run: (s: EmailActionsStore) => s.deleteEmail(ROW_ID) },
    {
      name: 'restoreFromTrash',
      serverCall: 'restoreFromTrash',
      run: (s: EmailActionsStore) => s.restoreFromTrash(ROW_ID),
    },
    {
      name: 'moveToFolder',
      serverCall: 'moveToFolder',
      run: (s: EmailActionsStore) => s.moveToFolder(ROW_ID, ALL_FOLDERS.SPAM),
    },
  ] as const;

  function failReload(folders: Built['folders'], step: (typeof RELOAD_STEPS)[number]): void {
    folders[step].mockRejectedValue(new Error('reload failed'));
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // inbox-edge-5: the row used to disappear as if the email had been restored.
  it('restoreFromTrash: keeps the row and shows an error when the server restored nothing', async () => {
    const { store, state, folders, svc, alerts } = buildStore();
    svc.restoreFromTrash.mockResolvedValue(0);

    await store.restoreFromTrash(ROW_ID);

    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(state.readEmail(ROW_ID)).toBeDefined();
    expect(folders.refreshFolder).not.toHaveBeenCalled();
  });

  describe.each(REMOVALS)('$name', ({ serverCall, run }) => {
    it.each(RELOAD_STEPS)('accepted, then %s fails: resolves, shows no error, the row is gone', async (step) => {
      const { store, state, folders, svc, alerts } = buildStore();
      failReload(folders, step);

      await expect(run(store)).resolves.toBeUndefined();

      expect(svc[serverCall]).toHaveBeenCalledTimes(1);
      expect(alerts.showError).not.toHaveBeenCalled();
      expect(state.readEmail(ROW_ID)).toBeUndefined();
    });

    it('refused: rejects with the reason shown, the row stays, nothing is reloaded', async () => {
      const { store, state, folders, svc, alerts } = buildStore();
      const refused = new Error('The server refused');
      svc[serverCall].mockRejectedValue(refused);

      await expect(run(store)).rejects.toBe(refused);

      expect(alerts.showError).toHaveBeenCalledTimes(1);
      expect(alerts.showError).toHaveBeenCalledWith('The server refused');
      expect(state.readEmail(ROW_ID)).toBeDefined();
      expect(folders.refreshFolder).not.toHaveBeenCalled();
      expect(folders.refreshFolderCounts).not.toHaveBeenCalled();
    });

    it('accepted and reloaded: resolves, the row is gone, the folder and counts are reloaded', async () => {
      const { store, state, folders, alerts } = buildStore();

      await expect(run(store)).resolves.toBeUndefined();

      expect(state.readEmail(ROW_ID)).toBeUndefined();
      expect(folders.refreshFolder).toHaveBeenCalledWith(OPEN_FOLDER);
      expect(folders.refreshFolderCounts).toHaveBeenCalledTimes(1);
      expect(alerts.showError).not.toHaveBeenCalled();
    });
  });

  describe('updateEmailStatus (close and reopen)', () => {
    it.each(RELOAD_STEPS)('accepted, then %s fails: resolves and the row keeps the new status', async (step) => {
      const { store, state, folders, svc } = buildStore();
      failReload(folders, step);

      await expect(store.updateEmailStatus(ROW_ID, 'closed')).resolves.toBeUndefined();

      expect(svc.setStatus).toHaveBeenCalledTimes(1);
      expect(svc.setStatus).toHaveBeenCalledWith(ROW_ID, 'closed');
      expect(state.readEmail(ROW_ID)?.status).toBe('closed');
    });

    it('refused: rejects and the row goes back to the old status', async () => {
      const { store, state, svc } = buildStore();
      const refused = new Error('The server refused');
      svc.setStatus.mockRejectedValue(refused);

      await expect(store.updateEmailStatus(ROW_ID, 'closed')).rejects.toBe(refused);

      expect(state.readEmail(ROW_ID)?.status).toBe('open');
    });
  });

  describe('undo', () => {
    /** Presses the button of the one message that was shown. */
    const pressUndo = async (alerts: { showSuccess: ReturnType<typeof vi.fn> }): Promise<void> => {
      expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
      const [, action] = alerts.showSuccess.mock.calls[0] as [string, { label: string; run: () => void }];
      expect(action.label).toBe('Undo');
      action.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    it('of Mark as done opens the email again, also when the folder no longer lists it', async () => {
      const { store, state, folders, svc, alerts } = buildStore();
      await store.updateEmailStatus(ROW_ID, 'closed');
      expect(alerts.showSuccess.mock.calls[0]?.[0]).toBe('Marked done.');
      state.removeEmail(ROW_ID);
      folders.refreshFolder.mockClear();

      await pressUndo(alerts);
      expect(svc.setStatus).toHaveBeenLastCalledWith(ROW_ID, 'open');
      expect(folders.refreshFolder).toHaveBeenCalledWith(OPEN_FOLDER);
    });

    it('is not offered for reopening an email, or when the server refused', async () => {
      const { store, svc, alerts } = buildStore();
      await store.updateEmailStatus(ROW_ID, 'open');
      svc.setStatus.mockRejectedValue(new Error('no'));
      await expect(store.updateEmailStatus(ROW_ID, 'closed')).rejects.toThrow();
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });

    it('that fails says so', async () => {
      const { store, svc, alerts } = buildStore();
      await store.updateEmailStatus(ROW_ID, 'closed');
      svc.setStatus.mockRejectedValue(new Error('The server refused'));
      await pressUndo(alerts);
      expect(alerts.showError).toHaveBeenCalledExactlyOnceWith('The server refused');
    });

    it('of a delete brings the email back from Trash', async () => {
      const { store, svc, alerts } = buildStore();
      svc.restoreFromTrash.mockResolvedValue(1);
      await store.deleteEmail(ROW_ID);
      expect(alerts.showSuccess.mock.calls[0]?.[0]).toBe('Moved to Trash.');

      await pressUndo(alerts);
      expect(svc.restoreFromTrash).toHaveBeenCalledExactlyOnceWith([ROW_ID]);
    });

    it('is not offered for deleting for good', async () => {
      const { store, alerts } = buildStore();
      await store.deleteEmail(ROW_ID, { permanent: true });
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });
  });

  describe('saveDraft', () => {
    const DRAFT = { to: ['ada@example.org'], cc: [], bcc: [], subject: 'Volunteer shift', html: '<p>Hello</p>' };

    it('saved, then the counts reload fails: still returns the id of the saved draft', async () => {
      const { store, folders, svc } = buildStore();
      failReload(folders, 'refreshFolderCounts');

      await expect(store.saveDraft(DRAFT)).resolves.toEqual({ id: 'draft-1' });

      expect(svc.saveDraft).toHaveBeenCalledTimes(1);
    });

    it('saved in the Drafts folder, then the folder reload fails: still returns the id of the saved draft', async () => {
      const { store, folders, svc } = buildStore(ALL_FOLDERS.DRAFTS);
      failReload(folders, 'refreshFolder');

      await expect(store.saveDraft(DRAFT)).resolves.toEqual({ id: 'draft-1' });

      expect(svc.saveDraft).toHaveBeenCalledTimes(1);
      expect(folders.refreshFolder).toHaveBeenCalledWith(ALL_FOLDERS.DRAFTS);
    });

    it('refused: rejects, and reloads nothing', async () => {
      const { store, folders, svc } = buildStore();
      const refused = new Error('The server refused');
      svc.saveDraft.mockRejectedValue(refused);

      await expect(store.saveDraft(DRAFT)).rejects.toBe(refused);

      expect(folders.refreshFolder).not.toHaveBeenCalled();
      expect(folders.refreshFolderCounts).not.toHaveBeenCalled();
    });
  });

  describe('deleteDraft', () => {
    it.each(RELOAD_STEPS)('deleted, then %s fails: resolves', async (step) => {
      const { store, folders, svc } = buildStore(ALL_FOLDERS.DRAFTS);
      failReload(folders, step);

      await expect(store.deleteDraft('draft-9')).resolves.toBeUndefined();

      expect(svc.deleteDraft).toHaveBeenCalledTimes(1);
    });

    it('refused: rejects, and reloads nothing', async () => {
      const { store, folders, svc } = buildStore(ALL_FOLDERS.DRAFTS);
      const refused = new Error('The server refused');
      svc.deleteDraft.mockRejectedValue(refused);

      await expect(store.deleteDraft('draft-9')).rejects.toBe(refused);

      expect(folders.refreshFolder).not.toHaveBeenCalled();
      expect(folders.refreshFolderCounts).not.toHaveBeenCalled();
    });
  });
});

describe('EmailActionsStore.markAnsweredDone', () => {
  function setup() {
    const state = new EmailStateStore();
    state.setEmailsForFolder('mine', [
      { id: '42', folder_id: 'mine', is_favourite: false, updated_at: '2026-07-16T00:00:00.000Z' },
    ]);
    const svc = { setStatus: vi.fn().mockResolvedValue('open'), setStatusMany: vi.fn().mockResolvedValue(['42']) };
    const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    const refreshFolder = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailStateStore, useValue: state },
        { provide: EmailsService, useValue: svc },
        { provide: AlertService, useValue: alerts },
        { provide: EmailCacheStore, useValue: { invalidateActivities: vi.fn() } },
        { provide: CampaignContextService, useValue: {} },
        { provide: ConfirmDialogService, useValue: {} },
        {
          provide: EmailFoldersStore,
          useValue: { currentSelectedFolderId: () => 'mine', refreshFolder, refreshFolderCounts: vi.fn() },
        },
      ],
    });
    return { store: TestBed.inject(EmailActionsStore), state, svc, alerts, refreshFolder };
  }

  it('closes the email, reloads the folder, and Undo opens it again', async () => {
    const { store, state, svc, alerts, refreshFolder } = setup();
    await store.markAnsweredDone('42');
    expect(svc.setStatusMany).toHaveBeenCalledWith(['42'], 'closed');
    expect(state.readEmail('42')?.status).toBe('closed');
    expect(refreshFolder).toHaveBeenCalledTimes(1);
    const undo = alerts.showSuccess.mock.calls[0]?.[1] as { run: () => void };
    undo.run();
    await vi.waitFor(() => expect(svc.setStatus).toHaveBeenCalledWith('42', 'open'));
    expect(state.readEmail('42')?.status).toBe('open');
  });

  it('says that the reply was sent when the email could not be closed', async () => {
    const { store, state, svc, alerts } = setup();
    svc.setStatusMany.mockRejectedValue(new Error('offline'));
    await store.markAnsweredDone('42');
    expect(alerts.showError).toHaveBeenCalledWith(expect.stringContaining('Your reply was sent'));
    expect(state.readEmail('42')?.status).toBe('open');
  });
});
