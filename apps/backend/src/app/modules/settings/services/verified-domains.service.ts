import type { Transaction } from 'kysely';
import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { DEFAULT_LINK_SUBDOMAIN, getPlanDef, isValidDnsLabel, normalizeDnsLabel } from '@common';
import { env } from '../../../../env';
import { BadRequestError, ConflictError, NotFoundError, TooManyRequestsError } from '../../../errors/app-errors';
import { SendGridWhitelabelService, isValidSendgridKey } from '../../../lib/mail/sendgrid-whitelabel.service';
import { assertPlanSelected } from '../../../lib/demo-guard';
import {
  DOMAIN_TAKEN_MESSAGE,
  PLATFORM_DOMAIN_MESSAGE,
  VERIFIED_DOMAINS_KEY,
  type VerifiedDomainEntry,
  isDomainHeldElsewhere,
  isPlatformDomain,
  lockDomainList,
  normalizeSendingDomain,
  withSendingDomainLock,
} from '../sending-domain-claims';
import { SettingsService } from './settings-service.base';
import {
  domainVerificationTimestamps,
  sweepVerificationThrottles,
  tenantDomainVerificationTimestamps,
} from './verification-throttles';

/** Verified sending domains: SendGrid domain authentication and click-tracking link branding. */
export class VerifiedDomainsService extends SettingsService {
  /**
   * Resolve the SendGrid credentials the domain-whitelabel operations must run under,
   * mirroring the newsletter send path (jobs/handlers/newsletter.handlers.ts): a
   * tenant-owned API key always wins, with operations running on-behalf-of the tenant's own
   * subuser. Without one, operations run on the PLATFORM key at the parent level — so every
   * tenant, including Free, gets real SendGrid DNS records and real DKIM instead of mock
   * records that can never authenticate their mail. `associateSubuser` is then the subuser
   * the tenant's mail actually flows through (their whitelabel subuser, or the shared
   * free-tier subuser on the Free plan); the created records must be associated with it or
   * subuser sends stay unsigned.
   */
  private async resolveWhitelabelCredentials(tenantId: string): Promise<{
    apiKey: string | undefined;
    subuser: string | undefined;
    associateSubuser: string | undefined;
  }> {
    const settingsRows = await this.getRepo().findByKeys(tenantId, [
      'communications.sendgrid_api_key',
      'communications.sendgrid_subuser_username',
    ]);

    const settingsMap: Record<string, unknown> = {};
    for (const row of settingsRows) {
      settingsMap[row.key] = row.value;
    }

    const rawKey = settingsMap['communications.sendgrid_api_key'];
    const rawSubuser = settingsMap['communications.sendgrid_subuser_username'];
    const ownApiKey = typeof rawKey === 'string' && rawKey.trim() !== '' ? rawKey : undefined;
    const ownSubuser = typeof rawSubuser === 'string' && rawSubuser.trim() !== '' ? rawSubuser : undefined;

    if (ownApiKey) {
      return { apiKey: ownApiKey, subuser: ownSubuser, associateSubuser: undefined };
    }

    const tenant = await this.tenantRepo.findSubscriptionPlan(tenantId);
    const planKey = getPlanDef(tenant?.subscription_plan)?.key ?? 'free';
    const associateSubuser = ownSubuser ?? (planKey === 'free' ? env.sendgridFreeTierSubuser : undefined);

    return { apiKey: env.sendgridApiKey, subuser: undefined, associateSubuser };
  }

  /**
   * Apply `change` to the workspace's domain list as it is now, and save it. `change` throws to save
   * nothing. Returns the list before and after.
   */
  private async changeDomainList(
    auth: IAuthKeyPayload,
    trx: Transaction<Models>,
    change: (current: VerifiedDomainEntry[]) => VerifiedDomainEntry[],
  ): Promise<{ previous: VerifiedDomainEntry[]; updated: VerifiedDomainEntry[] }> {
    const previous = await lockDomainList(trx, auth.tenant_id);
    const updated = change(previous);
    await this.getRepo().upsertMany(
      {
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        entries: [{ key: VERIFIED_DOMAINS_KEY, value: updated }],
      },
      trx,
    );
    return { previous, updated };
  }

  public async addVerifiedDomain(auth: IAuthKeyPayload, domain: string, linkSubdomain?: string) {
    await assertPlanSelected(this.getRepo().db, auth.tenant_id);
    const domainVal = normalizeSendingDomain(domain);
    if (isPlatformDomain(domainVal)) throw new BadRequestError(PLATFORM_DOMAIN_MESSAGE);
    const linkLabel = this.assertLinkSubdomain(linkSubdomain);

    const row = await this.getRepo().getByKey({
      tenant_id: auth.tenant_id,
      key: 'communications.verified_domains',
    });
    const currentList: VerifiedDomainEntry[] = Array.isArray(row?.value)
      ? (row?.value as unknown as VerifiedDomainEntry[])
      : [];

    if (currentList.some((d) => d.domain === domainVal)) {
      throw new BadRequestError('This domain is already added.');
    }

    // Checked before anything is created at SendGrid, and again under the lock when saving.
    const db = this.getRepo().db;
    const taken = await withSendingDomainLock(db, domainVal, (trx) =>
      isDomainHeldElsewhere(trx, auth.tenant_id, domainVal),
    );
    if (taken) throw new ConflictError(DOMAIN_TAKEN_MESSAGE);

    const creds = await this.resolveWhitelabelCredentials(auth.tenant_id);
    const sendgridSvc = new SendGridWhitelabelService();
    const domainAuth = await sendgridSvc.createDomainAuthentication(domainVal, creds.apiKey, creds.subuser);
    const linkBranding = await sendgridSvc
      .createLinkBranding(domainVal, creds.apiKey, creds.subuser, linkLabel)
      .catch(async (err: unknown) => {
        // SendGrid would refuse the next attempt if the first record stayed behind.
        await sendgridSvc.deleteDomainAuthentication(Number(domainAuth.id), creds.apiKey, creds.subuser);
        throw err;
      });

    // Platform-key mode: the records live at the parent level but the tenant's mail is sent
    // on-behalf-of a subuser — associate both with it. Failures are recorded and retried on
    // every verify, and verification never succeeds until the association holds.
    let subuserAssociated = false;
    if (creds.associateSubuser) {
      const domainOk = await sendgridSvc.associateDomainWithSubuser(
        domainAuth.id,
        creds.associateSubuser,
        creds.apiKey,
      );
      const linkOk = await sendgridSvc.associateLinkWithSubuser(linkBranding.id, creds.associateSubuser, creds.apiKey);
      subuserAssociated = domainOk && linkOk;
    }

    const newEntry: VerifiedDomainEntry = {
      domain: domainVal,
      status: 'pending',
      spf: false,
      dkim: false,
      dmarc: false,
      domainAuthId: domainAuth.id,
      linkBrandingId: linkBranding.id,
      linkSubdomain: linkBranding.subdomain || linkLabel,
      domainAuthDns: domainAuth.dns,
      linkBrandingDns: linkBranding.dns,
      linkBranded: false,
      ...(creds.associateSubuser ? { subuserAssociated } : {}),
    };

    try {
      return await withSendingDomainLock(db, domainVal, async (trx) => {
        if (await isDomainHeldElsewhere(trx, auth.tenant_id, domainVal)) throw new ConflictError(DOMAIN_TAKEN_MESSAGE);
        const { updated } = await this.changeDomainList(auth, trx, (current) => {
          if (current.some((d) => d.domain === domainVal)) throw new BadRequestError('This domain is already added.');
          return [...current, newEntry];
        });
        return updated;
      });
    } catch (err) {
      // Not saved, for example because it was added elsewhere while SendGrid was answering: do not
      // leave our records behind.
      await sendgridSvc.deleteDomainAuthentication(Number(domainAuth.id), creds.apiKey, creds.subuser);
      await sendgridSvc.deleteLinkBranding(Number(linkBranding.id), creds.apiKey, creds.subuser);
      throw err;
    }
  }

  /** Validates a caller-supplied click-tracking label, falling back to the default. */
  private assertLinkSubdomain(value: string | undefined): string {
    if (value == null || value.trim() === '') return DEFAULT_LINK_SUBDOMAIN;
    const label = normalizeDnsLabel(value);
    if (!isValidDnsLabel(label)) {
      throw new BadRequestError(
        'The link subdomain can have only lowercase letters, numbers and hyphens, with no dots, ' +
          'and it can’t start or end with a hyphen.',
      );
    }
    return label;
  }

  /**
   * Move a domain's click-tracking CNAME to a different label.
   *
   * The collision that makes this necessary is usually discovered *after* the domain is added —
   * you find out `email.<domain>` is taken when you go to create the record. Without this the only
   * way out is deleting the whole domain and starting over, which also throws away a
   * possibly-already-validated DKIM setup.
   *
   * Recreates only the link branding: the old SendGrid record is deleted (an abandoned one would
   * keep answering for a host the tenant no longer points at us) and the domain drops back to
   * pending, since the new CNAME cannot be in DNS yet.
   */
  public async setLinkSubdomain(auth: IAuthKeyPayload, domain: string, subdomain: string) {
    await assertPlanSelected(this.getRepo().db, auth.tenant_id);
    const domainVal = domain.toLowerCase().trim();
    const linkLabel = this.assertLinkSubdomain(subdomain);

    const row = await this.getRepo().getByKey({
      tenant_id: auth.tenant_id,
      key: 'communications.verified_domains',
    });
    if (!row || !Array.isArray(row.value)) {
      throw new NotFoundError('We couldn’t find that domain. It may have been removed.');
    }

    const currentList = row.value as unknown as VerifiedDomainEntry[];
    const domainEntry = currentList.find((d) => d.domain === domainVal);
    if (!domainEntry) {
      throw new NotFoundError(`We couldn’t find ${domainVal} among your domains. It may have been removed.`);
    }

    const currentLabel = domainEntry.linkSubdomain ?? DEFAULT_LINK_SUBDOMAIN;
    if (currentLabel === linkLabel) {
      return currentList;
    }

    const creds = await this.resolveWhitelabelCredentials(auth.tenant_id);
    const sendgridSvc = new SendGridWhitelabelService();

    const linkBranding = await sendgridSvc.createLinkBranding(domainVal, creds.apiKey, creds.subuser, linkLabel);

    const linkOk = creds.associateSubuser
      ? await sendgridSvc.associateLinkWithSubuser(linkBranding.id, creds.associateSubuser, creds.apiKey)
      : false;

    const { previous, updated: updatedList } = await this.getRepo()
      .db.transaction()
      .execute((trx) =>
        this.changeDomainList(auth, trx, (current) => {
          if (!current.some((d) => d.domain === domainVal)) {
            throw new NotFoundError(`We couldn’t find ${domainVal} among your domains. It may have been removed.`);
          }
          return current.map((d) =>
            d.domain === domainVal
              ? {
                  ...d,
                  linkBrandingId: linkBranding.id,
                  linkSubdomain: linkBranding.subdomain || linkLabel,
                  linkBrandingDns: linkBranding.dns,
                  linkBranded: false,
                  status: 'pending',
                  ...(creds.associateSubuser ? { subuserAssociated: d.subuserAssociated === true && linkOk } : {}),
                }
              : d,
          );
        }),
      )
      .catch(async (err: unknown) => {
        await sendgridSvc.deleteLinkBranding(Number(linkBranding.id), creds.apiKey, creds.subuser);
        throw err;
      });

    // Only once the replacement is saved — a failed create would otherwise leave the tenant with
    // no link branding at all and a domain that can never verify.
    const replacedId = previous.find((d) => d.domain === domainVal)?.linkBrandingId;
    if (replacedId) {
      await sendgridSvc.deleteLinkBranding(Number(replacedId), creds.apiKey, creds.subuser);
    }

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'settings',
      metadata: { action: 'link_subdomain_changed', domain: domainVal, from: currentLabel, to: linkLabel },
    });

    return updatedList;
  }

  public async verifyVerifiedDomain(auth: IAuthKeyPayload, domain: string) {
    await assertPlanSelected(this.getRepo().db, auth.tenant_id);
    const domainVal = domain.toLowerCase().trim();
    const rateLimitKey = `${auth.tenant_id}:${domainVal}`;
    const now = Date.now();
    sweepVerificationThrottles(now);

    // 1. Per-domain verification check limit: max once per minute
    const lastRequest = domainVerificationTimestamps.get(rateLimitKey);
    if (lastRequest && now - lastRequest < 60000) {
      const remainingSeconds = Math.ceil((60000 - (now - lastRequest)) / 1000);
      throw new TooManyRequestsError(`Wait ${remainingSeconds} seconds before you verify this domain again.`);
    }

    // 2. Tenant-wide domain verification limit: max 5 checks per minute
    let tenantRequests = tenantDomainVerificationTimestamps.get(auth.tenant_id) || [];
    tenantRequests = tenantRequests.filter((t) => now - t < 60000);
    if (tenantRequests.length >= 5) {
      throw new TooManyRequestsError('You can verify up to 5 domains in a minute. Wait a minute, then try again.');
    }

    const row = await this.getRepo().getByKey({
      tenant_id: auth.tenant_id,
      key: 'communications.verified_domains',
    });

    if (!row || !Array.isArray(row.value)) {
      throw new NotFoundError('We couldn’t find that domain. It may have been removed.');
    }

    const currentList = row.value as unknown as VerifiedDomainEntry[];
    const domainEntry = currentList.find((d) => d.domain === domainVal);

    if (!domainEntry) {
      throw new NotFoundError(`We couldn’t find ${domainVal} among your domains. It may have been removed.`);
    }

    // Record timestamps if validation can proceed
    tenantRequests.push(now);
    tenantDomainVerificationTimestamps.set(auth.tenant_id, tenantRequests);
    domainVerificationTimestamps.set(rateLimitKey, now);

    // Resolve credentials the same way the send path does (tenant key, else platform key).
    const creds = await this.resolveWhitelabelCredentials(auth.tenant_id);
    const apiKey = creds.apiKey;
    const subuser = creds.subuser;
    const hasValidKey = isValidSendgridKey(apiKey);

    const sendgridSvc = new SendGridWhitelabelService();

    // Platform-key mode: if the add-time subuser association failed (SendGrid hiccup), retry
    // it here — the domain must not verify while subuser sends would go out unsigned.
    let subuserAssociated = domainEntry.subuserAssociated === true;
    if (hasValidKey && creds.associateSubuser && !subuserAssociated) {
      const domainOk = domainEntry.domainAuthId
        ? await sendgridSvc.associateDomainWithSubuser(Number(domainEntry.domainAuthId), creds.associateSubuser, apiKey)
        : false;
      const linkOk = domainEntry.linkBrandingId
        ? await sendgridSvc.associateLinkWithSubuser(Number(domainEntry.linkBrandingId), creds.associateSubuser, apiKey)
        : false;
      subuserAssociated = domainOk && linkOk;
    }
    // Association is only load-bearing in platform-key mode with a real key; elsewhere the
    // records already live where the mail is sent from.
    const subuserOk = !hasValidKey || !creds.associateSubuser || subuserAssociated;

    let spfVerified = false;
    let dkimVerified = false;
    let linkBranded = false;
    let dmarcVerified = false;

    // Check with SendGrid if IDs are present
    if (domainEntry.domainAuthId) {
      const authRes = await sendgridSvc.validateDomainAuthentication(Number(domainEntry.domainAuthId), apiKey, subuser);
      spfVerified = !!authRes.validationResults?.['mail_cname'];
      dkimVerified = !!authRes.validationResults?.['dkim1'] && !!authRes.validationResults?.['dkim2'];
    }

    if (domainEntry.linkBrandingId) {
      linkBranded = await sendgridSvc.validateLinkBranding(Number(domainEntry.linkBrandingId), apiKey, subuser);
    }

    // Check DMARC via live DNS check
    dmarcVerified = await sendgridSvc.verifyDmarc(domainVal);

    // No valid SendGrid key: fall back to live CNAME checks so a correctly configured domain
    // can still verify against real DNS. Auto-passing every check is a local-dev convenience
    // behind an EXPLICIT opt-in (ALLOW_MOCK_DOMAIN_VERIFICATION=true) — a missing or
    // misconfigured key in a real deploy must not silently mark domains verified and open
    // the send guards (fail closed, same rule as ALLOW_MOCK_PAYMENTS).
    if (!hasValidKey) {
      const realSpf = await sendgridSvc.verifyCname(
        domainEntry.domainAuthDns?.['mail_cname']?.host || '',
        domainEntry.domainAuthDns?.['mail_cname']?.data,
      );
      const realDkim1 = await sendgridSvc.verifyCname(
        domainEntry.domainAuthDns?.['dkim1']?.host || '',
        domainEntry.domainAuthDns?.['dkim1']?.data,
      );
      const realDkim2 = await sendgridSvc.verifyCname(
        domainEntry.domainAuthDns?.['dkim2']?.host || '',
        domainEntry.domainAuthDns?.['dkim2']?.data,
      );
      const realLink = await sendgridSvc.verifyCname(
        domainEntry.linkBrandingDns?.['domain']?.host || '',
        domainEntry.linkBrandingDns?.['domain']?.data,
      );

      const mockPass = env.allowMockDomainVerification;
      spfVerified = realSpf || mockPass;
      dkimVerified = (realDkim1 && realDkim2) || mockPass;
      linkBranded = realLink || mockPass;
      dmarcVerified = dmarcVerified || mockPass;
    }

    const withResults = (d: VerifiedDomainEntry): VerifiedDomainEntry => {
      if (d.domain === domainVal) {
        // DMARC is recommended but not required for verified status: the sending records
        // (SPF + DKIM + link branding) authenticate the mail; DMARC is the tenant's own
        // anti-spoofing policy and must not block their ability to send. The subuser
        // association IS required (platform-key mode) — without it the DNS can be perfect
        // and the tenant's mail still goes out unsigned.
        const isVerified = spfVerified && dkimVerified && linkBranded && subuserOk;
        return {
          ...d,
          spf: spfVerified,
          dkim: dkimVerified,
          dmarc: dmarcVerified,
          linkBranded,
          ...(creds.associateSubuser ? { subuserAssociated } : {}),
          status: isVerified ? 'verified' : 'pending',
          domainAuthDns: {
            ...d.domainAuthDns,
            mail_cname: d.domainAuthDns?.['mail_cname']
              ? { ...d.domainAuthDns['mail_cname'], valid: spfVerified }
              : undefined,
            dkim1: d.domainAuthDns?.['dkim1'] ? { ...d.domainAuthDns['dkim1'], valid: dkimVerified } : undefined,
            dkim2: d.domainAuthDns?.['dkim2'] ? { ...d.domainAuthDns['dkim2'], valid: dkimVerified } : undefined,
          },
          linkBrandingDns: {
            ...d.linkBrandingDns,
            domain: d.linkBrandingDns?.['domain'] ? { ...d.linkBrandingDns['domain'], valid: linkBranded } : undefined,
          },
        };
      }
      return d;
    };

    return withSendingDomainLock(this.getRepo().db, domainVal, async (trx) => {
      // Two workspaces could both hold a domain added before this rule. Only the first to verify keeps it.
      if (await isDomainHeldElsewhere(trx, auth.tenant_id, domainVal, true)) {
        throw new ConflictError(DOMAIN_TAKEN_MESSAGE);
      }
      const { updated } = await this.changeDomainList(auth, trx, (current) => {
        const entry = current.find((d) => d.domain === domainVal);
        if (!entry)
          throw new NotFoundError(`We couldn’t find ${domainVal} among your domains. It may have been removed.`);
        // Its SendGrid records were replaced during the check, so these results are about the old ones.
        const isSameRecords =
          entry.domainAuthId === domainEntry.domainAuthId && entry.linkBrandingId === domainEntry.linkBrandingId;
        return isSameRecords ? current.map(withResults) : current;
      });
      return updated;
    });
  }

  public async deleteVerifiedDomain(auth: IAuthKeyPayload, domain: string) {
    await assertPlanSelected(this.getRepo().db, auth.tenant_id);
    const domainVal = domain.toLowerCase().trim();

    const row = await this.getRepo().getByKey({
      tenant_id: auth.tenant_id,
      key: 'communications.verified_domains',
    });

    if (!row || !Array.isArray(row.value)) {
      throw new NotFoundError('We couldn’t find that domain. It may have been removed.');
    }

    const currentList = row.value as unknown as VerifiedDomainEntry[];
    const domainEntry = currentList.find((d) => d.domain === domainVal);

    if (!domainEntry) {
      throw new NotFoundError(`We couldn’t find ${domainVal} among your domains. It may have been removed.`);
    }

    // Resolve credentials the same way add/verify do, so the delete reaches the SendGrid
    // account the records were actually created under.
    const creds = await this.resolveWhitelabelCredentials(auth.tenant_id);

    const sendgridSvc = new SendGridWhitelabelService();

    // Delete from SendGrid
    if (domainEntry.domainAuthId) {
      await sendgridSvc.deleteDomainAuthentication(Number(domainEntry.domainAuthId), creds.apiKey, creds.subuser);
    }
    if (domainEntry.linkBrandingId) {
      await sendgridSvc.deleteLinkBranding(Number(domainEntry.linkBrandingId), creds.apiKey, creds.subuser);
    }

    // The From/reply-to pickers only ever offer addresses on a verified domain (DMARC needs
    // the domain, not just the address). Removing the domain out from under a stored choice
    // would otherwise surface as a send-guard failure at the next newsletter instead of here.
    const addressOnRemovedDomain = (value: unknown): boolean =>
      typeof value === 'string' && value.toLowerCase().trim().split('@')[1] === domainVal;

    const { previous, updated: updatedList } = await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        const lists = await this.changeDomainList(auth, trx, (current) =>
          current.filter((d) => d.domain !== domainVal),
        );
        const rows = await this.getRepo().findByKeys(
          auth.tenant_id,
          ['communications.default_from_email', 'communications.reply_to', 'communications.verified_emails'],
          trx,
        );
        const stored = new Map(rows.map((r) => [r.key, r.value as unknown]));
        const entries: { key: string; value: unknown }[] = [];
        if (addressOnRemovedDomain(stored.get('communications.default_from_email'))) {
          entries.push({ key: 'communications.default_from_email', value: '' });
        }
        if (addressOnRemovedDomain(stored.get('communications.reply_to'))) {
          entries.push({ key: 'communications.reply_to', value: '' });
        }
        // Click-verified addresses on the removed domain go too. Leaving them made the pickers and the
        // send worker's re-check treat the address as still usable after its domain — the thing DMARC
        // actually aligns on — was deleted, including mid-send (REVIEW6 T2-9).
        const verifiedEmails = stored.get('communications.verified_emails');
        if (Array.isArray(verifiedEmails)) {
          const remaining = verifiedEmails.filter((entry) => !addressOnRemovedDomain(entry));
          if (remaining.length !== verifiedEmails.length) {
            entries.push({ key: 'communications.verified_emails', value: remaining });
          }
        }
        await this.getRepo().upsertMany({ tenant_id: auth.tenant_id, user_id: auth.user_id, entries }, trx);
        return lists;
      });

    // Its SendGrid records may have been replaced while the old ones were being deleted. The entry
    // that was removed names the current ones, and nothing else does any more.
    const removed = previous.find((d) => d.domain === domainVal);
    if (removed?.domainAuthId && removed.domainAuthId !== domainEntry.domainAuthId) {
      await sendgridSvc.deleteDomainAuthentication(Number(removed.domainAuthId), creds.apiKey, creds.subuser);
    }
    if (removed?.linkBrandingId && removed.linkBrandingId !== domainEntry.linkBrandingId) {
      await sendgridSvc.deleteLinkBranding(Number(removed.linkBrandingId), creds.apiKey, creds.subuser);
    }
    return updatedList;
  }
}
