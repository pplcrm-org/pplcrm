import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from './auth-service';
import { CancelDeletionPage } from './cancel-deletion-page/cancel-deletion-page';
import { ResumeAccountPage } from './resume-account-page/resume-account-page';

const PAGES: [string, Type<unknown>, RegExp, string][] = [
  ['scheduled for deletion', CancelDeletionPage, /Cancel Deletion/, 'can cancel the deletion'],
  ['paused', ResumeAccountPage, /Reactivate account/, 'can reactivate the account'],
];

/** Where somebody lands who signs in to a workspace that is paused or about to be deleted. */
describe.each(PAGES)('the page of a workspace that is %s', (_state, page, label, refusal) => {
  function show(role: string) {
    const change = vi.fn();
    const auth = {
      getUserSignal: () =>
        signal({
          role,
          tenant_deletion_scheduled_at: '2027-01-01T00:00:00Z',
          tenant_paused_at: '2027-01-01T00:00:00Z',
        }),
      getUser: () => null,
      getCurrentUser: vi.fn().mockResolvedValue(null),
      signOut: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
        { provide: AuthService, useValue: auth },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(page);
    Reflect.set(fixture.componentInstance as object, 'api', {
      auth: { cancelTenantDeletion: { mutate: change }, resumeTenant: { mutate: change } },
    });
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const button = () => [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? ''));
    const settle = async (): Promise<void> => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { change, auth, navigate, host, button, settle };
  }

  it.each(['admin', 'owner'])('lets an %s bring the workspace back, with one request', async (role) => {
    const { change, auth, navigate, host, button, settle } = show(role);
    let finish: () => void = () => undefined;
    change.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    expect(host.textContent).not.toContain(refusal);

    button()?.click();
    await settle();
    expect(button()?.disabled).toBe(true);
    button()?.click();
    expect(auth.getCurrentUser).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['/']));

    expect(change).toHaveBeenCalledTimes(1);
    // The guard of the pages reads the user, so the new state has to be known before they open.
    expect(auth.getCurrentUser).toHaveBeenCalledTimes(1);
  });

  it.each(['user', 'viewer'])('tells a %s who can bring it back', (role) => {
    const { host, button } = show(role);
    expect(button()).toBeUndefined();
    expect(host.textContent).toContain(refusal);
  });

  it('stays, says why and can be tried again when the request fails', async () => {
    const { change, navigate, host, button, settle } = show('owner');
    change.mockRejectedValue(new TRPCClientError('Failed to fetch'));
    button()?.click();
    await settle();

    expect(host.querySelector('.text-error.font-medium')?.textContent?.trim()).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(button()?.disabled).toBe(false);
  });
});
