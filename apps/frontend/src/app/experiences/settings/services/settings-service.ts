import { signal, Service } from '@angular/core';

import type { ReauthProofType, SettingsEntryType } from '../../../../../../../libs/common/src';

import { TRPCService } from '../../../services/api/trpc-service';

export type TenantSettingsSnapshot = Record<string, unknown>;

@Service()
export class SettingsService extends TRPCService<TenantSettingsSnapshot> {
  public readonly snapshotSignal = signal<TenantSettingsSnapshot>({});
  private readonly isPendingSignal = signal<boolean>(false);
  /** The request that `load` is waiting for, so that several callers share it. */
  private pendingLoad: Promise<TenantSettingsSnapshot> | undefined;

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
        // The password dialog shows a refused proof itself.
        { context: { skipErrorHandler: reauth !== undefined } },
      );
      this.snapshotSignal.set(data ?? {});
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  public async requestEmailVerification(email: string) {
    return this.api.settings.requestEmailVerification.mutate({ email });
  }

  public async getPhoneVerificationStatus() {
    return this.api.settings.getPhoneVerificationStatus.query();
  }

  public async requestPhoneVerification(phone: string) {
    return this.api.settings.requestPhoneVerification.mutate({ phone });
  }

  public async confirmPhoneVerification(code: string) {
    return this.api.settings.confirmPhoneVerification.mutate({ code });
  }

  public async verifySenderEmail(token: string) {
    return this.api.settings.verifySenderEmail.mutate({ token });
  }

  public async addVerifiedDomain(domain: string, linkSubdomain?: string) {
    this.isPendingSignal.set(true);
    try {
      const data = await this.api.settings.addVerifiedDomain.mutate({ domain, linkSubdomain });
      this.snapshotSignal.update((snap) => ({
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
      this.snapshotSignal.update((snap) => ({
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
      this.snapshotSignal.update((snap) => ({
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
      this.snapshotSignal.update((snap) => ({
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

  public async listApiKeys() {
    return this.api.settings.listApiKeys.query();
  }

  public async revokeApiKey(slot: number) {
    return this.api.settings.revokeApiKey.mutate({ slot });
  }

  private async fetchSnapshot(context?: { skipErrorHandler: boolean }): Promise<TenantSettingsSnapshot> {
    this.isPendingSignal.set(true);
    try {
      const data = (await this.api.settings.getSnapshot.query(undefined, { context })) ?? {};
      this.snapshotSignal.set(data);
      return data;
    } finally {
      this.isPendingSignal.set(false);
    }
  }

  public snapshot(): TenantSettingsSnapshot {
    return this.snapshotSignal();
  }

  public pending(): boolean {
    return this.isPendingSignal();
  }
}
