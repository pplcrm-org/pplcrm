import {
  Component,
  ElementRef,
  OnInit,
  WritableSignal,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { PageTitle } from '@uxcommon/components/page-title/page-title';
import {
  email,
  form,
  pattern,
  required,
  validate,
  type FieldTree,
  type PathKind,
  type SchemaPath,
  type SchemaPathRules,
} from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Input } from '@uxcommon/components/input/input';
import { Notice } from '@uxcommon/components/notice/notice';
import { Select } from '@uxcommon/components/select/select';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { Toggle } from '@uxcommon/components/toggle/toggle';

import {
  IAuthUserDetail,
  MFA_REQUIRED_SETTING_KEY,
  ORG_MODE_IS_ELECTORAL,
  SettingsEntryType,
  effectivePlanKey,
  planAllowsFeature,
} from '../../../../../../libs/common/src';
import { AuthService } from '../../auth/auth-service';
import { ReauthService } from '../../auth/reauth/reauth.service';
import { OrgModeService } from '../../services/org-mode.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { warnBeforeTabCloses } from '../../services/unsaved-changes-guard';
import { markSaved } from '../../shared/saved-form';
import { HouseholdsService } from '../households/services/households-service';
import { AccountSettingsComponent } from './account/account-settings';
import { ApiKeysSettingsComponent } from './api-keys/api-keys-settings';
import { BillingSettingsComponent } from './billing/billing-settings';
import { BoundariesSettingsComponent } from './boundaries/boundaries-settings';
import { CampaignsSettingsComponent } from './campaigns/campaigns-settings';
import { CustomFieldsSettings } from './custom-fields/custom-fields-settings';
import { ModulesSettings } from './modules/modules-settings';
import { DomainSettingsComponent } from './domains/domains-settings';
import { WorkspaceAddress } from './address/workspace-address';
import { CustomDomain } from './domain/custom-domain';
import { PhoneVerification } from './phone/phone-verification';
import { DonationsSettingsComponent } from './donations/donations-settings';
import { MailboxProviderLogo } from './mailbox-sync/mailbox-provider-logo';
import { MailboxSyncSettings } from './mailbox-sync/mailbox-sync-settings';
import { SettingsService, TenantSettingsSnapshot } from './services/settings-service';
import {
  CUSTOM_SECTIONS,
  CustomSectionConfig,
  SETTINGS_SECTIONS,
  SettingsFieldConfig,
  SettingsNavGroup,
  SettingsSectionConfig,
  WORKSPACE_NAV_GROUPS,
} from './settings.config';
import { StorageSettingsComponent } from './storage/storage-settings';
import { PlanNotice } from '../../shared/components/plan-notice';
import { PcDatePipe } from '../../shared/pipes/pc-date.pipe';
import { getUserErrorMessage, loadFailureReason } from '../../services/api/user-message';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { createLoadingGate } from '@uxcommon/loading-gate';

interface SectionFieldState {
  config: SettingsFieldConfig;
  controlName: string;
}

interface SectionState {
  config: SettingsSectionConfig;
  fields: SectionFieldState[];
  form: FieldTree<Record<string, unknown>>;
  payload: WritableSignal<Record<string, unknown>>;
  /** What the fields were last filled with from the server. */
  stored: WritableSignal<Record<string, unknown>>;
}

/** One sidebar nav entry, merged from either section source. `section` is set
 *  only for form-driven sections and drives the unsaved-changes dot. */
interface NavItem {
  icon: PcIconNameType;
  id: string;
  section?: SectionState;
  title: string;
}

interface NavGroup {
  items: NavItem[];
  label: string | null;
}

@Component({
  selector: 'pc-settings-page',
  imports: [
    AccountSettingsComponent,
    ApiKeysSettingsComponent,
    BillingSettingsComponent,
    BoundariesSettingsComponent,
    CampaignsSettingsComponent,
    CustomFieldsSettings,
    DomainSettingsComponent,
    DonationsSettingsComponent,
    EmptyState,
    MailboxProviderLogo,
    MailboxSyncSettings,
    Icon,
    Input,
    LoadFailed,
    LoadingBlock,
    ModulesSettings,
    PageTitle,
    Notice,
    PcDatePipe,
    PhoneVerification,
    CustomDomain,
    WorkspaceAddress,
    PlanNotice,
    RouterLink,
    Select,
    StatusBadge,
    StorageSettingsComponent,
    Textarea,
    Toggle,
  ],
  templateUrl: './settings-page.html',
})
export class SettingsPage implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly breadcrumbs = inject(BreadcrumbsService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly orgMode = inject(OrgModeService);
  private readonly reauth = inject(ReauthService);
  private readonly router = inject(Router);

  /** The open donations section, which keeps its own values and saves them itself. */
  private readonly boundariesSection = viewChild(BoundariesSettingsComponent);
  private readonly donationsSection = viewChild(DonationsSettingsComponent);

  /** Kept so existing template/route bindings read naturally; the page is workspace-only now. */
  protected readonly currentMode = 'workspace' as const;
  protected readonly currentUserDetail = signal<IAuthUserDetail | null>(null);
  private readonly userSignal = this.auth.getUserSignal();
  /** Mailbox sync and Stripe Connect are blocked server-side during the demo; the inline
   *  banners explain it (§2 explained-disabled). Ordinary workspace settings save normally in
   *  demo mode. */
  protected readonly isDemo = computed(() => !!this.userSignal()?.tenant_demo_mode_at);
  /** Sender, phone and domain verification unlock with a settled plan — Free included — rather
   *  than with demo removal, because the go-live wizard needs them before that point. */
  protected readonly planSelected = computed(() => this.userSignal()?.tenant_plan_selected === true);
  protected readonly emailCooldownSeconds = signal<Record<string, number>>({});
  protected readonly lastFingerprintRecomputeTime = signal<Date | null>(null);
  protected readonly fingerprintRecomputeNextAvailable = computed(() => {
    const lastTime = this.lastFingerprintRecomputeTime();
    if (!lastTime) return null;
    const nextAvailable = new Date(lastTime.getTime());
    nextAvailable.setMonth(nextAvailable.getMonth() + 1);
    return nextAvailable;
  });
  protected readonly hasLoaded = signal(false);
  protected readonly pageLoad = createLoadingGate();
  protected readonly loadFailed = this.pageLoad.failed;
  protected readonly loadingPage = this.pageLoad.active;
  protected readonly householdsSvc = inject(HouseholdsService);
  protected readonly isFingerprintRecomputeCooldown = computed(() => {
    const nextAvailable = this.fingerprintRecomputeNextAvailable();
    if (!nextAvailable) return false;
    return Date.now() < nextAvailable.getTime();
  });
  protected readonly lastRequestedEmail = signal<string | null>(null);
  protected readonly lastVerificationTimes = signal<Record<string, number>>({});
  protected readonly recomputingFingerprints = signal(false);
  protected readonly savingSectionId = signal<string | null>(null);
  protected readonly sectionStates: SectionState[];
  protected readonly sections = SETTINGS_SECTIONS;
  protected readonly selectedSectionId = computed(() => this.section() || 'organization');

  /** The section's own title, for the breadcrumb — falls back to the raw id so an
   *  unknown deep link still names something rather than showing a bare "Workspace". */
  private readonly selectedSectionTitle = computed<string>(() => {
    const id = this.selectedSectionId();
    const custom = CUSTOM_SECTIONS.find((s) => s.id === id);
    if (custom) return custom.title;
    return SETTINGS_SECTIONS.find((s) => s.id === id)?.title ?? id;
  });
  // The config-driven section currently shown, so the header Save/Cancel act on it.
  // Custom self-saving sections (billing, domains, email-sync, etc.) aren't in sectionStates → returns null.
  protected readonly headerSection = computed<SectionState | null>(() => {
    const id = this.selectedSectionId();
    const section = this.visibleSections.find((s) => s.config.id === id) ?? null;
    // A section with no stored fields (Data & duplicates) is action-only — a permanently
    // disabled Save/Cancel pair reads as something being broken.
    return section && section.fields.length > 0 ? section : null;
  });
  protected readonly senderEmailInput = signal('');
  protected readonly settingsSvc = inject(SettingsService);
  private readonly snapshotSignal = this.settingsSvc.snapshotSignal;
  protected readonly verifiedEmailsList = computed<string[]>(() => {
    return this.settingsSvc.getValue<string[]>('communications.verified_emails') || [];
  });
  protected readonly verifyingEmail = signal<string | null>(null);

  protected trackField = (_: number, field: SectionFieldState) => field.controlName;
  protected trackSection = (_: number, section: SectionState) => section.config.id;

  /**
   * The custom (self-saving) sections listed in the sidebar for the current mode.
   *
   * Campaigns is where you add and archive ELECTION contexts, so it is hidden for an organization
   * that does not run elections — a church has no election to add, and offering one reads as the
   * app not knowing what kind of organization it is talking to. The route still resolves for a
   * deep link (and every tenant still has its permanent office context underneath); this is the
   * nav, not a permission.
   */
  protected get visibleCustomSections(): CustomSectionConfig[] {
    if (ORG_MODE_IS_ELECTORAL[this.orgMode.mode()]) return CUSTOM_SECTIONS;
    return CUSTOM_SECTIONS.filter((section) => section.id !== 'campaigns');
  }

  /**
   * The custom sections the CONTENT area can render — every one of them, in every mode.
   *
   * This is deliberately not `visibleCustomSections`. Hiding Campaigns from a church's sidebar is a
   * nav decision, and the comment above says so; rendering the content area from the same filtered
   * list turned it into a permission by accident, so `/workspace/campaigns` reached by deep link,
   * by browser history, or by the redirect after saving a campaign drew a page with nothing on it.
   * A section that a mode does not advertise is still reachable and must still render.
   */
  protected get renderableCustomSections(): CustomSectionConfig[] {
    return CUSTOM_SECTIONS;
  }

  /** The sidebar nav: both section sources merged in the order declared by the
   *  mode's nav groups. Sections missing from the declaration are appended to
   *  the last group so a new section can never silently vanish from the nav. */
  protected get navGroups(): NavGroup[] {
    const byId = new Map<string, NavItem>();
    for (const s of this.visibleSections) {
      byId.set(s.config.id, { id: s.config.id, title: s.config.title, icon: s.config.icon, section: s });
    }
    for (const c of this.visibleCustomSections) {
      byId.set(c.id, { id: c.id, title: c.title, icon: c.icon });
    }
    const declared: SettingsNavGroup[] = WORKSPACE_NAV_GROUPS;
    const groups: NavGroup[] = declared.map((g) => ({
      label: g.label,
      items: g.ids.map((id) => byId.get(id)).filter((item) => item != null),
    }));
    const declaredIds = new Set(declared.flatMap((g) => g.ids));
    const leftovers = [...byId.values()].filter((item) => !declaredIds.has(item.id));
    const lastGroup = groups.at(-1);
    if (leftovers.length > 0 && lastGroup) {
      lastGroup.items.push(...leftovers);
    }
    return groups.filter((g) => g.items.length > 0);
  }

  /** Custom sections whose actions the demo guard blocks; they render the reason in place of
   *  controls that would fail server-side. Billing is one of them:
   *  a demo workspace gates as the top tier, so there is nothing to buy, and every billing
   *  mutation is refused until the demo data is removed. */
  protected isDemoLocked(sectionId: string): boolean {
    return this.isDemo() && (sectionId === 'email-sync' || sectionId === 'donations' || sectionId === 'billing');
  }

  /** Sections the server gates on a settled plan: proving you own a domain, an email address or
   *  a phone number is setup, and it needs a plan. Because billing is closed during the demo,
   *  this is only reachable after the demo data is gone — `isDemo()` decides which of the two
   *  outstanding steps the banner names. */
  protected isPlanLocked(sectionId: string): boolean {
    return !this.planSelected() && sectionId === 'domains';
  }

  /** Sections gated on a plan TIER (distinct from `isPlanLocked`'s "no plan settled yet"):
   *  the shared inbox — and so mailbox sync — is Movement+, donations is Grassroots+, and
   *  deliveries route defaults are Movement+. Demo workspaces gate as the top tier
   *  (`effectivePlanKey`, mirroring the server), so no tier banner shows during the demo;
   *  email-sync and donations still show the demo banner, which wins in the template. */
  protected isTierLocked(sectionId: string): boolean {
    const user = this.userSignal();
    const plan = effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at);
    if (sectionId === 'email-sync') return !planAllowsFeature(plan, 'inbox');
    if (sectionId === 'donations') return !planAllowsFeature(plan, 'donations');
    return false;
  }

  /** Nav-button classes shared by config-driven and custom section buttons. */
  protected navClass(id: string): string {
    return this.isSelected(id) ? 'bg-primary/10 text-primary' : 'text-base-content/70 hover:bg-base-200/60';
  }

  public readonly section = input<string>();
  /** `?campaign=`: the campaign whose mailbox the "Reconnect a mailbox" notice is about. */
  public readonly campaign = input<string>();

  /**
   * True on /workspace (no section in the URL) — the section INDEX.
   *
   * Below md the index is a screen of its own: a grouped list of every section, with the
   * section content hidden. At md and up it is indistinguishable from the old redirect
   * target — the sidebar plus Organization — because `selectedSectionId` still falls back
   * to 'organization'. Nothing about the desktop layout changes.
   */
  protected readonly isIndex = computed(() => !this.section());

  constructor() {
    this.sectionStates = this.sections.map((section) => this.buildSectionState(section));
    warnBeforeTabCloses(() => this.hasUnsavedSection() || (this.boundariesSection()?.hasUnsavedChanges() ?? false));

    // The section is a route param (/workspace/:section), so the route-driven default
    // trail can only say "Workspace" — it has no way to turn "email-sync" into
    // "Email sync". Publish the second crumb here instead, so the strip names the
    // section the URL is already on. This effect flushes after NavigationEnd, so it
    // wins over the default.
    effect(() => {
      // On the index there is no section to name, so the trail stops at Workspace rather
      // than claiming the user is inside Organization when the URL does not say so.
      this.breadcrumbs.setCrumbs(
        this.isIndex()
          ? [{ label: 'Workspace', route: '/workspace' }]
          : [
              { label: 'Workspace', route: '/workspace' },
              { label: this.selectedSectionTitle(), route: `/workspace/${this.selectedSectionId()}` },
            ],
      );
    });

    effect(() => {
      this.section();
      untracked(() => {
        if (this.hasLoaded()) void this.readSettingsAgain();
      });
    });

    effect(() => {
      const snapshot = this.snapshotSignal();
      untracked(() => this.applySnapshot(snapshot, false));
    });
  }

  /** This workspace's address on pplCRM's own sending domain; null when the option is off. */
  protected readonly platformFromEmail = computed<string | null>(() => {
    const value = this.snapshotSignal()['communications.platform_from_email'];
    return typeof value === 'string' && value ? value : null;
  });

  /**
   * Verified addresses that can actually carry bulk mail: the ones whose domain is DKIM-verified.
   * Single-address verification proves ownership but not deliverability, because DMARC aligns on
   * the domain.
   */
  protected readonly sendableFromAddresses = computed<string[]>(() => {
    const snapshot = this.snapshotSignal();
    const emails = (snapshot['communications.verified_emails'] as string[]) || [];
    const domains = (snapshot['communications.verified_domains'] as { domain?: string; status?: string }[]) || [];
    const verified = new Set(
      domains.filter((d) => d.status === 'verified' && d.domain).map((d) => String(d.domain).toLowerCase()),
    );
    return emails.filter((email) => verified.has(email.toLowerCase().split('@')[1] ?? ''));
  });

  /** Live value of the From field (the edited payload, not the saved snapshot) so the explainer
   * below reacts as the user changes the picker rather than only after a save. */
  protected readonly currentFromEmail = computed<string>(() => {
    const comms = this.sectionStates.find((s) => s.config.id === 'communications');
    const value = comms?.payload()[this.controlNameFor('communications.default_from_email')];
    return typeof value === 'string' ? value : '';
  });

  /** Live value of Reply-to, for the same reason. */
  protected readonly currentReplyTo = computed<string>(() => {
    const comms = this.sectionStates.find((s) => s.config.id === 'communications');
    const value = comms?.payload()[this.controlNameFor('communications.reply_to')];
    return typeof value === 'string' ? value : '';
  });

  /** True when the chosen From address is the pplCRM one, which makes Reply-to load-bearing. */
  protected readonly usingPlatformFrom = computed<boolean>(() => {
    const platform = this.platformFromEmail();
    return !!platform && this.currentFromEmail() === platform;
  });

  /** The send guard refuses this combination, so say so at the point of choice rather than
   * letting the user discover it when a finished newsletter refuses to go out. */
  protected readonly platformFromNeedsReplyTo = computed<boolean>(
    () => this.usingPlatformFrom() && !this.currentReplyTo().trim(),
  );

  /** Verified addresses the tenant could not use as a From address, with the reason. Shown so a
   * missing option is explained rather than silently absent (disclosure over suppression). */
  protected readonly unusableFromAddresses = computed<string[]>(() => {
    const sendable = new Set(this.sendableFromAddresses());
    const emails = (this.snapshotSignal()['communications.verified_emails'] as string[]) || [];
    return emails.filter((email) => !sendable.has(email));
  });

  protected get visibleSections(): SectionState[] {
    return this.sectionStates;
  }

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  /** Route-level guard (unsavedChangesGuard): any config-driven section with unsaved edits —
   *  not just the one currently shown — and the open donations section block navigating away,
   *  matching the per-section dirty dot that's otherwise only visible while the user stays on this
   *  page. */
  public async canDeactivate(): Promise<boolean> {
    if (!this.hasUnsavedSection()) {
      const boundaries = this.boundariesSection();
      if (!boundaries?.hasUnsavedChanges()) return true;
      const leave = await boundaries.confirmDiscard();
      if (leave) boundaries.discardChanges();
      return leave;
    }
    const discard = await this.dialogs.confirm({
      title: 'Leave without saving?',
      message: 'Your unsaved workspace settings changes will be lost.',
      variant: 'warning',
      confirmText: 'Discard changes',
      cancelText: 'Keep editing',
      emphasizeCancel: true,
    });
    // The router keeps this page when only the section changes, so the edits have to be removed here.
    if (discard) {
      this.applySnapshot(this.settingsSvc.snapshot(), true);
      this.donationsSection()?.discardChanges();
      this.boundariesSection()?.discardChanges();
    }
    return discard;
  }

  private hasUnsavedSection(): boolean {
    return (
      this.sectionStates.some((s) => this.isSectionDirty(s)) || (this.donationsSection()?.hasUnsavedChanges() ?? false)
    );
  }

  /**
   * Opening a section shows what is stored now, for example an address verified in another tab. The
   * answer reaches the fields through the snapshot, which never replaces an unsaved edit.
   */
  private async readSettingsAgain(): Promise<void> {
    try {
      await this.settingsSvc.refresh({ skipErrorHandler: true });
    } catch (err) {
      // The values read when the page was opened stay on screen.
      console.error('Failed to read the workspace settings again', err);
    }
  }

  /** Also the failed page's Try again. */
  protected async loadOnInit(): Promise<void> {
    const end = this.pageLoad.begin();
    try {
      await this.settingsSvc.refresh({ skipErrorHandler: true });
    } catch (err) {
      console.error('Failed to load workspace settings', err);
      this.pageLoad.fail(loadFailureReason(err));
      return;
    } finally {
      end();
    }
    this.hasLoaded.set(true);
    this.applySnapshot(this.settingsSvc.snapshot(), true);
    await this.loadLastFingerprintRecomputeTime();
  }

  // Working-days chips, rendered Mon→Sun; stored canonically in this order as a comma-joined string.
  protected readonly dayChips: ReadonlyArray<{ value: number; label: string }> = [
    { value: 1, label: 'Mon' },
    { value: 2, label: 'Tue' },
    { value: 3, label: 'Wed' },
    { value: 4, label: 'Thu' },
    { value: 5, label: 'Fri' },
    { value: 6, label: 'Sat' },
    { value: 0, label: 'Sun' },
  ];

  private parseDays(raw: unknown): Set<number> {
    return new Set(
      String(raw ?? '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => !Number.isNaN(n)),
    );
  }

  protected isDaySelected(section: SectionState, controlName: string, day: number): boolean {
    return this.parseDays(section.payload()[controlName]).has(day);
  }

  /** The fields come from the settings list, so the type of one is known only from its `config.type`. */
  protected textField(section: SectionState, controlName: string): FieldTree<string, string> {
    return section.form[controlName] as FieldTree<string, string>;
  }

  protected toggleField(section: SectionState, controlName: string): FieldTree<boolean, string> {
    return section.form[controlName] as FieldTree<boolean, string>;
  }

  protected numberField(section: SectionState, controlName: string): FieldTree<number | null, string> {
    return section.form[controlName] as FieldTree<number | null, string>;
  }

  protected toggleDay(section: SectionState, controlName: string, day: number): void {
    const days = this.parseDays(section.payload()[controlName]);
    if (days.has(day)) days.delete(day);
    else days.add(day);
    const ordered = this.dayChips
      .map((c) => c.value)
      .filter((d) => days.has(d))
      .join(',');
    section.payload.update((p) => ({ ...p, [controlName]: ordered }));
    section.form[controlName]?.().markAsDirty();
  }

  protected isEmailVerified(email: string | null | undefined): boolean {
    if (!email) return false;
    const verified = this.settingsSvc.getValue<string[]>('communications.verified_emails') || [];
    return verified.includes(email.toLowerCase().trim());
  }

  protected isSaving(section: SectionState) {
    return this.savingSectionId() === section.config.id;
  }

  protected isSectionDirty(section: SectionState): boolean {
    return section.fields.some((field) => this.isFieldEdited(section, field));
  }

  private isFieldEdited(section: SectionState, field: SectionFieldState): boolean {
    return section.form[field.controlName]?.().dirty() ?? false;
  }

  protected isSelected(sectionId: string) {
    return this.selectedSectionId() === sectionId;
  }

  protected isVerifyCooldown(email: string | null | undefined): boolean {
    if (!email) return false;
    const lastTime = this.lastVerificationTimes()[email.toLowerCase().trim()];
    if (!lastTime) return false;
    return Date.now() - lastTime < 60000;
  }

  protected async loadLastFingerprintRecomputeTime() {
    try {
      const res = await this.householdsSvc.getLastFingerprintRecomputation();
      if (res && res.lastRunAt) {
        this.lastFingerprintRecomputeTime.set(new Date(res.lastRunAt));
      } else {
        this.lastFingerprintRecomputeTime.set(null);
      }
    } catch (err) {
      console.error('Failed to load last fingerprint recompute time', err);
    }
  }

  protected async recomputeAddressFingerprints() {
    if (this.isFingerprintRecomputeCooldown()) {
      this.alerts.showError('Addresses can be checked once a month.');
      return;
    }

    this.recomputingFingerprints.set(true);
    try {
      await this.householdsSvc.recomputeAddressFingerprints();
      this.alerts.showSuccess('Checking addresses for duplicates. This can take a few minutes.');
      await this.loadLastFingerprintRecomputeTime();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t start the address check. Try again.'));
    } finally {
      this.recomputingFingerprints.set(false);
    }
  }

  /** The server asks for a password or passkey only when the stored requirement is on. */
  private turnsOffWorkspaceMfa(entries: SettingsEntryType[]): boolean {
    return (
      this.settingsSvc.snapshot()[MFA_REQUIRED_SETTING_KEY] === true &&
      entries.some((entry) => entry.key === MFA_REQUIRED_SETTING_KEY && entry.value !== true)
    );
  }

  private confirmTurnOffWorkspaceMfa(entries: SettingsEntryType[]): Promise<TenantSettingsSnapshot | null> {
    return this.reauth.confirm(
      {
        purpose: 'turn-off-workspace-two-factor',
        title: 'Confirm it’s you',
        message:
          'You are turning off the requirement for two-factor authentication. Users who have not turned on two-factor authentication themselves will sign in on a new device with only their password.',
        confirmText: 'Turn off requirement',
      },
      (proof) => this.settingsSvc.upsert(entries, proof),
    );
  }

  protected resetSection(section: SectionState) {
    this.applySnapshot(this.settingsSvc.snapshot(), true, section);
  }

  protected async saveSection(section: SectionState) {
    if (this.isSaving(section)) return;
    section.form().markAsTouched();
    if (section.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }
    if (!this.isSectionDirty(section)) {
      this.alerts.showInfo('There are no changes to save.');
      return;
    }

    const entries: SettingsEntryType[] = [];
    for (const field of section.fields) {
      const fieldSignal = section.form[field.controlName]?.();
      if (!fieldSignal || !this.isFieldEdited(section, field)) continue;

      const value = this.prepareOutgoingValue(field.config, fieldSignal.value());
      entries.push({ key: field.config.key, value });
    }

    const sent = section.payload();
    this.savingSectionId.set(section.config.id);
    try {
      if (entries.length > 0) {
        const snapshot = this.turnsOffWorkspaceMfa(entries)
          ? await this.confirmTurnOffWorkspaceMfa(entries)
          : await this.settingsSvc.upsert(entries);
        // The person closed the password dialog: nothing was saved, and their edits stay on the page.
        if (snapshot === null) return;
        markSaved(section.form, section.payload, sent);
        this.applySnapshot(snapshot ?? this.settingsSvc.snapshot(), false, section);
      }

      this.alerts.showSuccess('Settings updated.');
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t save the settings. Try again.');
      this.alerts.showError(message);
    } finally {
      this.savingSectionId.set(null);
    }
  }

  /** Back out of a section to the index (the mobile section list). Same query-param
   *  preservation as `selectSection` — the go-live wizard's `?setup` must survive the hop. */
  protected backToIndex() {
    void this.router.navigate(['/', this.currentMode], { queryParamsHandling: 'preserve' });
  }

  protected selectSection(sectionId: string) {
    // Preserve query params: several of these hops are the go-live wizard sending the user from
    // one settings section to another (Domains → Billing → Communications), and dropping `?setup`
    // would strand them by removing the way back.
    // `?campaign` goes: it belongs to the link that opened the page, and another campaign may be
    // selected in the Campaigns section.
    void this.router.navigate(['/', this.currentMode, sectionId], {
      queryParams: { campaign: null },
      queryParamsHandling: 'merge',
    });
  }

  protected async verifySenderEmail(email: string | null | undefined) {
    if (!email) return;
    const normalized = email.toLowerCase().trim();

    if (this.isVerifyCooldown(normalized)) {
      this.alerts.showError('Wait at least one minute before you request the verification email again.');
      return;
    }

    this.verifyingEmail.set(normalized);

    try {
      await this.settingsSvc.requestEmailVerification(normalized);
      this.lastVerificationTimes.update((prev) => ({
        ...prev,
        [normalized]: Date.now(),
      }));
      this.startEmailCooldown(normalized);
      this.lastRequestedEmail.set(normalized);
      // Clear only after success — on failure the user keeps their input to retry.
      this.senderEmailInput.set('');
      this.alerts.showSuccess(
        `Verification email sent to ${email}. Check your inbox, including the spam folder, and open the link in it.`,
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t send the verification email. Try again.'));
    } finally {
      this.verifyingEmail.set(null);
    }
  }

  /** Fills the From and Reply-to pickers from the settings snapshot. */
  private updateSenderOptions(snapshot: TenantSettingsSnapshot) {
    const verifiedEmails = (snapshot['communications.verified_emails'] as string[]) || [];

    const commsSection = this.sections.find((s) => s.id === 'communications');
    if (!commsSection) return;
    const fromEmailField = commsSection.fields.find((f) => f.key === 'communications.default_from_email');
    const replyToField = commsSection.fields.find((f) => f.key === 'communications.reply_to');

    // Reply-to only has to be an address the tenant proved it controls — nothing is sent from
    // it — so every verified address qualifies. A Gmail address is a perfectly good reply-to.
    const replyToOptions = [
      { label: 'Select a verified email', value: '' },
      ...verifiedEmails.map((email) => ({ label: email, value: email })),
    ];

    // The From list is narrower, and deliberately mirrors what the server will accept:
    // bulk mail needs DMARC alignment, which is a property of the DOMAIN. Offering a verified
    // Gmail here would be offering a choice that saves and then fails at send time.
    const fromOptions = [
      { label: 'Select a sending address', value: '' },
      ...this.sendableFromAddresses().map((email) => ({ label: email, value: email })),
    ];
    const platform = this.platformFromEmail();
    if (platform) {
      fromOptions.push({ label: `${platform} (your pplCRM address)`, value: platform });
    }

    if (fromEmailField) {
      fromEmailField.options = fromOptions;
    }
    if (replyToField) {
      replyToField.options = replyToOptions;
    }
  }

  private applySnapshot(snapshot: TenantSettingsSnapshot, resetDirty: boolean, target?: SectionState) {
    // First, because a select value with no matching option is read as "not set".
    this.updateSenderOptions(snapshot);
    const sections = target ? [target] : this.sectionStates;

    for (const state of sections) {
      const nextPayload = { ...state.payload() };
      const stored = { ...state.stored() };
      let changed = false;

      for (const field of state.fields) {
        const edited = !resetDirty && this.isFieldEdited(state, field);
        const incoming = this.normalizeIncomingValue(field.config, snapshot[field.config.key]);
        stored[field.controlName] = incoming;
        if (edited) continue;

        if (nextPayload[field.controlName] !== incoming) {
          nextPayload[field.controlName] = incoming;
          changed = true;
        }
      }

      if (changed) {
        state.payload.set(nextPayload);
      }

      state.stored.set(stored);

      if (resetDirty) {
        state.form().reset();
      }
    }
  }

  private buildSectionState(section: SettingsSectionConfig): SectionState {
    const initialPayload: Record<string, unknown> = {};
    const fieldStates: SectionFieldState[] = [];

    for (const field of section.fields) {
      const controlName = this.controlNameFor(field.key);
      initialPayload[controlName] = this.normalizeIncomingValue(
        field,
        this.settingsSvc.getValue(field.key, field.defaultValue),
      );
      fieldStates.push({ config: field, controlName });
    }

    const payload = signal(initialPayload);
    const formSignal = form(payload, (p) => {
      for (const field of section.fields) {
        // The rules below are for text fields only, and those hold a string.
        const path = p[this.controlNameFor(field.key)] as SchemaPath<string, SchemaPathRules.Supported, PathKind.Child>;
        if (field.type === 'email') {
          email(path);
        }
        if (field.type === 'url') {
          pattern(path, /^https?:\/\//i);
        }
        if (field.type === 'time') {
          required(path, { message: 'Enter a time.' });
        }
        if (field.key === 'communications.default_from_email' || field.key === 'communications.reply_to') {
          validate(path, (ctx) => {
            const val = (ctx.value() || '').toLowerCase().trim();
            if (!val) return null;
            // The pplCRM address is supplied by the server, not verified by the tenant. It can be a
            // From address but never a reply-to.
            const platform = this.settingsSvc.getValue<string | null>('communications.platform_from_email', null);
            if (field.key === 'communications.default_from_email' && platform?.toLowerCase().trim() === val) {
              return null;
            }
            const verified = this.settingsSvc.getValue<string[]>('communications.verified_emails') || [];
            if (!verified.includes(val)) {
              return { kind: 'not-verified', message: 'Email address must be verified.' };
            }
            return null;
          });
        }
      }
    });

    return { config: section, payload, stored: signal(initialPayload), form: formSignal, fields: fieldStates };
  }

  private controlNameFor(key: string) {
    return key.replace(/[^a-zA-Z0-9]+/g, '_');
  }

  private defaultForField(field: SettingsFieldConfig) {
    switch (field.type) {
      case 'toggle':
        return false;
      case 'number':
        return null;
      case 'select':
        return field.options?.[0]?.value ?? '';
      default:
        return '';
    }
  }

  private normalizeIncomingValue(field: SettingsFieldConfig, raw: unknown) {
    const fallback = field.defaultValue ?? this.defaultForField(field);

    switch (field.type) {
      case 'toggle':
        return Boolean(raw ?? fallback ?? false);
      case 'number': {
        if (raw === null || raw === undefined || raw === '') return fallback ?? null;
        const numeric = typeof raw === 'number' ? raw : Number(raw);
        return Number.isFinite(numeric) ? numeric : (fallback ?? null);
      }
      case 'select': {
        const options = field.options ?? [];
        const candidate = raw === undefined || raw === null ? fallback : String(raw);
        const match = options.find((option) => option.value === candidate);
        if (match) return match.value;
        return (fallback ?? options[0]?.value ?? '') as string;
      }
      case 'date':
        return typeof raw === 'string' && raw.length ? raw : ((fallback as string) ?? '');
      case 'time':
        // A time field shows only two-digit hours; "9:00" could be typed when this was a text field.
        return String(raw ?? fallback).replace(/^(\d:)/, '0$1');
      case 'day-toggles':
        // Stored/consumed by the backend as a comma-separated day-number string (e.g. "1,2,3,4,5").
        return raw === undefined || raw === null ? ((fallback as string) ?? '') : String(raw);
      case 'email':
      case 'tel':
      case 'password':
      case 'url':
      case 'text':
        return raw === undefined || raw === null ? ((fallback as string) ?? '') : String(raw);
      case 'textarea':
        return raw === undefined || raw === null ? ((fallback as string) ?? '') : String(raw);
      default:
        return raw ?? fallback ?? '';
    }
  }

  private prepareOutgoingValue(field: SettingsFieldConfig, value: unknown) {
    switch (field.type) {
      case 'toggle':
        return Boolean(value);
      case 'number': {
        if (value === '' || value === null || value === undefined) return null;
        const numeric = typeof value === 'number' ? value : Number(value);
        return Number.isFinite(numeric) ? numeric : null;
      }
      case 'select': {
        const candidate = value === null || value === undefined ? '' : String(value);
        const options = field.options ?? [];
        const match = options.find((option) => option.value === candidate);
        return match ? match.value : this.defaultForField(field);
      }
      case 'date':
      case 'time':
        return typeof value === 'string' ? value : value ? String(value) : '';
      case 'day-toggles':
        return value === null || value === undefined ? '' : String(value);
      case 'textarea':
      case 'text':
      case 'email':
      case 'tel':
      case 'password':
      case 'url':
        return value === null || value === undefined ? '' : String(value);
      default:
        return value ?? '';
    }
  }

  private startEmailCooldown(email: string) {
    this.emailCooldownSeconds.update((prev) => ({ ...prev, [email]: 60 }));
    const interval = setInterval(() => {
      const current = this.emailCooldownSeconds()[email] || 0;
      if (current <= 1) {
        clearInterval(interval);
        this.emailCooldownSeconds.update((prev) => {
          const next = { ...prev };
          delete next[email];
          return next;
        });
      } else {
        this.emailCooldownSeconds.update((prev) => ({ ...prev, [email]: current - 1 }));
      }
    }, 1000);
  }
}
