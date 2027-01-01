import { TRPCError } from '@trpc/server';
import { MFA_REQUIRED_SETTING_KEY } from '../../../../../../libs/common/src';
import type { IAuthKeyPayload, ReauthProofType, SettingsEntryType } from '../../../../../../libs/common/src';

import { BaseController } from '../../lib/base.controller';
import { sharedSendingAddressFor } from '../../lib/mail/shared-sending-domain';
import {
  isSendableFromAddress,
  loadFromAddressPolicy,
  unsendableFromAddressMessage,
} from '../../lib/mail/from-address-policy';
import { assertReauthenticated } from '../auth/reauth';
import { DEMO_MANIFEST_SETTINGS_KEY } from '../../lib/demo-manifest';
import { WORKSPACE_CURRENCY_SETTING } from '../../lib/workspace-currency';
import { assertGiftCurrencyMayChange } from '../donations/gift-currency';
import {
  STRIPE_ACCOUNT_ID_KEY,
  STRIPE_ACCOUNT_STATUS_KEY,
  STRIPE_PREVIOUS_ACCOUNT_IDS_KEY,
} from '../donations/stripe-connect';

/** Server-managed settings keys that must never be written via the public upsert: the
 * verified sender/domain lists back the newsletter send guards, the Stripe Connect account
 * id/status back the donations fail-closed gate, and the demo manifest drives demo-data
 * deletion. A direct write to any of them is a guard bypass or data corruption. */
/** Read-only key the snapshot derives (tenant slug + platform domain); never a stored row. */
export const PLATFORM_FROM_EMAIL_KEY = 'communications.platform_from_email';

const SERVER_MANAGED_SETTINGS_MESSAGES: Record<string, string> = {
  'communications.verified_emails': 'Verified emails list cannot be modified directly.',
  [PLATFORM_FROM_EMAIL_KEY]: 'Your pplCRM sending address is assigned automatically.',
  'communications.verified_domains': 'Verified domains list cannot be modified directly.',
  [STRIPE_ACCOUNT_ID_KEY]: 'Stripe connection settings cannot be modified directly.',
  [STRIPE_ACCOUNT_STATUS_KEY]: 'Stripe connection settings cannot be modified directly.',
  // Decides which workspace receives a disconnected account's refunds and chargebacks.
  [STRIPE_PREVIOUS_ACCOUNT_IDS_KEY]: 'Stripe connection settings cannot be modified directly.',
  [DEMO_MANIFEST_SETTINGS_KEY]: 'This setting is managed by pplCRM and cannot be modified directly.',
  // The workspace's own SendGrid credentials. Nothing writes these today (whitelabel provisioning
  // reads them; see resolveWhitelabelCredentials), and they must stay that way while every member
  // can read the whole settings snapshot: an admin who could write the API key here would be
  // planting a readable credential, and pointing sends at an attacker-controlled key is a
  // send-guard bypass. If tenant-supplied credentials are ever supported, give them a write path
  // that stores them outside the snapshot rather than removing these two lines.
  'communications.sendgrid_api_key': 'SendGrid credentials cannot be set here.',
  'communications.sendgrid_subuser_username': 'SendGrid credentials cannot be set here.',
};
import { SettingsRepo } from './repositories/settings.repo';
import { SettingsTenantRepo } from './repositories/settings-tenant.repo';
import { CurrentCampaignService } from './services/current-campaign.service';
import { ApiKeysService } from './services/api-keys.service';
import { SenderVerificationService } from './services/sender-verification.service';
import { VerifiedDomainsService } from './services/verified-domains.service';
import { CustomDomainService } from './services/custom-domain.service';
import { WorkspaceAddressService } from './services/workspace-address.service';

export class SettingsController extends BaseController<'settings', SettingsRepo> {
  private readonly tenantRepo = new SettingsTenantRepo();
  private readonly currentCampaign: CurrentCampaignService;
  private readonly senderVerification: SenderVerificationService;
  private readonly verifiedDomains: VerifiedDomainsService;
  private readonly apiKeys: ApiKeysService;
  private readonly workspaceAddress: WorkspaceAddressService;
  private readonly customDomain: CustomDomainService;

  constructor() {
    super(new SettingsRepo());
    this.currentCampaign = new CurrentCampaignService(this.getRepo());
    const deps = { repo: this.getRepo(), tenantRepo: this.tenantRepo, userActivity: this.userActivity };
    this.senderVerification = new SenderVerificationService(deps);
    this.verifiedDomains = new VerifiedDomainsService(deps);
    this.apiKeys = new ApiKeysService(deps);
    this.workspaceAddress = new WorkspaceAddressService(deps);
    this.customDomain = new CustomDomainService(deps);
  }

  public getWorkspaceAddress(auth: IAuthKeyPayload) {
    return this.workspaceAddress.getDetail(auth);
  }

  public checkWorkspaceAddress(auth: IAuthKeyPayload, slug: string) {
    return this.workspaceAddress.check(auth, slug);
  }

  public changeWorkspaceAddress(auth: IAuthKeyPayload, slug: string) {
    return this.workspaceAddress.change(auth, slug);
  }

  public getCustomDomain(auth: IAuthKeyPayload) {
    return this.customDomain.getDetail(auth);
  }

  public connectCustomDomain(auth: IAuthKeyPayload, domain: string) {
    return this.customDomain.connect(auth, domain);
  }

  public disconnectCustomDomain(auth: IAuthKeyPayload) {
    return this.customDomain.disconnect(auth);
  }

  public async getCurrentCampaignId(auth: IAuthKeyPayload) {
    return this.currentCampaign.getCurrentCampaignId(auth);
  }

  public async getSnapshot(auth: IAuthKeyPayload) {
    const rows = await this.getRepo().getAllForTenant(auth.tenant_id);

    const snapshot = rows.reduce<Record<string, unknown>>((acc, row) => {
      acc[row.key] = row.value;
      return acc;
    }, {});

    // Derived, not stored: this tenant's address on the platform sending domain. It comes from the
    // tenant slug plus server config, neither of which the client can see, and it has to appear
    // alongside the verified addresses so the From picker can offer exactly what the save
    // validation and the send guard will accept. Null when the feature is off.
    const tenant = await this.tenantRepo.findIdentity(auth.tenant_id);
    snapshot[PLATFORM_FROM_EMAIL_KEY] = sharedSendingAddressFor(tenant?.slug ?? null);

    // Signup stores the name on the workspace and writes no setting. Public pages already fall back
    // to it (publicOrgName), so the settings page must not show an empty box for the same name.
    const storedName = snapshot['organization.name'];
    if (tenant?.name && !(typeof storedName === 'string' && storedName.trim())) {
      snapshot['organization.name'] = tenant.name;
    }

    return snapshot;
  }

  public async upsert(auth: IAuthKeyPayload, entries: SettingsEntryType[], reauth?: ReauthProofType) {
    // 1. Block direct updates to server-managed keys (SERVER_MANAGED_SETTINGS_MESSAGES).
    //    Ordinary workspace settings are deliberately NOT demo-gated — the demo guard covers
    //    only outward-facing actions (verification, sync, sending, invites, Stripe Connect).
    for (const entry of entries) {
      const blockedMessage = SERVER_MANAGED_SETTINGS_MESSAGES[entry.key];
      if (blockedMessage) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: blockedMessage });
      }
    }

    // 2. Validate default from and reply-to emails
    const defaultFromEntry = entries.find((e) => e.key === 'communications.default_from_email');
    const replyToEntry = entries.find((e) => e.key === 'communications.reply_to');

    if (defaultFromEntry || replyToEntry) {
      const snapshot = await this.getSnapshot(auth);
      const verifiedEmailsRaw = snapshot['communications.verified_emails'];
      const verifiedEmails = Array.isArray(verifiedEmailsRaw)
        ? verifiedEmailsRaw.map((e) => String(e).toLowerCase().trim())
        : [];

      if (defaultFromEntry && typeof defaultFromEntry.value === 'string') {
        const val = defaultFromEntry.value.toLowerCase().trim();
        // The shared From-address rule (lib/mail/from-address-policy.ts), which the newsletter
        // send gate applies to a newsletter's own From address as well — not the weaker "is it in
        // verified_emails" test this used to apply. Single-sender verification proves the address
        // is yours; it does NOT make bulk mail from it deliverable, because DMARC aligns on the
        // DOMAIN. Accepting a verified Gmail here produced the worst possible shape: configured,
        // verified, and then refused at the moment of sending. Refuse it at the point of choice
        // instead, and name both real ways forward.
        const policy = await loadFromAddressPolicy(this.getRepo().db, auth.tenant_id);
        if (val && !isSendableFromAddress(val, policy)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: unsendableFromAddressMessage(val, policy) });
        }
      }

      if (replyToEntry && typeof replyToEntry.value === 'string') {
        const val = replyToEntry.value.toLowerCase().trim();
        if (val && !verifiedEmails.includes(val)) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Verify this email address before you use it as the Reply-to address.',
          });
        }
      }
    }

    // 3. Gifts and the contribution limit are in the workspace currency, so it stays while there are gifts.
    const currencyEntry = entries.find((entry) => entry.key === WORKSPACE_CURRENCY_SETTING);
    if (currencyEntry) await assertGiftCurrencyMayChange(this.getRepo(), auth.tenant_id, currencyEntry.value);

    // 4. Turning off two-factor for the whole workspace needs the password or a passkey again. Last,
    //    so that a save refused for another reason does not use up a passkey answer.
    await this.assertMayChangeMfaRequirement(auth, entries, reauth);

    await this.getRepo().upsertMany({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      entries: entries.map((entry) => ({
        key: entry.key,
        value: entry.value,
      })),
    });

    return this.getSnapshot(auth);
  }

  private async assertMayChangeMfaRequirement(
    auth: IAuthKeyPayload,
    entries: SettingsEntryType[],
    reauth: ReauthProofType | undefined,
  ): Promise<void> {
    // Sign-in reads anything other than `true` as "not required".
    const turnsOff = entries.some((entry) => entry.key === MFA_REQUIRED_SETTING_KEY && entry.value !== true);
    if (!turnsOff) return;
    const stored = await this.getRepo().getByKey({ tenant_id: auth.tenant_id, key: MFA_REQUIRED_SETTING_KEY });
    if (stored?.value !== true) return;
    await assertReauthenticated(auth, 'turn-off-workspace-two-factor', reauth);
  }

  public getPhoneVerificationStatus(auth: IAuthKeyPayload) {
    return this.senderVerification.getPhoneVerificationStatus(auth);
  }

  public requestPhoneVerification(auth: IAuthKeyPayload, phone: string) {
    return this.senderVerification.requestPhoneVerification(auth, phone);
  }

  public confirmPhoneVerification(auth: IAuthKeyPayload, code: string) {
    return this.senderVerification.confirmPhoneVerification(auth, code);
  }

  public requestEmailVerification(auth: IAuthKeyPayload, email: string) {
    return this.senderVerification.requestEmailVerification(auth, email);
  }

  public verifySenderEmail(token: string) {
    return this.senderVerification.verifySenderEmail(token);
  }

  public addVerifiedDomain(auth: IAuthKeyPayload, domain: string, linkSubdomain?: string) {
    return this.verifiedDomains.addVerifiedDomain(auth, domain, linkSubdomain);
  }

  public setLinkSubdomain(auth: IAuthKeyPayload, domain: string, subdomain: string) {
    return this.verifiedDomains.setLinkSubdomain(auth, domain, subdomain);
  }

  public verifyVerifiedDomain(auth: IAuthKeyPayload, domain: string) {
    return this.verifiedDomains.verifyVerifiedDomain(auth, domain);
  }

  public deleteVerifiedDomain(auth: IAuthKeyPayload, domain: string) {
    return this.verifiedDomains.deleteVerifiedDomain(auth, domain);
  }

  public createApiKey(auth: IAuthKeyPayload) {
    return this.apiKeys.createApiKey(auth);
  }

  public listApiKeys(auth: IAuthKeyPayload) {
    return this.apiKeys.listApiKeys(auth);
  }

  public revokeApiKey(auth: IAuthKeyPayload, slot: number) {
    return this.apiKeys.revokeApiKey(auth, slot);
  }
}
