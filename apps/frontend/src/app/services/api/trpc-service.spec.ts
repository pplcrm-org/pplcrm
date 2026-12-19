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

  it('should be created', () => {
    expect(service).toBeTruthy();
    expect(service['api']).toBeDefined();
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
});
