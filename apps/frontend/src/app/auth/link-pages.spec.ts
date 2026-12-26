import { signal } from '@angular/core';
import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from './auth-service';
import { CancelDeletionPage } from './cancel-deletion-page/cancel-deletion-page';
import { ConfirmSubscriptionPage } from './confirm-subscription-page/confirm-subscription-page';
import { ConfirmSubscriptionService } from './confirm-subscription-page/confirm-subscription-service';
import { VerifyEmailPage } from './verify-email-page/verify-email-page';

/**
 * Pages opened from an emailed link. A server fault or a lost connection says nothing about the link,
 * so the page offers to try again; only a refusal by the server may call the link invalid.
 */
const open = vi.fn();
const PAGES: [string, Type<unknown>][] = [
  ['verify email', VerifyEmailPage],
  ['confirm subscription', ConfirmSubscriptionPage],
  ['cancel workspace deletion', CancelDeletionPage],
];
const refusal = (code: string, message: string) => Object.assign(new TRPCClientError(message), { data: { code } });

async function show(page: Type<unknown>) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => 'link-code' } } } },
      { provide: ConfirmSubscriptionService, useValue: { confirmSubscription: open } },
      {
        provide: AuthService,
        useValue: {
          verifyEmail: open,
          getUserSignal: () => signal(null),
          getUser: () => null,
          getCurrentUser: () => Promise.resolve(null),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(page);
  if (page === CancelDeletionPage) {
    Reflect.set(fixture.componentInstance as object, 'api', {
      auth: { cancelTenantDeletionByToken: { mutate: open } },
    });
  }
  const settle = async (): Promise<string> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return host.textContent ?? '';
  };
  const host: HTMLElement = fixture.nativeElement;
  return { host, settle, text: await settle() };
}

const retryButton = (host: HTMLElement) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Try again'));

describe.each(PAGES)('%s page', (_name, page) => {
  afterEach(() => open.mockReset());

  it.each([
    ['a server fault', refusal('INTERNAL_SERVER_ERROR', 'relation "authusers" does not exist')],
    ['no connection', new TRPCClientError('Failed to fetch')],
  ])('offers to try the same link again after %s', async (_case, error) => {
    open.mockRejectedValueOnce(error);
    open.mockResolvedValue({ success: true });
    const { host, settle, text } = await show(page);
    expect(text).toContain('Something went wrong');
    expect(text).not.toMatch(/relation|Failed to fetch|invalid/);
    retryButton(host)?.click();
    await settle();
    expect(open).toHaveBeenCalledTimes(2);
    expect(retryButton(host)).toBeUndefined();
  });

  it('shows why the server refused the link, and no button to try again', async () => {
    open.mockRejectedValue(refusal('BAD_REQUEST', 'This link is invalid or has expired.'));
    const { host, text } = await show(page);
    expect(text).toContain('This link is invalid or has expired.');
    expect(retryButton(host)).toBeUndefined();
  });
});

describe('confirm subscription page', () => {
  it('names the organization whose emails were confirmed', async () => {
    open.mockResolvedValue({ success: true, orgName: 'Riverton for All' });
    const { text } = await show(ConfirmSubscriptionPage);
    expect(text).toContain('Subscription confirmed');
    expect(text).toContain('You will now receive emails from Riverton for All.');
    open.mockReset();
  });
});
