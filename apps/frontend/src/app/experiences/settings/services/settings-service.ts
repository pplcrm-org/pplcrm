import { signal, Service } from '@angular/core';

import type {
  CustomDomainDetail,
  ReauthProofType,
  SettingsEntryType,
  WorkspaceAddressCheck,
  WorkspaceAddressDetail,
} from '../../../../../../../libs/common/src';

import { TRPCService } from '../../../services/api/trpc-service';

export type TenantSettingsSnapshot = Record<string, unknown>;

@Service()
export class SettingsService extends TRPCService {
  public readonly snapshotSignal = signal<TenantSettingsSnapshot>({});
  private readonly isPendingSignal = signal<boolean>(false);
  /** The request that `load` is waiting for, so that several callers share it. */
  private pendingLoad: Promise<TenantSettingsSnapshot> | undefined;
  /** Numbers the reads and the answers to changes, so that a late read cannot undo a newer answer. */
  private requestsStarted = 0;
  private newestAnswer = 0;

  public async load(force = false, context?: { skipErrorHandler: boolean }) {
    if (!force && Object.keys(this.snapshotSignal()).length) return this.snapshotSignal();

    if (!force && this.pendingLoad) {
      try {
        return await this.pendingLoad;
      } catch {
        // The other caller handles its own failure. This one asks for itself.
      }
    }

    const request = this.fetchSnapshot(context);
    this.pendingLoad = request;
    try {
      return await request;
    } finally {
      if (this.pendingLoad === request) this.pendingLoad = undefined;
    }
  }

  /**
   * Read the settings again, for a page that is being opened and must not show what this browser
   * read earlier in the session. A read that is already under way is new enough, so it is shared.
   */
  public async refresh(context?: { skipErrorHandler: boolean }): Promise<TenantSettingsSnapshot> {
    if (this.pendingLoad) {
      try {
        return await this.pendingLoad;
      } catch {
        // The other caller handles its own failure. This one asks for itself.
      }
    }
    return this.load(true, context);
  }

  /**
   * Load settings a page can do without. A failure is not reported: every reader has a default, and
   * the next page that needs the settings asks again.
   */
  public async loadOptional(): Promise<void> {
    try {
      await this.load(false, { skipErrorHandler: true });
    } catch (err) {
      console.error('Failed to load workspace settings', err);
    }
  }

  public getValue<T = unknown>(key: string, fallback: T): T;
  public getValue<T = unknown>(key: string): T | undefined;
  public getValue<T = unknown>(key: string, fallback?: T) {
    const value = this.snapshotSignal()[key];
    return (value === undefined ? fallback : (value as T)) ?? fallback;
  }

  /** `reauth` is needed only to turn off two-factor sign-in for the workspace; see `ReauthService.confirm`. */
  public async upsert(entries: SettingsEntryType[], reauth?: ReauthProofType) {
    if (!entries.length) return this.snapshotSignal();

    this.isPendingSignal.set(true);
    try {
      const data = await this.api.settings.upsert.mutate(
        { entries, reauth },
        // Every caller shows a failed save itself, and so does the password dialog.
        { context: { skipErrorHandler: true } },
      );
      this.takeChange(() => data ?? {});
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  public async requestEmailVerification(email: string) {
    return this.api.settings.requestEmailVerification.mutate({ email });
  }

  public async getPhoneVerificationStatus(context?: { skipErrorHandler: boolean }) {
    return this.api.settings.getPhoneVerificationStatus.query(undefined, { context });
  }

  public async requestPhoneVerification(phone: string) {
    return this.api.settings.requestPhoneVerification.mutate({ phone });
  }

  public async confirmPhoneVerification(code: string) {
    return this.api.settings.confirmPhoneVerification.mutate({ code });
  }

  /** The workspace's web address, its former ones and how many changes are left. */
  public getWorkspaceAddress(context?: { skipErrorHandler: boolean }): Promise<WorkspaceAddressDetail> {
    return this.api.settings.getWorkspaceAddress.query(undefined, { context });
  }

  /** Whether this workspace could change to the address. Asked while it is typed, so a failure is not reported. */
  public checkWorkspaceAddress(slug: string): Promise<WorkspaceAddressCheck> {
    return this.api.settings.checkWorkspaceAddress.query({ slug }, { context: { skipErrorHandler: true } });
  }

  public changeWorkspaceAddress(slug: string): Promise<WorkspaceAddressDetail> {
    return this.api.settings.changeWorkspaceAddress.mutate({ slug }, { context: { skipErrorHandler: true } });
  }

  /** The Custom domain add-on and the workspace's own domain. */
  public getCustomDomain(context?: { skipErrorHandler: boolean }): Promise<CustomDomainDetail> {
    return this.api.settings.getCustomDomain.query(undefined, { context });
  }

  public connectCustomDomain(domain: string): Promise<CustomDomainDetail> {
    return this.api.settings.connectCustomDomain.mutate({ domain }, { context: { skipErrorHandler: true } });
  }

  public disconnectCustomDomain(): Promise<CustomDomainDetail> {
    return this.api.settings.disconnectCustomDomain.mutate(undefined, { context: { skipErrorHandler: true } });
  }

  /** Starts buying the add-on: the address of the Stripe page to pay on. */
  public startCustomDomainAddon(): Promise<{ url: string }> {
    return this.api.billing.startCustomDomainAddon.mutate(undefined, { context: { skipErrorHandler: true } });
  }

  public cancelCustomDomainAddon(): Promise<{ endsAt: string | null }> {
    return this.api.billing.cancelCustomDomainAddon.mutate(undefined, { context: { skipErrorHandler: true } });
  }

  public resumeCustomDomainAddon(): Promise<void> {
    return this.api.billing.resumeCustomDomainAddon.mutate(undefined, { context: { skipErrorHandler: true } });
  }

  /** Brings the plan and the add-ons in step with Stripe, for someone who has just paid. */
  public async syncBilling(): Promise<void> {
    await this.api.billing.syncSubscription.mutate(undefined, { context: { skipErrorHandler: true } });
  }

  public async verifySenderEmail(token: string) {
    return this.api.settings.verifySenderEmail.mutate({ token });
  }

  public async addVerifiedDomain(domain: string, linkSubdomain?: string) {
    this.isPendingSignal.set(true);
    try {
      const data = await this.api.settings.addVerifiedDomain.mutate({ domain, linkSubdomain });
      this.takeChange((snap) => ({
        ...snap,
        'communications.verified_domains': data,
      }));
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  /** Move a domain's click-tracking CNAME to a different label — the way out of a collision at
   * the default `email.<domain>`. */
  public async setLinkSubdomain(domain: string, subdomain: string) {
    this.isPendingSignal.set(true);
    try {
      const data = await this.api.settings.setLinkSubdomain.mutate({ domain, subdomain });
      this.takeChange((snap) => ({
        ...snap,
        'communications.verified_domains': data,
      }));
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  public async verifyVerifiedDomain(domain: string) {
    this.isPendingSignal.set(true);
    try {
      const data = await this.api.settings.verifyVerifiedDomain.mutate({ domain });
      this.takeChange((snap) => ({
        ...snap,
        'communications.verified_domains': data,
      }));
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  public async deleteVerifiedDomain(domain: string) {
    this.isPendingSignal.set(true);
    try {
      const data = await this.api.settings.deleteVerifiedDomain.mutate({ domain });
      this.takeChange((snap) => ({
        ...snap,
        'communications.verified_domains': data,
      }));
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  public async createApiKey() {
    return this.api.settings.createApiKey.mutate();
  }

  public async listApiKeys(context?: { skipErrorHandler: boolean }) {
    return this.api.settings.listApiKeys.query(undefined, { context });
  }

  public async revokeApiKey(slot: number) {
    return this.api.settings.revokeApiKey.mutate({ slot });
  }

  private async fetchSnapshot(context?: { skipErrorHandler: boolean }): Promise<TenantSettingsSnapshot> {
    const request = ++this.requestsStarted;
    this.isPendingSignal.set(true);
    try {
      const data = (await this.api.settings.getSnapshot.query(undefined, { context })) ?? {};
      // A change was answered, or a later read was, while this read was under way: that is newer.
      if (request < this.newestAnswer) return this.snapshotSignal();
      this.newestAnswer = request;
      this.snapshotSignal.set(data);
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  /** Show what the server answered to a change. Reads that began before it are out of date from here on. */
  private takeChange(next: (current: TenantSettingsSnapshot) => TenantSettingsSnapshot): void {
    this.newestAnswer = ++this.requestsStarted;
    this.snapshotSignal.update(next);
  }

  public snapshot(): TenantSettingsSnapshot {
    return this.snapshotSignal();
  }

  public pending(): boolean {
    return this.isPendingSignal();
  }
}
