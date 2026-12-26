import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { EmailsService, draftIdOfSendError, readSendResponse } from './emails-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ErrorService } from '../../../services/error.service';
import { TokenService } from '../../../services/api/token-service';

describe('EmailsService', () => {
  let service: EmailsService;
  let mockApi: any;

  const mockEmail = {
    id: '1',
    folder_id: 'folder1',
    from_email: 'test@example.com',
    to_email: 'recipient@example.com',
    subject: 'Test Email',
    preview: 'Test preview',
    is_favourite: false,
    assigned_to: null,
    updated_at: '2023-01-01T00:00:00.000Z',
  };

  const mockFolder = {
    id: 'folder1',
    name: 'Inbox',
    icon: 'inbox',
    color: '#000000',
  };

  const mockEmailBody = {
    id: '1',
    email_id: '1',
    body_html: '<p>Test email body</p>',
    body_text: 'Test email body',
  };

  beforeEach(() => {
    mockApi = {
      emails: {
        getEmails: { query: vi.fn() },
        getFolders: { query: vi.fn() },
        getFoldersWithCounts: { query: vi.fn() },
        countAssignedOpen: { query: vi.fn() },
        getById: { query: vi.fn() },
        add: { mutate: vi.fn() },
        update: { mutate: vi.fn() },
        delete: { mutate: vi.fn() },
        setFavourite: { mutate: vi.fn() },
        setStatus: { mutate: vi.fn() },
        assign: { mutate: vi.fn() },
        getEmailBody: { query: vi.fn() },
        getEmailHeader: { query: vi.fn() },
        getEmailWithHeaders: { query: vi.fn() },
        deleteMany: { mutate: vi.fn() },
        addComment: { mutate: vi.fn() },
        deleteComment: { mutate: vi.fn() },
        getDraft: { query: vi.fn() },
        deleteDraft: { mutate: vi.fn() },
        getAllAttachments: { query: vi.fn() },
        getAttachmentsByEmailId: { query: vi.fn() },
        hasAttachment: { query: vi.fn() },
        hasAttachmentByEmailIds: { query: vi.fn() },
        restoreFromTrash: { mutate: vi.fn() },
        moveToFolder: { mutate: vi.fn() },
        setEmailReadStatus: { mutate: vi.fn() },
      },
      msSync: {
        syncNow: { mutate: vi.fn() },
        getConnectionStatus: { query: vi.fn() },
      },
      googleSync: {
        syncNow: { mutate: vi.fn() },
        getConnectionStatus: { query: vi.fn() },
      },
    };

    // Create a bare instance without invoking Angular inject()s
    service = Object.create(EmailsService.prototype) as EmailsService;
    (service as any).api = mockApi;
    (service as any).ac = new AbortController();
    // §15 — the Inbox is campaign-scoped; stub the context the service reads.
    (service as any).campaignContext = {
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      activeCampaignId: () => 'camp-1',
    };
  });

  // REVIEW12, F3:INB-2: the server moves an email to Trash unless it is told to delete it for good.
  it('tells the server to delete for good only when asked to', async () => {
    mockApi.emails.delete.mutate.mockResolvedValue(true);
    await service.delete('1', false);
    expect(mockApi.emails.delete.mutate).toHaveBeenLastCalledWith('1', expect.anything());
    await service.delete('1', true);
    expect(mockApi.emails.delete.mutate).toHaveBeenLastCalledWith({ id: '1', permanent: true }, expect.anything());
  });

  describe('Initialization', () => {
    it('should be created', () => {
      expect(service).toBeTruthy();
    });
  });

  describe('Email Operations', () => {
    it('should get emails for a folder', async () => {
      const mockEmails = [mockEmail];
      mockApi.emails.getEmails.query.mockResolvedValue(mockEmails);

      const result = await service.getEmails('folder1');

      expect(mockApi.emails.getEmails.query).toHaveBeenCalledWith({ campaignId: 'camp-1', folderId: 'folder1' });
      expect(result).toEqual(mockEmails);
    });

    it('should forward limit and offset for paging', async () => {
      mockApi.emails.getEmails.query.mockResolvedValue([]);

      await service.getEmails('folder1', 25, 50);

      expect(mockApi.emails.getEmails.query).toHaveBeenCalledWith({
        campaignId: 'camp-1',
        folderId: 'folder1',
        limit: 25,
        offset: 50,
      });
    });

    it('should set email as favourite', async () => {
      mockApi.emails.setFavourite.mutate.mockResolvedValue(undefined);

      await service.setFavourite('1', true);

      expect(mockApi.emails.setFavourite.mutate).toHaveBeenCalledWith({
        id: '1',
        favourite: true,
      });
    });

    it('should set email read status', async () => {
      mockApi.emails.setEmailReadStatus.mutate.mockResolvedValue(undefined);

      await service.setEmailReadStatus('1', true);

      expect(mockApi.emails.setEmailReadStatus.mutate).toHaveBeenCalledWith({
        id: '1',
        isRead: true,
      });
    });

    it('should assign email to user', async () => {
      mockApi.emails.assign.mutate.mockResolvedValue(undefined);

      await service.assign('1', 'user123');

      expect(mockApi.emails.assign.mutate).toHaveBeenCalledWith({
        id: '1',
        user_id: 'user123',
      });
    });

    it('should unassign email when userId is null', async () => {
      mockApi.emails.assign.mutate.mockResolvedValue(undefined);

      await service.assign('1', null);

      expect(mockApi.emails.assign.mutate).toHaveBeenCalledWith({
        id: '1',
        user_id: null,
      });
    });

    it('should get email with headers', async () => {
      const mockResponse = {
        body: { body_html: '<p>Test body</p>' },
        header: {
          email: {
            to_list: [{ name: 'John Doe', email: 'john@example.com', pos: 0 }],
            cc_list: [],
            bcc_list: [],
          },
          comments: [],
        },
      };
      mockApi.emails.getEmailWithHeaders.query.mockResolvedValue(mockResponse);

      const result = await service.getEmailWithHeaders('1');

      expect(mockApi.emails.getEmailWithHeaders.query).toHaveBeenCalledWith('1');
      expect(result).toEqual(mockResponse);
    });
  });

  describe('Folder Operations', () => {
    it('should get all folders', async () => {
      const mockFolders = [mockFolder];
      mockApi.emails.getFolders.query.mockResolvedValue(mockFolders);

      const result = await service.getFolders();

      expect(mockApi.emails.getFolders.query).toHaveBeenCalled();
      expect(result).toEqual(mockFolders);
    });
  });

  describe('Email Body Operations', () => {
    it('should get email body by id', async () => {
      mockApi.emails.getEmailBody.query.mockResolvedValue(mockEmailBody);

      const result = await service.getEmailBody('1');

      expect(mockApi.emails.getEmailBody.query).toHaveBeenCalledWith('1');
      expect(result).toEqual(mockEmailBody);
    });

    it('should handle missing email body', async () => {
      mockApi.emails.getEmailBody.query.mockResolvedValue(null);

      const result = await service.getEmailBody('1');

      expect(result).toBeNull();
    });
  });

  describe('Comment Operations', () => {
    it('should add comment to email', async () => {
      const mockComment = {
        id: '1',
        email_id: '1',
        author_id: 'user123',
        comment: 'Test comment',
        created_at: new Date(),
      };
      mockApi.emails.addComment.mutate.mockResolvedValue(mockComment);

      const result = await service.addComment('1', 'user123', 'Test comment');

      expect(mockApi.emails.addComment.mutate).toHaveBeenCalledWith({
        id: '1',
        author_id: 'user123',
        comment: 'Test comment',
      });
      expect(result).toEqual(mockComment);
    });
  });

  describe('Sync Operations', () => {
    it('should trigger email sync when MS is connected', async () => {
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: true });
      mockApi.msSync.syncNow.mutate.mockResolvedValue({ inserted: 0, queued: true });
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({ connected: false });

      const result = await service.syncEmails();

      expect(mockApi.msSync.syncNow.mutate).toHaveBeenCalled();
      expect(result).toEqual({ failedProviders: [], needsReconnect: false });
    });

    it('should trigger email sync when Google is connected', async () => {
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: false });
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({ connected: true });
      mockApi.googleSync.syncNow.mutate.mockResolvedValue({ inserted: 0, queued: true });

      const result = await service.syncEmails();

      expect(mockApi.googleSync.syncNow.mutate).toHaveBeenCalled();
      expect(result).toEqual({ failedProviders: [], needsReconnect: false });
    });

    it('reports a connected provider whose sync failed instead of returning a success shape', async () => {
      // Regression guard: a failed provider sync used to be caught into console.error and the
      // method returned { inserted: 0 } — the store then showed "Inbox synced. No new emails".
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: true });
      mockApi.msSync.syncNow.mutate.mockRejectedValue(new Error('boom'));
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({ connected: true });
      mockApi.googleSync.syncNow.mutate.mockResolvedValue({ inserted: 0, queued: true });

      const result = await service.syncEmails();

      expect(result).toEqual({ failedProviders: ['Microsoft'], needsReconnect: false });
    });

    it('flags needsReconnect when a provider fails with the backend`s 412 precondition error', async () => {
      const preconditionError = Object.assign(new Error('Token refresh failed.'), {
        data: { httpStatus: 412 },
      });
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: false });
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({ connected: true });
      mockApi.googleSync.syncNow.mutate.mockRejectedValue(preconditionError);

      const result = await service.syncEmails();

      expect(result).toEqual({ failedProviders: ['Google'], needsReconnect: true });
    });

    it('still throws when no provider is connected at all', async () => {
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: false });
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({ connected: false });

      await expect(service.syncEmails()).rejects.toThrow('No email accounts connected');
    });

    it('lists only the mailboxes that must be reconnected, and ignores a status it cannot read', async () => {
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({
        connected: true,
        needsReconnect: true,
        googleEmail: 'office@example.com',
      });
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: true, needsReconnect: false });
      expect(await service.getDisconnectedMailboxes('7')).toEqual([
        { provider: 'Google', address: 'office@example.com' },
      ]);

      mockApi.googleSync.getConnectionStatus.query.mockRejectedValue(new Error('down'));
      expect(await service.getDisconnectedMailboxes('7')).toEqual([]);
    });

    // inbox-edge-4
    it('reads the sync state of each connected mailbox without a global error message', async () => {
      mockApi.googleSync.getConnectionStatus.query.mockResolvedValue({
        connected: true,
        syncing: false,
        lastSyncError: 'Google refused',
        needsReconnect: false,
      });
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: false, syncing: false });

      expect(await service.getMailboxSyncStates()).toEqual([
        { provider: 'Google', syncing: false, failed: true, needsReconnect: false },
      ]);
      expect(mockApi.googleSync.getConnectionStatus.query).toHaveBeenCalledWith(
        { campaignId: 'camp-1' },
        { context: { skipErrorHandler: true } },
      );
    });

    it('gives no sync state at all when one mailbox cannot be read', async () => {
      mockApi.googleSync.getConnectionStatus.query.mockRejectedValue(new Error('down'));
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue({ connected: true, syncing: false });
      expect(await service.getMailboxSyncStates()).toBeNull();
    });

    it('should query connection status', async () => {
      const mockStatus = { connected: true, msEmail: 'test@example.com', syncedAt: null };
      mockApi.msSync.getConnectionStatus.query.mockResolvedValue(mockStatus);

      const result = await service.getConnectionStatus();

      expect(mockApi.msSync.getConnectionStatus.query).toHaveBeenCalledWith({ campaignId: 'camp-1' });
      expect(result).toEqual(mockStatus);
    });
  });

  describe('Error Handling', () => {
    it('should handle API errors gracefully', async () => {
      const error = new Error('API Error');
      mockApi.emails.getEmails.query.mockRejectedValue(error);

      await expect(service.getEmails('folder1')).rejects.toThrow('API Error');
    });

    it('should handle network errors in favourite toggle', async () => {
      const error = new Error('Network Error');
      mockApi.emails.setFavourite.mutate.mockRejectedValue(error);

      await expect(service.setFavourite('1', true)).rejects.toThrow('Network Error');
    });
  });

  // REVIEW10 NET-7: the sidebar Inbox badge count is a background request made on app load. It
  // must never reach the global error message, whatever the failure.
  describe('Sidebar Inbox badge count', () => {
    it('asks for the active campaign and opts out of the global error handler', async () => {
      mockApi.emails.countAssignedOpen.query.mockResolvedValue(3);

      const result = await service.countAssignedOpen();

      expect(mockApi.emails.countAssignedOpen.query).toHaveBeenCalledWith(
        { campaignId: 'camp-1' },
        { context: { skipErrorHandler: true } },
      );
      expect(result).toBe(3);
    });
  });
});

/**
 * REVIEW10 NET-7, through the real tRPC client and its error link, with only `fetch` replaced.
 * The server refuses `emails.countAssignedOpen` with FORBIDDEN (403) on a plan without the shared
 * inbox. That refusal must reject the call without the global error handler running — the handler
 * is what turned it into an error message on every app load. The control is another `emails.*`
 * read refused the same way: it must still reach the handler, which proves the stubbed response is
 * one the error link acts on.
 */
describe('EmailsService: the plan refusal of the sidebar Inbox count is not reported', () => {
  const PLAN_REFUSAL =
    'Shared inbox (mailbox sync) requires the Grassroots plan or higher. Upgrade on the Billing page to unlock it.';
  const originalFetch = globalThis.fetch;
  let handle: ReturnType<typeof vi.fn>;
  let real: EmailsService;

  function forbiddenResponse(path: string): Response {
    const body = {
      error: { json: { message: PLAN_REFUSAL, code: -32003, data: { code: 'FORBIDDEN', httpStatus: 403, path } } },
    };
    return new Response(JSON.stringify(body), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  beforeEach(() => {
    handle = vi.fn();
    // The dev-only tRPC logger link prints every failed call; keep that out of the test output.
    vi.spyOn(console, 'log').mockImplementation((): void => undefined);
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    globalThis.fetch = vi.fn().mockImplementation((input: unknown) => {
      const path = String(input).includes('countAssignedOpen') ? 'emails.countAssignedOpen' : 'emails.getFolders';
      return Promise.resolve(forbiddenResponse(path));
    }) as any;

    TestBed.configureTestingModule({
      providers: [
        EmailsService,
        { provide: ErrorService, useValue: { handle, leaveToCaller: vi.fn(), redirectToSignIn: vi.fn() } },
        { provide: TokenService, useValue: { getAuthToken: () => null } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/dashboard' } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: vi.fn().mockResolvedValue(undefined), activeCampaignId: () => 'camp-1' },
        },
      ],
    });
    real = TestBed.inject(EmailsService);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('rejects the count call without running the global error handler', async () => {
    await expect(real.countAssignedOpen()).rejects.toThrow(PLAN_REFUSAL);

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(handle).not.toHaveBeenCalled();
  });

  it('control: the same refusal on another inbox read does reach the global error handler', async () => {
    await expect(real.getFolders()).rejects.toThrow(PLAN_REFUSAL);

    expect(handle).toHaveBeenCalledTimes(1);
  });
});

describe('EmailsService.sendEmail', () => {
  let service: EmailsService;
  let sent: FormData | undefined;

  beforeEach(() => {
    service = Object.create(EmailsService.prototype) as EmailsService;
    (service as any).campaignContext = {
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      activeCampaignId: () => 'camp-1',
    };
    (service as any).tokenService = { getAuthToken: () => null };
    sent = undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      sent = init?.body as FormData;
      return Promise.resolve(Response.json({ status: 'success', data: { id: '7' } }));
    });
  });

  afterEach(() => vi.restoreAllMocks());

  const base = { to: ['ada@example.org'], cc: [], bcc: [], subject: 'Re: Hi', html: '<p>x</p>', attachments: [] };

  it('names the replied-to email and the reply-all flag', async () => {
    await service.sendEmail({ ...base, inReplyToEmailId: '42', replyAll: true });
    expect(sent?.get('inReplyToEmailId')).toBe('42');
    expect(sent?.get('replyAll')).toBe('true');
  });

  it('leaves both out of a new email', async () => {
    await service.sendEmail(base);
    expect(sent?.has('inReplyToEmailId')).toBe(false);
    expect(sent?.has('replyAll')).toBe(false);
  });
});

// inbox-edge-6: a draft with pasted pictures is over the tRPC body limit, so it goes to a REST route.
describe('EmailsService.saveDraft', () => {
  let service: EmailsService;
  let token: string | null;
  let renew: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const draft = { to: ['ada@example.org'], cc: [], bcc: [], subject: 'Hi', html: '<p>x</p>', answering: null };
  const saved = () => Response.json({ status: 'success', data: { id: '12' } });
  const formOf = (call: number) => (fetchSpy.mock.calls[call]?.[1] as RequestInit).body as FormData;

  beforeEach(() => {
    token = 'old';
    renew = vi.fn(async () => {
      token = 'new';
    });
    service = Object.create(EmailsService.prototype) as EmailsService;
    (service as any).campaignContext = {
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      activeCampaignId: () => 'camp-1',
    };
    (service as any).tokenService = { getAuthToken: () => token };
    (service as any).api = { emails: { getFolders: { query: renew } } };
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(saved()));
  });

  afterEach(() => vi.restoreAllMocks());

  it('posts the draft to its own route and returns its id', async () => {
    const link = { emailId: '42', kind: 'reply' as const };
    await expect(service.saveDraft({ ...draft, id: '12', answering: link })).resolves.toEqual({ id: '12' });

    expect(String(fetchSpy.mock.calls[0]?.[0])).toMatch(/\/api\/emails\/drafts$/);
    expect(Object.fromEntries(formOf(0).entries())).toEqual({
      campaignId: 'camp-1',
      id: '12',
      to: '["ada@example.org"]',
      cc: '[]',
      bcc: '[]',
      subject: 'Hi',
      html: '<p>x</p>',
      answering: JSON.stringify(link),
    });
  });

  it('leaves the id out of a new draft, and clears the answered email with null', async () => {
    await service.saveDraft(draft);
    expect(formOf(0).has('id')).toBe(false);
    expect(formOf(0).get('answering')).toBe('null');
  });

  it('renews the sign-in once when the server refuses the token', async () => {
    token = null;
    fetchSpy.mockImplementationOnce(() => Promise.resolve(Response.json({ error: 'Unauthorized' }, { status: 401 })));
    await expect(service.saveDraft(draft)).resolves.toEqual({ id: '12' });
    expect(renew).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[1]?.[1] as RequestInit).headers).toEqual({ Authorization: 'Bearer new' });
  });

  it.each([
    ['a refusal by the route', { status: 'error', code: 'X', message: 'The message is over the 10 MB limit.' }, 413],
    ['a failed check', { status: 'fail', data: { code: 'X', message: 'The message is over the 10 MB limit.' } }, 400],
    ['a plain error body', { error: 'The message is over the 10 MB limit.' }, 403],
  ])('rejects with the server text for %s', async (_what, body, status) => {
    fetchSpy.mockImplementation(() => Promise.resolve(Response.json(body, { status })));
    const error: unknown = await service.saveDraft(draft).catch((e: unknown) => e);
    // A plain Error: getUserErrorMessage shows the text of no other kind.
    expect((error as Error).constructor).toBe(Error);
    expect((error as Error).message).toBe('The message is over the 10 MB limit.');
  });

  it.each([413, 502])('says that the draft was not saved when a proxy answers %i', async (status) => {
    fetchSpy.mockImplementation(() => Promise.resolve(new Response('<html></html>', { status })));
    await expect(service.saveDraft(draft)).rejects.toThrow(/^The draft was not saved/);
  });
});

describe('readSendResponse', () => {
  const json = (body: unknown, status: number): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('returns the sent email', async () => {
    await expect(readSendResponse(json({ status: 'success', data: { id: '7' } }, 200))).resolves.toEqual({ id: '7' });
  });

  it('turns a proxy page (413, 502) into a readable message instead of a JSON parse error', async () => {
    await expect(readSendResponse(new Response('<html>Too large</html>', { status: 413 }))).rejects.toThrow(
      /attachments are too large/,
    );
    await expect(readSendResponse(new Response('<html>Bad gateway</html>', { status: 502 }))).rejects.toThrow(
      /server did not respond properly/,
    );
  });

  it('uses the route message and carries the draft that kept the text', async () => {
    const res = json(
      { status: 'error', message: 'Not sent. The message was saved to Drafts.', data: { draftId: '12' } },
      400,
    );
    const error: unknown = await readSendResponse(res).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Not sent. The message was saved to Drafts.');
    expect(draftIdOfSendError(error)).toBe('12');
  });

  it('reads a plain { error } body', async () => {
    await expect(readSendResponse(json({ error: 'Shared inbox requires Grassroots' }, 403))).rejects.toThrow(
      'Shared inbox requires Grassroots',
    );
  });
});
