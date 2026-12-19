import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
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
      resendInvite: vi.fn().mockResolvedValue({ success: true }),
      adminTriggerPasswordReset: vi.fn().mockResolvedValue({ success: true }),
      triggerRefresh: vi.fn(),
    };
    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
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
    expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { first_name: 'Johnny', last_name: 'Doe' });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('User updated');
    expect(mockUsersSvc.triggerRefresh).toHaveBeenCalled();
  });

  // Finding AUTH-1: only the account holder changes a sign-in email; an admin or owner may only
  // correct the address on an invitation that was never accepted, and not an admin's or owner's.
  // The server refuses anything else; the page locks the field and says why.
  describe('email lock', () => {
    const emailInput = (): HTMLInputElement => fixture.nativeElement.querySelector('input[type="email"]');
    const lockReason = (): string | null =>
      fixture.nativeElement.querySelector('#user-email-lock-reason')?.textContent?.trim() ?? null;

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
        expect(lockReason()).toBe('Only the account holder can change this email address, from their own profile.');
      },
    );

    it('never sends the email when it is locked, even if the payload was altered', async () => {
      component['payload'].set({ email: 'attacker@example.com', first_name: 'John', last_name: 'Doe' });
      await component['save']();
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', { first_name: 'John', last_name: 'Doe' });
    });

    it.each(['user', 'viewer'])('leaves the email of an invited (unverified) %s editable', async (role) => {
      await setup(userDetail({ role, verified: false }), { id: 'current-user-id', role: 'admin' });
      expect(component['emailLock']()).toBeNull();
      expect(emailInput().disabled).toBe(false);
      expect(lockReason()).toBeNull();

      component['payload'].set({ email: 'right@example.com', first_name: 'John', last_name: 'Doe' });
      await component['save']();
      expect(mockDialogSvc.confirm).toHaveBeenCalled();
      expect(mockUsersSvc.update).toHaveBeenCalledWith('user-123', {
        email: 'right@example.com',
        first_name: 'John',
        last_name: 'Doe',
      });
      // The new address only gets a verification link; the toast names the step that sends the invitation.
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith(
        'Email updated. Use Resend invite to send the invitation to right@example.com',
      );
    });

    it('locks the email of an invited admin and offers the exit: delete and invite again', async () => {
      await setup(userDetail({ role: 'admin', verified: false }), { id: 'current-user-id', role: 'admin' });
      expect(emailInput().disabled).toBe(true);
      expect(lockReason()).toBe(
        "The email on an admin or owner invitation can't be edited. To use another address, delete this user and invite them again.",
      );
    });

    it('does not offer an admin a delete they do not have on an invited owner', async () => {
      await setup(userDetail({ role: 'owner', verified: false }), { id: 'current-user-id', role: 'admin' });
      expect(component['canDelete']()).toBe(false);
      expect(lockReason()).toBe(
        "The email on an owner invitation can't be edited. An owner can delete this user and invite them again.",
      );
    });

    it("locks the email while the holder's own email change is waiting to be verified", async () => {
      await setup(
        userDetail({ role: 'viewer', verified: false, previous_email: 'before@example.com', previous_role: 'owner' }),
        { id: 'current-user-id', role: 'admin' },
      );
      expect(emailInput().disabled).toBe(true);
      expect(lockReason()).toBe(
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
      expect(mockUsersSvc.update).toHaveBeenCalledWith(
        'user-123',
        { email: 'mine@example.com', first_name: 'John', last_name: 'Doe' },
        proof,
      );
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
    expect(mockUsersSvc.reactivate).toHaveBeenCalledWith('user-123');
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
});
