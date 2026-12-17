import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailsService } from '../experiences/emails/services/emails-service';
import { EmailFoldersStore } from '../experiences/emails/services/store/email-folders.store';
import { EmailStateStore } from '../experiences/emails/services/store/email-state.store';
import { SettingsService } from '../experiences/settings/services/settings-service';
import { TokenService } from '../services/api/token-service';
import { AreaColumnsService } from '../services/area-columns.service';
import { CampaignContextService } from '../services/campaign-context.service';
import { ErrorService, discardSignedInUser } from '../services/error.service';
import { AuthService } from './auth-service';

vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: vi.fn(), startRegistration: vi.fn() }));
vi.mock('../services/api/trpc-refreshlink', () => ({
  silentRefresh: vi.fn(() => Promise.resolve(null)),
  refreshLink:
    () =>
    () =>
    ({ op, next }: any) =>
      next(op),
}));

// KNOWN DEFECT ARCH-1 (REVIEW8.md / REVIEW10.md section 2.2): after sign-out and sign-in as another
// account in the same tab, per-session state from the previous account survives. AuthService only
// resets its own user signal and the area-columns memo. The three paths below all end a session:
//   signOut()           user-initiated, server answered
//   discardSession()    caller already knows the session is gone
//   discardSignedInUser() the hook the 401 handlers call
type Path = 'signOut' | 'discardSession' | 'discardSignedInUser';
const PATHS: Path[] = ['signOut', 'discardSession', 'discardSignedInUser'];

const OLD_EMAIL = {
  id: 'e-old',
  folder_id: 'inbox',
  subject: 'Previous account secret',
  is_favourite: false,
  updated_at: '2026-07-16T00:00:00.000Z',
};
const OLD_CAMPAIGNS = [{ id: 'c-old', name: 'Old Campaign', status: 'active' }];

describe('AuthService session reset (ARCH-1)', () => {
  let auth: AuthService;
  let emailState: EmailStateStore;
  let folders: EmailFoldersStore;
  let settings: SettingsService;
  let campaigns: CampaignContextService;
  let areaColumns: AreaColumnsService;
  let invalidateSpy: ReturnType<typeof vi.spyOn>;
  let signOutMutate: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    signOutMutate = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        AuthService,
        { provide: AlertService, useValue: { showWarn: vi.fn(), showError: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { choose: vi.fn() } },
        { provide: ErrorService, useValue: { handle: vi.fn() } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/' } },
        {
          provide: TokenService,
          useValue: {
            getAuthToken: vi.fn(),
            clearAll: vi.fn(),
            markSignOutPending: vi.fn(),
            clearSignOutPending: vi.fn(),
            isSignOutPending: vi.fn(() => false),
          },
        },
        {
          provide: EmailsService,
          useValue: { getFolders: vi.fn().mockResolvedValue([{ id: 'inbox', name: 'Old Inbox' }]) },
        },
      ],
    });

    auth = TestBed.inject(AuthService);
    (auth as any).api = { auth: { signOut: { mutate: signOutMutate } } };
    emailState = TestBed.inject(EmailStateStore);
    folders = TestBed.inject(EmailFoldersStore);
    settings = TestBed.inject(SettingsService);
    campaigns = TestBed.inject(CampaignContextService);
    areaColumns = TestBed.inject(AreaColumnsService);
    invalidateSpy = vi.spyOn(areaColumns, 'invalidate');

    (auth as any).user.set({ id: 'u-old', email: 'old@example.com' });
    emailState.setEmailsForFolder('inbox', [OLD_EMAIL] as any, false);
    emailState.activeFolderId.set('inbox');
    await folders.loadAllFolders();
    (settings as any).api = {
      settings: { getSnapshot: { query: vi.fn().mockResolvedValue({ 'org.name': 'Old Co' }) } },
    };
    await settings.load(true);
    (campaigns as any).api = {
      campaigns: {
        getContext: { query: vi.fn().mockResolvedValue({ campaigns: OLD_CAMPAIGNS, active_campaign_id: 'c-old' }) },
      },
    };
    await campaigns.refresh();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function endSession(path: Path): Promise<void> {
    if (path === 'signOut') {
      await expect(auth.signOut()).resolves.toEqual({ status: 'signed-out' });
      expect(signOutMutate).toHaveBeenCalledTimes(1);
    } else if (path === 'discardSession') {
      auth.discardSession();
    } else {
      discardSignedInUser();
    }
  }

  it('control: the fixtures hold the old account data before the session ends', () => {
    expect(auth.getUser()?.id).toBe('u-old');
    expect(emailState.emailsById()['e-old']).toBeDefined();
    expect(folders.allFolders().length).toBe(1);
    expect(settings.getValue('org.name')).toBe('Old Co');
    expect(campaigns.campaigns().length).toBe(1);
    expect(campaigns.activeCampaignId()).toBe('c-old');
  });

  describe.each(PATHS)('control via %s: what is reset today', (path) => {
    it('clears the user signal and the area-columns memo', async () => {
      await endSession(path);

      expect(auth.getUser()).toBeNull();
      expect(invalidateSpy).toHaveBeenCalled();
    });
  });

  describe.each(PATHS)('after %s', (path) => {
    // KNOWN DEFECT ARCH-1 (REVIEW8.md / REVIEW10.md) — inbox/email store survives sign-out. Asserts the
    // correct behaviour; expected to fail until fixed. When this starts failing because the code now
    // passes, change it.fails to it.
    it.fails('resets the email state store (emails, folder lists, selected folder)', async () => {
      await endSession(path);

      expect(emailState.emailsById()).toEqual({});
      expect(emailState.emailIdsByFolderId()).toEqual({});
      expect(emailState.activeFolderId()).toBeNull();
    });

    // KNOWN DEFECT ARCH-1 (REVIEW8.md / REVIEW10.md) — email folder list survives sign-out. Asserts the
    // correct behaviour; expected to fail until fixed. When this starts failing because the code now
    // passes, change it.fails to it.
    it.fails('resets the email folders store', async () => {
      await endSession(path);

      expect(folders.allFolders()).toEqual([]);
    });

    // KNOWN DEFECT ARCH-1 (REVIEW8.md / REVIEW10.md) — tenant settings survive sign-out. Asserts the
    // correct behaviour; expected to fail until fixed. When this starts failing because the code now
    // passes, change it.fails to it.
    it.fails('resets the settings snapshot', async () => {
      await endSession(path);

      expect(settings.snapshotSignal()).toEqual({});
    });

    // KNOWN DEFECT ARCH-1 (REVIEW8.md / REVIEW10.md) — campaign list and selected campaign survive
    // sign-out. Asserts the correct behaviour; expected to fail until fixed. When this starts failing
    // because the code now passes, change it.fails to it.
    it.fails('resets the campaign list, the selected campaign and the loaded flag', async () => {
      await endSession(path);

      expect(campaigns.campaigns()).toEqual([]);
      expect(campaigns.activeCampaignId()).toBeNull();
      expect(campaigns.loaded()).toBe(false);
    });
  });
});
