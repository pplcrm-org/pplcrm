import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { CAN_WRITE } from '@uxcommon/write-access';
import { AuthService } from '../../auth/auth-service';
import { ReauthService } from '../../auth/reauth/reauth.service';
import { CampaignContextService } from '../../services/campaign-context.service';
import { UserService } from '../../services/user.service';
import { ProfilePage } from './profile-page';

const baseUser = {
  id: 'u1',
  email: 'jane@example.com',
  first_name: 'Jane',
  last_name: 'Doe',
  role: 'admin',
  avatar_url: null,
  notification_preferences: {
    mention_in_comment: true,
    task_assigned: true,
    task_due: true,
    person_assigned: true,
    export_ready: true,
    import_summary: true,
  },
  stats: {
    emails_assigned: { total: 4, open: 2, closed: 2 },
    contacts_added: { total: 10, last_created_at: new Date('2024-01-01') },
    files_imported: { count: 1, total_rows: 50, last_activity_at: new Date('2024-01-02') },
    files_exported: { count: 2, total_rows: 100, last_activity_at: new Date('2024-01-03') },
  },
};

describe('ProfilePage', () => {
  let component: ProfilePage;
  let fixture: ComponentFixture<ProfilePage>;
  let mockAlertSvc: any;
  let mockAuthSvc: any;
  let mockUserSvc: any;
  const canWrite = signal(true);

  beforeEach(async () => {
    canWrite.set(true);
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };

    mockAuthSvc = {
      getCurrentUser: vi.fn().mockResolvedValue({ id: 'u1' }),
      uploadAvatar: vi.fn().mockResolvedValue({ avatar_url: '/avatars/u1.webp' }),
      deleteAvatar: vi.fn().mockResolvedValue({ success: true }),
      cancelEmailChange: vi.fn().mockResolvedValue(undefined),
    };

    mockUserSvc = {
      getProfileById: vi.fn().mockResolvedValue(baseUser),
      resolveAvatarUrl: vi.fn().mockImplementation((url: string | null) => (url ? `https://cdn.test${url}` : null)),
      updateUserProfile: vi.fn().mockResolvedValue(baseUser),
    };

    await TestBed.configureTestingModule({
      imports: [ProfilePage],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: UserService, useValue: mockUserSvc },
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

    fixture = TestBed.createComponent(ProfilePage);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // `load()` chains `auth.getCurrentUser()` -> `userService.getProfileById()`; a single
  // `whenStable()` only drains the first hop, so give the nested await an extra tick.
  async function flush() {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  it('should load the current user profile, stats, and avatar on init', async () => {
    fixture.detectChanges();
    await flush();

    expect(mockAuthSvc.getCurrentUser).toHaveBeenCalled();
    expect(mockUserSvc.getProfileById.mock.calls[0]?.[0]).toBe('u1');
    expect(component['detail']()).toEqual(baseUser);
    expect(component['payload']().email).toBe('jane@example.com');
    expect(component['payload']().first_name).toBe('Jane');
    expect(component['avatarUrl']()).toBeNull();
    expect(component['displayName']()).toBe('Jane Doe');
    expect(component['initials']()).toBe('JD');
  });

  it('should build the activity sentences from the loaded stats snapshot', async () => {
    fixture.detectChanges();
    await flush();

    const rows = component['activityRows']();
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.key === 'emails')).toMatchObject({
      count: '4 conversations',
      rest: 'assigned to you, 2 open · 2 closed',
      link: '/inbox',
    });
    expect(rows.find((r) => r.key === 'contacts')).toMatchObject({ count: '10 contacts', link: '/people' });
    expect(rows.find((r) => r.key === 'files')).toMatchObject({ count: '1 import · 2 exports' });
  });

  it('should treat a viewer role as read-only via isViewer', async () => {
    canWrite.set(false);

    fixture.detectChanges();
    await flush();

    expect(component['isViewer']()).toBe(true);
  });

  it('should reject saving when required fields are cleared', async () => {
    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, first_name: '' }));
    fixture.detectChanges();

    expect(component['form']().invalid()).toBe(true);

    await component['save']();

    expect(mockUserSvc.updateUserProfile).not.toHaveBeenCalled();
  });

  it('should save profile changes and show a success alert', async () => {
    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, first_name: 'Janet' }));

    await component['save']();

    expect(mockUserSvc.updateUserProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ first_name: 'Janet', email: 'jane@example.com' }),
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Profile updated.');
    expect(component['saving']()).toBe(false);
  });

  it('asks for a proof before it saves a new email, and sends the proof with it', async () => {
    fixture.detectChanges();
    await flush();
    const reauth = TestBed.inject(ReauthService);
    component['payload'].update((p) => ({ ...p, email: 'new@example.com' }));

    // Closing the dialog saves nothing and keeps what was typed.
    const cancelled = component['save']();
    expect(reauth.request()?.message).toContain('new@example.com');
    reauth.request()?.cancel();
    await expect(cancelled).resolves.toBe(false);
    expect(mockUserSvc.updateUserProfile).not.toHaveBeenCalled();
    expect(component['payload']().email).toBe('new@example.com');

    const proof = { method: 'password', password: 'pw' } as const;
    const saved = component['save']();
    await reauth.request()?.attempt(proof);
    await expect(saved).resolves.toBe(true);
    expect(mockUserSvc.updateUserProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ email: 'new@example.com' }),
      proof,
    );
  });

  it('should load an existing mobile into the form and send an edited one on save', async () => {
    mockUserSvc.getProfileById.mockResolvedValue({ ...baseUser, mobile: '+16135550142' });

    fixture.detectChanges();
    await flush();

    expect(component['payload']().mobile).toBe('+16135550142');

    component['payload'].update((p) => ({ ...p, mobile: '(613) 555-0199' }));
    await component['save']();

    expect(mockUserSvc.updateUserProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ mobile: '(613) 555-0199' }),
    );
  });

  it('should send null when the mobile is cleared', async () => {
    mockUserSvc.getProfileById.mockResolvedValue({ ...baseUser, mobile: '+16135550142' });

    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, mobile: '   ' }));
    await component['save']();

    expect(mockUserSvc.updateUserProfile).toHaveBeenCalledWith('u1', expect.objectContaining({ mobile: null }));
  });

  // Same rule as the sender: saving a number we could never text would just reproduce the
  // "no mobile on file" dead end the field exists to fix.
  it('should block saving a mobile number that cannot be texted', async () => {
    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, mobile: '555-0142' }));
    fixture.detectChanges();

    expect(component['form']().invalid()).toBe(true);

    await component['save']();

    expect(mockUserSvc.updateUserProfile).not.toHaveBeenCalled();
  });

  it('should surface an error message when saving fails', async () => {
    mockUserSvc.updateUserProfile.mockRejectedValue(new Error('Email already in use'));

    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, first_name: 'Janet' }));
    await component['save']();

    expect(component['error']()).toBe('Email already in use');
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Email already in use');
    expect(component['saving']()).toBe(false);
  });

  it('should cancel a pending email change and reload the profile', async () => {
    fixture.detectChanges();
    await flush();
    mockUserSvc.getProfileById.mockClear();

    await component['cancelEmailChange']();

    expect(mockAuthSvc.cancelEmailChange).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Email change canceled and reverted');
    expect(mockUserSvc.getProfileById).toHaveBeenCalled();
  });

  it('should restore the form to the last loaded profile values on resetForm', async () => {
    fixture.detectChanges();
    await flush();

    component['payload'].update((p) => ({ ...p, first_name: 'Temporary' }));
    expect(component['payload']().first_name).toBe('Temporary');

    component['resetForm']();

    expect(component['payload']().first_name).toBe('Jane');
  });

  it('should crop and upload a new avatar image', async () => {
    fixture.detectChanges();
    await flush();

    // Provide a fake crop source so cropAndUpload has something to draw.
    component['cropImageSrc'].set('data:image/png;base64,AAA');

    // jsdom never decodes image data, so a real `Image` would never fire `onload`;
    // stub it to resolve immediately. Likewise stub the canvas 2D context/toBlob
    // since jsdom's canvas has no real rendering backend.
    class FakeImage {
      width = 200;
      height = 200;
      onload: (() => void) | null = null;
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);

    const fakeCtx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb: BlobCallback) =>
      cb(new Blob(['img'], { type: 'image/webp' })),
    );

    await component['cropAndUpload']();

    expect(mockAuthSvc.uploadAvatar).toHaveBeenCalled();
    expect(component['avatarUrl']()).toBe('https://cdn.test/avatars/u1.webp');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Profile picture updated.');
    expect(component['uploadingAvatar']()).toBe(false);
  });

  it('should remove the current avatar', async () => {
    fixture.detectChanges();
    await flush();

    await component['removeAvatar']();

    expect(mockAuthSvc.deleteAvatar).toHaveBeenCalled();
    expect(component['avatarUrl']()).toBeNull();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Profile picture removed');
  });

  it('says when the profile could not be loaded, and loads it on Try again', async () => {
    mockAuthSvc.getCurrentUser.mockRejectedValueOnce(new Error('offline'));

    fixture.detectChanges();
    await flush();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.textContent).toContain('We couldn’t load your profile.');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    [...page.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Try again')?.click();
    await flush();
    expect(page.textContent).not.toContain('We couldn’t load your profile.');
    expect(component['payload']().first_name).toBe('Jane');
  });

  describe('positioning a new photo', () => {
    /** An image of 200 by 200 pixels, or one the browser cannot read. */
    function stubImage(readable: boolean): void {
      class FakeImage {
        width = 200;
        height = 200;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          setTimeout(() => (readable ? this.onload?.() : this.onerror?.()), 0);
        }
      }
      vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
    }

    function choose(name: string): void {
      const input: HTMLInputElement = fixture.nativeElement.querySelector('#avatar-file-input');
      Object.defineProperty(input, 'files', { value: [new File(['x'], name)] });
      input.dispatchEvent(new Event('change'));
    }

    const frame = (): HTMLElement => fixture.nativeElement.querySelector('[aria-label="Position of the photo"]');
    const position = (): [number, number] => [component['cropX'](), component['cropY']()];

    async function openPhoto(): Promise<void> {
      stubDialogMethods();
      stubImage(true);
      fixture.detectChanges();
      await flush();
      choose('me.png');
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(frame()).not.toBeNull();
      });
      frame().setPointerCapture = vi.fn();
    }

    function pointer(type: string, pointerType: string, at: { x: number; y: number }, isPrimary = true): void {
      const event = new MouseEvent(type, { bubbles: true, clientX: at.x, clientY: at.y });
      Object.defineProperties(event, {
        isPrimary: { value: isPrimary },
        pointerId: { value: 1 },
        pointerType: { value: pointerType },
      });
      frame().dispatchEvent(event);
    }

    it('follows a finger, and stops when it is lifted', async () => {
      await openPhoto();
      pointer('pointerdown', 'touch', { x: 100, y: 100 });
      pointer('pointermove', 'touch', { x: 130, y: 90 });
      pointer('pointermove', 'touch', { x: 500, y: 500 }, false); // a second finger
      expect(position()).toEqual([30, -10]);

      pointer('pointerup', 'touch', { x: 130, y: 90 });
      pointer('pointermove', 'touch', { x: 10, y: 10 });
      expect(position()).toEqual([30, -10]);
    });

    it('moves with the arrow keys', async () => {
      await openPhoto();
      const press = (key: string) => frame().dispatchEvent(new KeyboardEvent('keydown', { key }));
      press('ArrowRight');
      press('ArrowUp');
      const [x, y] = position();
      expect(x).toBeGreaterThan(0);
      expect(y).toBeLessThan(0);

      press('ArrowLeft');
      press('ArrowDown');
      expect(position()).toEqual([0, 0]);
    });

    it('says so when the file cannot be read as an image', async () => {
      stubImage(false);
      fixture.detectChanges();
      await flush();
      choose('notes.png');
      await vi.waitFor(() =>
        expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('We couldn’t read this image.')),
      );
      expect(frame()).toBeNull();
    });
  });
});
