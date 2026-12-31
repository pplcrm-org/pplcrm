import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { UserAdminService } from '../services/useradmin-service';
import { AuthService } from '@frontend/auth/auth-service';
import { ReauthService } from '@frontend/auth/reauth/reauth.service';
import { UserViewComponent } from './user-view';

const STATS = {
  emails_assigned: { total: 5, open: 2, closed: 3 },
  contacts_added: { total: 10, last_created_at: new Date('2026-05-19T20:00:00Z') },
  files_imported: { count: 1, total_rows: 50, last_activity_at: new Date('2026-05-19T20:00:00Z') },
  files_exported: { count: 2, total_rows: 100, last_activity_at: new Date('2026-05-19T20:00:00Z') },
};

function userDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-123',
    email: 'john@example.com',
    first_name: 'John',
    last_name: 'Doe',
    role: 'user',
    verified: true,
    two_factor_enabled: false,
    deletion_scheduled_at: null,
    deactivated_at: null,
    created_at: new Date('2026-06-25T12:00:00Z'),
    updated_at: new Date('2026-07-04T12:00:00Z'),
    stats: STATS,
    ...overrides,
  };
}

describe('UserViewComponent (merged view + edit)', () => {
  let component: UserViewComponent;
  let fixture: ComponentFixture<UserViewComponent>;
  let mockUsersSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockDialogSvc: any;
  let mockAuthSvc: any;

  async function setup(detail = userDetail(), currentUser = { id: 'current-user-id', role: 'owner' }) {
    // Some tests re-run setup with a different user/viewer; the module must be reset first.
    TestBed.resetTestingModule();
    mockUsersSvc = {
      getById: vi.fn().mockResolvedValue(detail),
      update: vi.fn().mockResolvedValue(detail),
      delete: vi.fn(),
      deactivate: vi.fn().mockResolvedValue({ success: true }),
      reactivate: vi.fn().mockResolvedValue({ success: true }),
      getSeatUsage: vi.fn().mockResolvedValue({ plan: 'movement', seatLimit: 5, seatsUsed: 2, nextSeatCost: null }),
      resendInvite: vi.fn().mockResolvedValue({ success: true }),
      adminTriggerPasswordReset: vi.fn().mockResolvedValue({ success: true }),
      triggerRefresh: vi.fn(),
    };
    mockAlertSvc = { showError: vi.fn(), showInfo: vi.fn(), showSuccess: vi.fn() };
    mockRouter = { navigate: vi.fn() };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    mockAuthSvc = { getUser: vi.fn().mockReturnValue(currentUser) };

    await TestBed.configureTestingModule({
      imports: [UserViewComponent],
      providers: [
        { provide: UserAdminService, useValue: mockUsersSvc },
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: vi.fn().mockReturnValue('user-123') } } } },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        {
          provide: CampaignContextService,
          useValue: {
            campaigns: () => [],
            activeCampaign: () => null,
            activeCampaignId: () => null,
            ensureLoaded: () => Promise.resolve(),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(UserViewComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'user-123');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await setup();
  });

  it('should load the user and seed the identity form', () => {
    expect(component['detail']()?.id).toBe('user-123');
    expect(component['displayName']()).toBe('John Doe');
    expect(component['payload']()).toEqual({ email: 'john@example.com', first_name: 'John', last_name: 'Doe' });
    expect(component['status']()?.label).toBe('Active');
  });

  it('should save identity fields in place and reload', async () => {
    component['payload'].set({ email: 'john@example.com', first_name: 'Johnny', last_name: ' Doe ' });
    await component['save']();
    // John is a verified account that is not the viewer's own, so the email is locked and is
    // left out of the save (see the email-lock tests below).
    expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { first_name: 'Johnny' });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('User updated');
    expect(mockUsersSvc.triggerRefresh).toHaveBeenCalled();
  });

  it('compares the next save with the last one, also when the user cannot be read again after it', async () => {
    mockUsersSvc.getById.mockRejectedValue(new Error('offline'));
    component['payload'].set({ email: 'john@example.com', first_name: 'Johnny', last_name: '' });
    await component['save']();
    expect(mockUsersSvc.update).toHaveBeenLastCalledWith('user-123', { first_name: 'Johnny', last_name: null });

    component['payload'].set({ email: 'john@example.com', first_name: 'John', last_name: '' });
    await component['save']();
    expect(mockUsersSvc.update).toHaveBeenLastCalledWith('user-123', { first_name: 'John' });
  });

  // F1:ADM-9
  it('keeps text typed while the save is running', async () => {
    const type = (label: string, value: string) => {
      const fields: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('pc-input'));
      const box = fields.find((f) => f.textContent?.includes(label))?.querySelector('input');
      if (!box) throw new Error(`No field "${label}".`);
      box.value = value;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    let answer: () => void = () => undefined;
    mockUsersSvc.update.mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
    mockUsersSvc.getById.mockResolvedValue(userDetail({ first_name: 'Jonathan' }));
    type('First name', 'Jonathan');
    const saving = component['save']();
    fixture.detectChanges();
    type('Last name', 'Doherty');
    answer();
    await saving;

    expect(component['payload']()).toMatchObject({ first_name: 'Jonathan', last_name: 'Doherty' });
    expect(component['unsavedChanges'].dirtyCount()).toBe(1);

    mockUsersSvc.getById.mockResolvedValue(userDetail({ first_name: 'Jonathan', last_name: 'Doherty' }));
    await component['save']();
    expect(mockUsersSvc.update).toHaveBeenLastCalledWith('user-123', { last_name: 'Doherty' });
    expect(component['form']().dirty()).toBe(false);
  });

  // Finding AUTH-1: only the account holder changes a sign-in email; an admin or owner may only
  // correct the address on an invitation that was never accepted, and not an admin's or owner's.
  // The server refuses anything else; the page locks the field and says why.
  describe('email lock', () => {
    const emailInput = (): HTMLInputElement => fixture.nativeElement.querySelector('input[type="email"]');
    // What a screen reader reads with the field, so the reason must be connected to it.
    const emailHint = (): string | undefined =>
      fixture.nativeElement.querySelector(`#${emailInput().getAttribute('aria-describedby')}`)?.textContent?.trim();

    it.each([
      ['an owner', 'owner', 'user'],
      ['an owner', 'owner', 'admin'],
      ['an admin', 'admin', 'viewer'],
      ['an admin', 'admin', 'owner'],
    ])(
      'locks the email of a verified account for %s (viewer role %s, target role %s)',
      async (_l, callerRole, role) => {
        await setup(userDetail({ role }), { id: 'current-user-id', role: callerRole });
        expect(component['emailLock']()).toBe(
          'Only the account holder can change this email address, from their own profile.',
        );
        expect(emailInput().disabled).toBe(true);
        expect(emailHint()).toBe('Only the account holder can change this email address, from their own profile.');
      },
    );

    it('never sends the email when it is locked, even if the payload was altered', async () => {
      component['payload'].set({ email: 'attacker@example.com', first_name: 'Johnny', last_name: 'Doe' });
      await component['save']();
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { first_name: 'Johnny' });
    });

    it.each(['user', 'viewer'])('leaves the email of an invited (unverified) %s editable', async (role) => {
      await setup(userDetail({ role, verified: false }), { id: 'current-user-id', role: 'admin' });
      expect(component['emailLock']()).toBeNull();
      expect(emailInput().disabled).toBe(false);
      expect(emailHint()).toMatch(/^Email is how they sign in/);

      component['payload'].set({ email: 'right@example.com', first_name: 'John', last_name: 'Doe' });
      await component['save']();
      expect(mockDialogSvc.confirm).toHaveBeenCalled();
      expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { email: 'right@example.com' });
      // The new address only gets a verification link; the toast names the step that sends the invitation.
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(
        'Email updated. Use Resend invite to send the invitation to right@example.com',
      );
    });

    it('locks the email of an invited admin and offers the exit: delete and invite again', async () => {
      await setup(userDetail({ role: 'admin', verified: false }), { id: 'current-user-id', role: 'admin' });
      expect(emailInput().disabled).toBe(true);
      expect(emailHint()).toBe(
        "The email on an admin or owner invitation can't be edited. To use another address, delete this user and invite them again.",
      );
    });

    it('does not offer an admin a delete they do not have on an invited owner', async () => {
      await setup(userDetail({ role: 'owner', verified: false }), { id: 'current-user-id', role: 'admin' });
      expect(component['canDelete']()).toBe(false);
      expect(emailHint()).toBe(
        "The email on an owner invitation can't be edited. An owner can delete this user and invite them again.",
      );
    });

    it("locks the email while the holder's own email change is waiting to be verified", async () => {
      await setup(
        userDetail({ role: 'viewer', verified: false, previous_email: 'before@example.com', previous_role: 'owner' }),
        { id: 'current-user-id', role: 'admin' },
      );
      expect(emailInput().disabled).toBe(true);
      expect(emailHint()).toBe(
        'An email change is waiting to be verified. Only the account holder can change or cancel it, from their own profile.',
      );
    });

    it('leaves your own email editable when you open your own user page', async () => {
      await setup(userDetail({ role: 'admin' }), { id: 'user-123', role: 'admin' });
      expect(component['emailLock']()).toBeNull();
      expect(emailInput().disabled).toBe(false);

      component['payload'].set({ email: 'mine@example.com', first_name: 'John', last_name: 'Doe' });
      const saved = component['save']();
      const proof = { method: 'password', password: 'pw' } as const;
      expect(mockUsersSvc.update).not.toHaveBeenCalled();
      await TestBed.inject(ReauthService).request()?.attempt(proof);
      await saved;
      expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { email: 'mine@example.com' }, proof);
    });
  });

  it('should apply a role change instantly without touching the identity form', async () => {
    const select = { value: 'admin' };
    await component['changeRole']({ target: select } as unknown as Event);
    expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { role: 'admin' });
    expect(component['detail']()?.role).toBe('admin');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Role updated. John Doe is now Admin');
    // Only one getById: the initial load. A role change must not clobber in-progress edits.
    expect(mockUsersSvc.getById).toHaveBeenCalledTimes(1);
  });

  it('should lock the role with a reason when viewing yourself', async () => {
    await setup(userDetail(), { id: 'user-123', role: 'owner' });
    expect(component['isSelf']()).toBe(true);
    expect(component['roleLock']()).toBe("You can't change your own role");
    expect(component['canDelete']()).toBe(false);
  });

  it('should offer resend invite for invited users and reactivate for deactivated ones', async () => {
    await setup(userDetail({ verified: false }));
    expect(component['lifecycleStrip']()?.action).toBe('resend');
    await component['resendInvite']();
    expect(mockUsersSvc.resendInvite).toHaveBeenCalledWith('user-123');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Invitation email sent to john@example.com');

    await setup(userDetail({ deactivated_at: new Date('2026-07-02T12:00:00Z') }));
    expect(component['status']()?.label).toBe('Deactivated');
    expect(component['roleLock']()).toBe('Deactivated accounts keep their role');
    expect(component['lifecycleStrip']()?.action).toBe('reactivate');
    await component['reactivateUser']();
    expect(mockUsersSvc.reactivate).toHaveBeenCalledWith('user-123', false);
    expect(component['detail']()?.deactivated_at).toBeNull();
  });

  it('should deactivate behind a confirm and patch state in place', async () => {
    await component['deactivateUser']();
    expect(mockDialogSvc.confirm).toHaveBeenCalled();
    expect(mockUsersSvc.deactivate).toHaveBeenCalledWith('user-123');
    expect(component['detail']()?.deactivated_at).not.toBeNull();
    expect(component['status']()?.label).toBe('Deactivated');
  });

  it('should delete behind a danger confirm and return to the list', async () => {
    mockUsersSvc.delete.mockResolvedValue(true);
    await component['deleteUser']();
    expect(mockDialogSvc.confirm).toHaveBeenCalled();
    expect(mockUsersSvc.delete).toHaveBeenCalledWith('user-123');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('User deleted');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/users']);
  });

  it('should hide destructive actions when an admin views an owner', async () => {
    await setup(userDetail({ role: 'owner' }), { id: 'current-user-id', role: 'admin' });
    expect(component['canDelete']()).toBe(false);
    expect(component['showDeactivateAction']()).toBe(false);
    expect(component['roleLock']()).toBe("Only an owner can change an owner's role");
  });

  // G1-1 and G1-4: this account looked like an invited Viewer, so an admin was offered to delete an owner
  // and to replace the password of a member.
  describe('while the user confirms a new email address', () => {
    const waiting = (previous_role: string) =>
      userDetail({ role: 'viewer', verified: false, previous_email: 'before@example.com', previous_role });

    it('shows an owner as an owner, and offers an admin nothing they may not do', async () => {
      await setup(waiting('owner'), { id: 'current-user-id', role: 'admin' });
      expect(component['roleLabel']()).toBe('Owner');
      expect(component['canDelete']()).toBe(false);
      expect(component['showDeactivateAction']()).toBe(false);
      expect(component['roleLock']()).toBe("Only an owner can change an owner's role");
    });

    it('does not call a member invited, and does not offer to resend an invitation', async () => {
      await setup(waiting('user'), { id: 'current-user-id', role: 'admin' });
      expect(component['status']()?.label).toBe('Confirming new email');
      expect(component['lastActiveLabel']()).toBe('—');
      expect(component['lifecycleStrip']()).toMatchObject({
        text: 'Has not confirmed john@example.com yet. They can only view until they do',
        action: null,
      });
      expect(fixture.nativeElement.textContent).not.toContain('Resend invite');
      expect(component['canDelete']()).toBe(true);
    });

    it('shows and changes the real role', async () => {
      await setup(waiting('user'));
      const select: HTMLSelectElement = fixture.nativeElement.querySelector('#user-role');
      expect(select.value).toBe('user');

      select.value = 'viewer';
      await component['changeRole']({ target: select } as unknown as Event);
      expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { role: 'viewer' });
      expect(component['roleLabel']()).toBe('Viewer');
    });
  });

  // F4:SHR-1: J or K moved on under the open question, and the next user was deleted.
  describe('when the record changes', () => {
    const loadNext = async (load: Promise<unknown>) => {
      mockUsersSvc.getById.mockReturnValueOnce(load);
      fixture.componentRef.setInput('id', 'user-456');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('deletes the user the question was asked about', async () => {
      await fixture.whenStable();
      let answer: (yes: boolean) => void = () => undefined;
      mockDialogSvc.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      mockUsersSvc.delete.mockResolvedValue(true);
      const deleting = component['deleteUser']();
      await loadNext(Promise.resolve({ ...component['detail'](), id: 'user-456' }));
      expect(component['detail']()?.id).toBe('user-456');
      answer(true);
      await deleting;
      expect(mockUsersSvc.delete.mock.calls).toEqual([['user-123']]);
    });

    it('takes the previous user off the screen when the next one cannot be loaded', async () => {
      await fixture.whenStable();
      await loadNext(Promise.reject(new Error('network')));
      expect(component['detail']()).toBeNull();
      await component['deleteUser']();
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockUsersSvc.delete).not.toHaveBeenCalled();
    });

    it('saves names and access changes to the user on screen while the next one loads', async () => {
      mockUsersSvc.getById.mockReturnValueOnce(new Promise(() => undefined));
      fixture.componentRef.setInput('id', 'user-456');
      fixture.detectChanges();
      component['payload'].update((p) => ({ ...p, first_name: 'Johnny' }));
      await component['save']();
      await component['deactivateUser']();
      await component['triggerPasswordReset']();
      expect(mockUsersSvc.update.mock.calls[0][0]).toBe('user-123');
      expect(mockUsersSvc.deactivate.mock.calls).toEqual([['user-123']]);
      expect(mockUsersSvc.adminTriggerPasswordReset.mock.calls).toEqual([['user-123']]);
    });

    // F1:ADM-9: only the user whose save was running keeps the text typed meanwhile.
    it('does not carry text typed during a save over to the next user', async () => {
      let answer: () => void = () => undefined;
      mockUsersSvc.update.mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
      component['payload'].update((p) => ({ ...p, first_name: 'Johnny' }));
      const saving = component['save']();
      component['form'].last_name().value.set('Doherty');
      component['form'].last_name().markAsDirty();
      const next = userDetail({ id: 'user-456', first_name: 'Jane' });
      mockUsersSvc.getById.mockResolvedValue(next);
      fixture.componentRef.setInput('id', 'user-456');
      answer();
      await saving;
      await fixture.whenStable();
      expect(component['payload']()).toMatchObject({ first_name: 'Jane', last_name: 'Doe' });
      expect(component['form']().dirty()).toBe(false);
    });

    // The page has moved on when the answer arrives.
    const JANE = userDetail({ id: 'user-456', first_name: 'Jane', email: 'jane@example.com', role: 'viewer' });
    const slow = () => {
      let resolve: () => void = () => undefined;
      let reject: (e: unknown) => void = () => undefined;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    it('names the user a password link was sent to, not the one now on screen', async () => {
      const request = slow();
      mockUsersSvc.adminTriggerPasswordReset.mockReturnValueOnce(request.promise);
      const sending = component['triggerPasswordReset']();
      await loadNext(Promise.resolve(JANE));
      request.resolve();
      await sending;
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Password reset email sent to john@example.com');
    });

    it('shows neither the refused role nor a failed save of the previous user on the next one', async () => {
      const role = slow();
      const save = slow();
      mockUsersSvc.update.mockReturnValueOnce(role.promise).mockReturnValueOnce(save.promise);
      const control = { value: 'admin' };
      const changing = component['changeRole']({ target: control } as unknown as Event);
      component['payload'].update((p) => ({ ...p, first_name: 'Johnny' }));
      const saving = component['save']();
      await loadNext(Promise.resolve(JANE));
      control.value = 'viewer';
      role.reject(new Error('refused'));
      save.reject(new Error('refused'));
      await Promise.all([changing, saving]);
      expect(component['displayName']()).toBe('Jane Doe');
      expect(control.value).toBe('viewer');
      expect(component['error']()).toBeNull();
    });
  });

  it('says so when Save is pressed and nothing changed, and sends nothing', async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    const save = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Save user'),
    );
    expect(save?.disabled).toBe(false);
    expect(await component['save']()).toBe(true);
    expect(mockUsersSvc.update).not.toHaveBeenCalled();
    expect(mockAlertSvc.showInfo).toHaveBeenCalledWith('There are no changes to save.');
  });

  describe('a refused save, and leaving after a delete', () => {
    const fieldCount = (): number => fixture.nativeElement.querySelectorAll('pc-input input').length;

    function typeFirstName(value: string): void {
      component['form'].first_name().value.set(value);
      component['form'].first_name().markAsDirty();
    }

    // F1:ADM-5
    it('keeps the form and its edits on screen after a refused save', async () => {
      expect(fieldCount()).toBeGreaterThan(0);
      mockUsersSvc.update.mockRejectedValue(new Error('Could not reach the server'));
      typeFirstName('Jonathan');
      expect(await component['save']()).toBe(false);
      fixture.detectChanges();
      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Could not reach the server');
      expect(fieldCount()).toBeGreaterThan(0);
      expect(component['payload']().first_name).toBe('Jonathan');
      expect(component['form']().dirty()).toBe(true);

      mockUsersSvc.update.mockResolvedValue({});
      expect(await component['save']()).toBe(true);
    });

    // F1:ADM-5: the answer that follows a save can fail as well.
    it('keeps the form on screen when the saved user cannot be read again', async () => {
      mockUsersSvc.getById.mockRejectedValue(new Error('Could not reach the server'));
      typeFirstName('Jonathan');
      await component['save']();
      fixture.detectChanges();
      expect(mockUsersSvc.update).toHaveBeenCalledTimes(1);
      expect(fieldCount()).toBeGreaterThan(0);
    });

    /** The questions asked by the route's leave check, which the router runs during `navigate`. */
    async function questionsAfterDelete(): Promise<number> {
      mockUsersSvc.delete.mockResolvedValue(true);
      const choose = vi.fn().mockResolvedValue('discard');
      mockDialogSvc.choose = choose;
      mockRouter.navigate.mockImplementation(() => component.canDeactivate());
      await component['deleteUser']();
      expect(mockUsersSvc.delete).toHaveBeenCalledTimes(1);
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/users']);
      return choose.mock.calls.length;
    }

    // F1:ADM-12
    it('asks nothing about unsaved edits of a user who was just deleted', async () => {
      typeFirstName('Jonathan');
      expect(await questionsAfterDelete()).toBe(0);
    });

    // The deleted user is not the one on screen any more, so these edits belong to someone else.
    it('still asks about edits of another user who came on screen meanwhile', async () => {
      mockUsersSvc.delete.mockImplementation(async () => {
        mockUsersSvc.getById.mockResolvedValue(userDetail({ id: 'user-456', first_name: 'Jane' }));
        fixture.componentRef.setInput('id', 'user-456');
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component['detail']()?.id).toBe('user-456');
        typeFirstName('Janet');
        return true;
      });
      const choose = vi.fn().mockResolvedValue('discard');
      mockDialogSvc.choose = choose;
      mockRouter.navigate.mockImplementation(() => component.canDeactivate());
      await component['deleteUser']();
      expect(choose).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the user cannot be loaded', () => {
    const page = (): string => {
      fixture.detectChanges();
      return fixture.nativeElement.textContent;
    };

    async function openWith(failure: Error): Promise<void> {
      mockUsersSvc.getById.mockRejectedValueOnce(failure);
      fixture.componentRef.setInput('id', 'user-456');
      fixture.detectChanges();
      await fixture.whenStable();
    }

    it('says so and tries again on request, without claiming that the user is gone', async () => {
      await openWith(new Error('offline'));
      expect(page()).toContain('We couldn’t load this user.');
      expect(page()).not.toContain('may have been deleted');
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();

      mockUsersSvc.getById.mockResolvedValue(userDetail({ id: 'user-456', first_name: 'Ada' }));
      const retry = [...fixture.nativeElement.querySelectorAll('button')].find(
        (button: HTMLButtonElement) => button.textContent?.trim() === 'Try again',
      );
      retry.click();
      await fixture.whenStable();
      expect(page()).toContain('Ada Doe');
    });

    it('says that the user may have been deleted when the server has no such user', async () => {
      await openWith(
        new TRPCClientError('We couldn’t find that user.', {
          result: { error: { message: 'We couldn’t find that user.', code: -32004, data: { code: 'NOT_FOUND' } } },
        }),
      );
      expect(page()).toContain('may have been deleted');
      expect(page()).not.toContain('Try again');
    });
  });

  describe('sending a password reset', () => {
    const button = (): HTMLButtonElement =>
      [...fixture.nativeElement.querySelectorAll('button')].find(
        (candidate: HTMLButtonElement) => candidate.textContent?.trim() === 'Send password reset',
      );

    it('is offered for an active user', () => {
      expect(button().disabled).toBe(false);
    });

    it.each([
      ['an owner, to an admin', { role: 'owner' }, 'admin', 'Only an owner can send an owner a password reset'],
      ['a deactivated user', { deactivated_at: new Date() }, 'owner', 'Reactivate this user before you send'],
      ['an invited user', { verified: false }, 'owner', 'Resend the invite instead'],
    ])('is refused with a reason for %s', async (_who, overrides, callerRole, reason) => {
      await setup(userDetail(overrides), { id: 'current-user-id', role: callerRole });
      expect(button().disabled).toBe(true);
      expect(fixture.nativeElement.textContent).toContain(reason);
    });
  });
});
