import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Component, ElementRef, OnInit, computed, inject, signal } from '@angular/core';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { form, required, email, disabled, validate, FormField } from '@angular/forms/signals';
import {
  IAuthUserDetail,
  IUserStatsSnapshot,
  UpdateAuthUserType,
  authRoleLabel,
  normalizeE164,
} from '../../../../../../libs/common/src';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { AuthService } from '../../auth/auth-service';
import { ReauthService } from '../../auth/reauth/reauth.service';
import { CampaignContextService } from '../../services/campaign-context.service';
import { UserService } from '../../services/user.service';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { changedValues } from '../../shared/changed-values';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { PcDatePipe } from '../../shared/pipes/pc-date.pipe';
import { getUserErrorMessage, loadFailureReason } from '../../services/api/user-message';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';

/** How far one press of an arrow key moves the photo that is being cropped. */
const CROP_KEY_STEP_PX = 8;
const CROP_KEYS: Record<string, { x: number; y: number } | undefined> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};
const UNREADABLE_PHOTO = 'We couldn’t read this image. Choose a JPEG, PNG, GIF or WebP file.';

@Component({
  selector: 'pc-profile-page',
  imports: [
    Section,
    RecordColumns,
    LoadFailed,
    LoadingBlock,
    CanWriteDirective,
    PcInput,
    FormField,
    Icon,
    UserAvatarComponent,
    DecimalPipe,
    RouterLink,
    ModalShell,
    PcDatePipe,
  ],
  templateUrl: './profile-page.html',
})
export class ProfilePage implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly userService = inject(UserService);
  private readonly reauth = inject(ReauthService);
  private readonly campaignContext = inject(CampaignContextService);

  protected readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly loadFailed = this._loading.failed;
  protected readonly reading = this._loading.active;
  protected readonly saving = signal(false);
  protected readonly uploadingAvatar = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly stats = signal<IUserStatsSnapshot | null>(null);
  protected readonly detail = signal<IAuthUserDetail | null>(null);
  protected readonly avatarUrl = signal<string | null>(null);

  // Profile picture cropping state
  protected readonly cropImageSrc = signal<string | null>(null);
  protected readonly cropZoom = signal<number>(1.0);
  protected readonly cropX = signal<number>(0);
  protected readonly cropY = signal<number>(0);
  protected readonly displayWidth = signal<number>(0);
  protected readonly displayHeight = signal<number>(0);

  private cropFileName = '';
  private isDragging = false;
  private startX = 0;
  private startY = 0;

  // Deliberate-save card: identity fields only (name/email/mobile). Saved on an explicit Save click.
  protected readonly payload = signal({
    email: '',
    first_name: '',
    last_name: '',
    mobile: '',
  });

  protected readonly form = form(this.payload, (p) => {
    required(p.email);
    email(p.email);
    required(p.first_name);
    // Optional, but if given it has to be textable — the same rule the sender applies, so nobody
    // saves a number and then still gets told we have no mobile for them (§3 guide, don't error).
    validate(p.mobile, (ctx) => {
      const value = (ctx.value() ?? '').trim();
      if (!value) return null;
      return normalizeE164(value)
        ? null
        : {
            kind: 'untextable-mobile',
            message:
              'Include the area code, such as (613) 555-0142. For a number outside North America, start with + and the country code.',
          };
    });
    disabled(p.email, () => this.isViewer() || this.saving());
    disabled(p.first_name, () => this.isViewer() || this.saving());
    disabled(p.last_name, () => this.isViewer() || this.saving());
    disabled(p.mobile, () => this.isViewer() || this.saving());
  });

  private readonly canWrite = inject(CAN_WRITE);
  protected readonly isViewer = computed(() => !this.canWrite());

  /** Product name for the stored role value — 'user' reads as "Editor", same as everywhere else. */
  protected readonly roleLabel = computed(() => authRoleLabel(this.detail()?.role));

  /**
   * Campaigns §15 — which campaign this account works in. Admins/owners see every
   * campaign; everyone else is pinned to their admin-assigned one (the backend
   * returns exactly that campaign as the active context).
   */
  protected readonly campaignLabel = computed(() => {
    const role = this.detail()?.role;
    if (role === 'admin' || role === 'owner') {
      const active = this.campaignContext.activeCampaign();
      return active ? `All campaigns (working in ${active.name})` : 'All campaigns';
    }
    return this.campaignContext.activeCampaign()?.name ?? 'Office';
  });

  protected readonly isCampaignScoped = computed(() => {
    const role = this.detail()?.role;
    return role !== 'admin' && role !== 'owner';
  });

  /** Account-panel variant with the access summary, e.g. "Owner — full access". */
  protected readonly roleWithAccess = computed(() => {
    const role = this.detail()?.role;
    const descriptions: Record<string, string> = {
      owner: 'Owner: full access',
      admin: 'Admin: users & workspace settings',
      user: 'Editor: day-to-day work',
      viewer: 'Viewer: read-only',
    };
    return role ? (descriptions[role] ?? authRoleLabel(role)) : '—';
  });

  // Narrate unsaved identity edits (§2 disclosure) AND guard against losing them. This page
  // used to compute the dirty count by hand and have no canDeactivate at all — it told the user
  // their work was at risk and then let them navigate away and lose it.
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload);
  protected readonly dirtyFieldCount = this.unsavedChanges.dirtyCount;

  protected readonly displayName = computed(() => {
    const user = this.detail();
    if (!user) return '';
    const tokens = [user.first_name, user.last_name].filter((t) => !!t && t.trim().length > 0);
    const name = tokens.join(' ').trim();
    return name || user.email;
  });

  protected readonly initials = computed(() => {
    const first = this.payload().first_name?.trim();
    const last = this.payload().last_name?.trim();
    if (first && last) {
      return (first[0]! + last[0]!).toUpperCase();
    }
    if (first) {
      return first[0]!.toUpperCase();
    }
    const emailStr = this.payload().email?.trim();
    if (emailStr) {
      return emailStr[0]!.toUpperCase();
    }
    return '?';
  });

  /** "Your activity" sentences (approved design) — counts are all-time, so no invented time windows. */
  protected readonly activityRows = computed(() => {
    const s = this.stats();
    if (!s) return [];
    const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
    const emails = s.emails_assigned;
    const emailRest =
      emails.total === 0
        ? 'assigned to you'
        : emails.open === emails.total
          ? 'assigned to you, all open'
          : emails.open === 0
            ? 'assigned to you, all closed'
            : `assigned to you, ${emails.open} open · ${emails.closed} closed`;
    return [
      {
        key: 'emails',
        icon: 'inbox-stack' as const,
        link: '/inbox',
        count: plural(emails.total, 'conversation'),
        rest: emailRest,
      },
      {
        key: 'contacts',
        icon: 'user-group' as const,
        link: '/people',
        count: plural(s.contacts_added.total, 'contact'),
        rest: 'added by you',
      },
      {
        key: 'files',
        icon: 'arrows-up-down-tray' as const,
        link: null,
        count: `${plural(s.files_imported.count, 'import')} · ${plural(s.files_exported.count, 'export')}`,
        rest: 'all time',
      },
    ];
  });

  public ngOnInit(): void {
    void this.load();
  }

  /**
   * @returns whether the write landed — the leave guard needs this to decide between keeping the
   * user on the form and letting the navigation through.
   */
  protected async save(event?: Event): Promise<boolean> {
    if (event) {
      event.preventDefault();
    }

    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    const user = this.detail();
    if (!user) return false;

    const payload = this.buildPayload(this.payload());
    if (Object.keys(changedValues(this.buildPayload(this.formValues(user)), payload)).length === 0) {
      this.form().reset();
      this.alerts.showInfo('There are no changes to save.');
      return true;
    }

    this.saving.set(true);
    this.error.set(null);
    try {
      const nextEmail = payload.email ?? '';
      const emailChanging = nextEmail.toLowerCase() !== user.email.toLowerCase();
      const updated = emailChanging
        ? await this.reauth.confirmEmailChange(nextEmail, (proof) =>
            this.userService.updateUserProfile(user.id, payload, proof),
          )
        : await this.userService.updateUserProfile(user.id, payload);
      // Null when the person closed the dialog instead of confirming.
      if (updated === null) return false;
      this.alerts.showSuccess('Profile updated.');
      await this.load();
      this.form().reset();
      return true;
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t save your profile. Try again.');
      this.error.set(message);
      this.alerts.showError(message);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  protected async cancelEmailChange() {
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.auth.cancelEmailChange();
      this.alerts.showSuccess('Email change canceled and reverted');
      await this.load();
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t cancel the email change. Try again.');
      this.error.set(message);
      this.alerts.showError(message);
    } finally {
      this.saving.set(false);
    }
  }

  protected resetForm() {
    const user = this.detail();
    if (!user) return;
    this.setForm(user);
    this.form().reset();
  }

  protected onAvatarFileChange(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.cropFileName = file.name;
    input.value = '';

    // Read the file as a DataURL to display in the crop modal
    const refuse = (): void => this.alerts.showError(UNREADABLE_PHOTO);
    const reader = new FileReader();
    reader.onerror = refuse;
    reader.onload = () => {
      const imgUrl = reader.result as string;
      const img = new Image();
      img.onerror = refuse;
      img.onload = () => {
        const containerSize = 256;
        const minDimension = Math.min(img.width, img.height);
        const displayScale = containerSize / minDimension;

        this.displayWidth.set(img.width * displayScale);
        this.displayHeight.set(img.height * displayScale);
        this.cropImageSrc.set(imgUrl);
        this.cropZoom.set(1.0);
        this.cropX.set(0);
        this.cropY.set(0);
      };
      img.src = imgUrl;
    };
    reader.readAsDataURL(file);
  }

  protected cancelCrop() {
    this.cropImageSrc.set(null);
  }

  protected onCropZoomInput(event: Event) {
    const value = (event.target as HTMLInputElement).valueAsNumber;
    if (!Number.isNaN(value)) this.cropZoom.set(value);
  }

  protected onCropKeydown(event: KeyboardEvent): void {
    const step = CROP_KEYS[event.key];
    if (!step) return;
    event.preventDefault();
    this.cropX.update((x) => x + step.x * CROP_KEY_STEP_PX);
    this.cropY.update((y) => y + step.y * CROP_KEY_STEP_PX);
  }

  protected onCropDragStart(event: PointerEvent): void {
    // A second finger or the right button does not move the photo.
    if (!event.isPrimary || event.button !== 0) return;
    // The drag goes on when the pointer leaves the circle.
    if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.pointerId);
    this.isDragging = true;
    this.startX = event.clientX - this.cropX();
    this.startY = event.clientY - this.cropY();
  }

  protected onCropDragMove(event: PointerEvent): void {
    if (!this.isDragging || !event.isPrimary) return;
    this.cropX.set(event.clientX - this.startX);
    this.cropY.set(event.clientY - this.startY);
  }

  protected onCropDragEnd() {
    this.isDragging = false;
  }

  protected getCropTransformStyle() {
    return `translate(-50%, -50%) translate(${this.cropX()}px, ${this.cropY()}px) scale(${this.cropZoom()})`;
  }

  protected async cropAndUpload() {
    const imgUrl = this.cropImageSrc();
    if (!imgUrl) return;

    this.cropImageSrc.set(null);
    this.uploadingAvatar.set(true);

    try {
      const img = new Image();
      img.src = imgUrl;
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error(UNREADABLE_PHOTO));
      });

      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('We couldn’t prepare that photo. Try a different one.');

      const containerSize = 256;
      const targetSize = 128;

      // Real scale factor between loaded image dimensions and container dimensions
      const minDimension = Math.min(img.width, img.height);
      const displayScale = containerSize / minDimension;

      const w = img.width * displayScale;
      const h = img.height * displayScale;

      ctx.clearRect(0, 0, targetSize, targetSize);

      ctx.save();
      ctx.translate(targetSize / 2, targetSize / 2);
      ctx.scale(targetSize / containerSize, targetSize / containerSize);
      ctx.translate(this.cropX(), this.cropY());
      ctx.scale(this.cropZoom(), this.cropZoom());
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();

      // Convert canvas to WebP blob (gives optimal compression and small file size)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/webp', 0.85));
      if (!blob) throw new Error('We couldn’t prepare that photo. Try a different one.');

      const fileExt = this.cropFileName.split('.').pop() ?? 'png';
      const webpFileName = this.cropFileName.replace(new RegExp(`\\.${fileExt}$`), '') + '.webp';
      const webpFile = new File([blob], webpFileName, { type: 'image/webp' });

      const data = await this.auth.uploadAvatar(webpFile);
      this.avatarUrl.set(this.userService.resolveAvatarUrl(data.avatar_url));
      this.alerts.showSuccess('Profile picture updated.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save your photo. Try again.'));
    } finally {
      this.uploadingAvatar.set(false);
    }
  }

  protected async removeAvatar() {
    this.uploadingAvatar.set(true);
    try {
      await this.auth.deleteAvatar();
      this.avatarUrl.set(null);
      this.alerts.showSuccess('Profile picture removed');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t remove your photo. Try again.'));
    } finally {
      this.uploadingAvatar.set(false);
    }
  }

  protected async load(): Promise<void> {
    const end = this._loading.begin();
    this.error.set(null);
    try {
      // First ensure we have/refresh current user
      const currentUser = await this.auth.getCurrentUser({ silent: true });
      if (!currentUser) {
        throw new Error('We couldn’t load your account. Refresh the page to try again.');
      }

      const user = await this.userService.getProfileById(currentUser.id, { skipErrorHandler: true });
      await this.campaignContext.ensureLoaded({ silent: true });
      this.detail.set(user);
      this.stats.set(user.stats as any);
      this.avatarUrl.set(this.userService.resolveAvatarUrl((user as any).avatar_url));
      this.setForm(user);
      this.form().reset();
    } catch (err) {
      this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says it.
      if (!this.detail()) return;
      const message = getUserErrorMessage(err, 'We couldn’t load your profile. Refresh the page to try again.');
      this.error.set(message);
      this.alerts.showError(message);
    } finally {
      end();
    }
  }

  private setForm(user: IAuthUserDetail) {
    this.payload.set(this.formValues(user));
  }

  private formValues(user: IAuthUserDetail) {
    return {
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name ?? '',
      mobile: user.mobile ?? '',
    };
  }

  private buildPayload(raw: ReturnType<typeof this.formValues>): UpdateAuthUserType {
    const normalize = (value: string | null | undefined) => {
      const trimmed = value?.trim() ?? '';
      return trimmed.length ? trimmed : null;
    };
    // Identity only — notification preferences live in Settings (avatar menu), not here.
    // The mobile goes up as typed; the backend normalizes it to E.164 before storing.
    return {
      email: raw.email?.trim() ?? '',
      first_name: raw.first_name?.trim() ?? '',
      last_name: normalize(raw.last_name),
      mobile: normalize(raw.mobile),
    } as UpdateAuthUserType;
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut is implicit: save() never navigates, and the router is already mid-navigation.
    return this.unsavedChanges.confirmDiscardIfDirty('your profile', () => this.save());
  }
}
