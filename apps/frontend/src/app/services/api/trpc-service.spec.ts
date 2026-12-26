import { TestBed } from '@angular/core/testing';
import { Injectable } from '@angular/core';
import { TRPCService } from './trpc-service';
import { ErrorService } from '../error.service';
import { TokenService } from './token-service';
import { SERVER_UNREACHABLE_MESSAGE, WRITE_UNCONFIRMED_MESSAGE } from './user-message';
import { Router } from '@angular/router';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Concrete subclass since TRPCService takes a generic type T.
@Injectable()
class TestTRPCService extends TRPCService<'persons'> {}

describe('TRPCService', () => {
  let service: TestTRPCService;
  let mockErrorSvc: any;
  let mockTokenSvc: any;
  let mockRouter: any;

  beforeEach(() => {
    mockErrorSvc = {
      handle: vi.fn(),
    };

    mockTokenSvc = {
      getAuthToken: vi.fn().mockReturnValue('test-token'),
    };

    mockRouter = {
      navigate: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        TestTRPCService,
        { provide: ErrorService, useValue: mockErrorSvc },
        { provide: TokenService, useValue: mockTokenSvc },
        { provide: Router, useValue: mockRouter },
      ],
    });

    service = TestBed.inject(TestTRPCService);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('abort()', () => {
    it('should call abort on the current AbortController and create a new one', () => {
      const initialAc = service['ac'];
      const abortSpy = vi.spyOn(initialAc, 'abort');

      service.abort();

      expect(abortSpy).toHaveBeenCalled();
      expect(service['ac']).not.toBe(initialAc);
    });
  });

  describe('a request that gets no reply', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 }));
      mockTokenSvc.getAuthToken.mockReturnValue(`header.${payload}.signature`);
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as any;
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    /** The page sees the rejection; the app-wide toast is given the same error. */
    async function bothMessages(request: Promise<unknown>): Promise<unknown[]> {
      const err: unknown = await request.then(
        () => null,
        (e: unknown) => e,
      );
      expect(mockErrorSvc.handle).toHaveBeenCalledTimes(1);
      return [(err as Error).message, mockErrorSvc.handle.mock.calls[0][0].message];
    }

    it('says the server can’t be reached when only reading', async () => {
      const messages = await bothMessages((service['api'] as any).settings.getSnapshot.query());
      expect(messages).toEqual([SERVER_UNREACHABLE_MESSAGE, SERVER_UNREACHABLE_MESSAGE]);
    });

    it('says the change is unconfirmed when writing', async () => {
      const messages = await bothMessages((service['api'] as any).settings.upsert.mutate({ entries: [] }));
      expect(messages).toEqual([WRITE_UNCONFIRMED_MESSAGE, WRITE_UNCONFIRMED_MESSAGE]);
    });

    it('does not ask someone signing in to check for a change', async () => {
      const messages = await bothMessages((service['api'] as any).auth.signIn.mutate({}));
      expect(messages).toEqual([SERVER_UNREACHABLE_MESSAGE, SERVER_UNREACHABLE_MESSAGE]);
    });
  });

  describe('a request that the server answers with an error', () => {
    const originalFetch = globalThis.fetch;
    const REQUEST_ID = '3F2A9C1B7D4E';

    /** The body the backend sends for a failed procedure (superjson, no batching). */
    function answerWith(httpStatus: number, code: string, message: string, more: object = {}): void {
      const data = { code, httpStatus, requestId: REQUEST_ID, ...more };
      const body = { error: { json: { message, code: -32603, data } } };
      globalThis.fetch = vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(
            new Response(JSON.stringify(body), { status: httpStatus, headers: { 'content-type': 'application/json' } }),
          ),
        ) as any;
    }

    beforeEach(() => {
      const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 }));
      mockTokenSvc.getAuthToken.mockReturnValue(`header.${payload}.signature`);
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    async function toastedMessage(request: Promise<unknown>): Promise<unknown> {
      await request.then(
        () => null,
        (e: unknown) => e,
      );
      expect(mockErrorSvc.handle).toHaveBeenCalledTimes(1);
      return mockErrorSvc.handle.mock.calls[0][0].message;
    }

    it('adds the request’s reference to an unexpected server error', async () => {
      answerWith(500, 'INTERNAL_SERVER_ERROR', 'Something went wrong, please try again');
      const message = await toastedMessage((service['api'] as any).settings.getSnapshot.query());
      expect(message).toBe(`Something went wrong, please try again. Reference: ${REQUEST_ID}`);
    });

    it.each([
      ['the server’s reason', { validationMessage: 'Invalid email address' }, 'Invalid email address'],
      ['a general sentence without one', {}, 'Check the information you entered and try again.'],
    ])('gives %s when a value was refused', async (_what, more, expected) => {
      answerWith(400, 'BAD_REQUEST', '[{"code":"invalid_format"}]', { isZodError: true, ...more });
      expect(await toastedMessage((service['api'] as any).settings.getSnapshot.query())).toBe(expected);
    });

    it('leaves the message of a refused request as the server wrote it', async () => {
      answerWith(403, 'FORBIDDEN', 'Only admins or owners can perform this action.');
      const message = await toastedMessage((service['api'] as any).settings.getSnapshot.query());
      expect(message).toBe('Only admins or owners can perform this action.');
    });
  });
});
