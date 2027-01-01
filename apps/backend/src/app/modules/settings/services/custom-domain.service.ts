import { sql } from 'kysely';

import {
  CUSTOM_DOMAIN_TAKEN_MESSAGE,
  customDomainAddonIsOn,
  customDomainPriceLabel,
  getPlanDef,
  hasSettledPlan,
  PLANS_BY_KEY,
  type CustomDomainDetail,
  type IAuthKeyPayload,
} from '../../../../../../../libs/common/src';
import { env } from '../../../../env';
import { ConflictError, NotFoundError, PreconditionFailedError } from '../../../errors/app-errors';
import { isCloudflareConfigured } from '../../../lib/cloudflare-custom-hostnames';
import {
  clearCustomDomain,
  domainDetail,
  findCustomDomainHolder,
  readCustomDomain,
  recordNamesWorkspace,
  refreshCustomDomain,
  registerHostname,
  removeCustomDomain,
  type StoredCustomDomain,
} from '../../../lib/custom-domain';
import { isMockMode } from '../../../lib/stripe-platform-client';
import { logger } from '../../../logger';
import { SettingsService } from './settings-service.base';

/**
 * The workspace's own domain for its public pages (libs/common/src/lib/custom-domain.ts): what Workspace
 * settings shows, connecting a domain and disconnecting it. Buying and ending the add-on that allows one
 * is in modules/billing/custom-domain-addon.ts.
 */
export class CustomDomainService extends SettingsService {
  /** What the page shows. A domain that is still pending is asked about at Cloudflare first. */
  public async getDetail(auth: IAuthKeyPayload): Promise<CustomDomainDetail> {
    const db = this.getRepo().db;
    // `tenants` is read by its own key, as everywhere: the row is the workspace.
    const tenant = await db
      .selectFrom('tenants')
      .select([
        'subscription_plan',
        'subscription_status',
        'subscription_interval',
        'stripe_subscription_id',
        'domain_addon_status',
        'domain_addon_ends_at',
        'domain_addon_cancelled',
      ])
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();
    if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');

    let domain: CustomDomainDetail['domain'] = null;
    const stored = await readCustomDomain(db, auth.tenant_id);
    if (stored) {
      try {
        const refreshed = await refreshCustomDomain(db, auth.tenant_id, stored);
        domain = domainDetail(refreshed.stored, refreshed.problem);
      } catch (err) {
        // The page still shows the record to add; the next visit asks again.
        logger.warn({ err }, `Could not read the state of the custom domain of tenant ${auth.tenant_id}`);
        domain = domainDetail(stored, null);
      }
    }

    const plan = getPlanDef(tenant.subscription_plan) ?? PLANS_BY_KEY.free;
    const isOn = customDomainAddonIsOn(tenant.domain_addon_status);
    return {
      // Off until the Stripe prices and Cloudflare are set up, so that nobody is sold a domain that
      // cannot go live. Local mock mode shows it, to work on the screens.
      available:
        isMockMode ||
        (isCloudflareConfigured() &&
          Boolean(env.stripeCustomDomainPriceId) &&
          Boolean(env.stripeCustomDomainAnnualPriceId)),
      canBuy: plan.purchasable && tenant.stripe_subscription_id !== null && hasSettledPlan(tenant.subscription_status),
      price: customDomainPriceLabel(tenant.subscription_interval === 'year' ? 'year' : 'month'),
      addon: isOn
        ? {
            endsAt: tenant.domain_addon_ends_at?.toISOString() ?? null,
            cancelled: tenant.domain_addon_cancelled,
            paymentFailed: tenant.domain_addon_status === 'past_due',
          }
        : null,
      domain,
    };
  }

  /**
   * Connect `host` to the workspace, in place of any domain it had. The domain serves nothing until the
   * customer's DNS record points at us: the answer carries that record.
   */
  public async connect(auth: IAuthKeyPayload, host: string): Promise<CustomDomainDetail> {
    const db = this.getRepo().db;
    const row = await db
      .selectFrom('tenants')
      .select('domain_addon_status')
      .where('id', '=', auth.tenant_id)
      .executeTakeFirst();
    if (!customDomainAddonIsOn(row?.domain_addon_status)) {
      throw new PreconditionFailedError('Add the Custom domain add-on first, then connect your domain.');
    }
    const before = await readCustomDomain(db, auth.tenant_id);
    if (before?.host === host) return this.getDetail(auth);

    const holderId = await findCustomDomainHolder(db, host);
    if (holderId && holderId !== auth.tenant_id) await this.releaseFromHolder(holderId, auth.tenant_id, host);
    if (before) await removeCustomDomain(db, auth.tenant_id);

    await db.transaction().execute(async (trx) => {
      // One lock for all domains: two workspaces that ask for the same one are answered in turn.
      await sql`SELECT pg_advisory_xact_lock(hashtext('custom-domain'))`.execute(trx);
      const taken = await trx.selectFrom('tenants').select('id').where('custom_domain', '=', host).executeTakeFirst();
      if (taken) throw new ConflictError(CUSTOM_DOMAIN_TAKEN_MESSAGE);
      await trx
        .updateTable('tenants')
        .set({
          custom_domain: host,
          custom_domain_hostname_id: null,
          custom_domain_status: 'pending',
          custom_domain_added_at: new Date().toISOString(),
        })
        .where('id', '=', auth.tenant_id)
        .execute();
      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'settings',
          metadata: { action: 'custom_domain_connected', domain: host, replaced: before?.host ?? null },
        },
        trx,
      );
    });

    try {
      const hostname = await registerHostname(host);
      if (hostname) {
        await db
          .updateTable('tenants')
          .set({ custom_domain_hostname_id: hostname.id })
          .where('id', '=', auth.tenant_id)
          .where('custom_domain', '=', host)
          .execute();
      }
    } catch (err) {
      // Nothing would ever serve it: the workspace is left without a domain and can try again.
      await removeCustomDomain(db, auth.tenant_id);
      throw err;
    }
    return this.getDetail(auth);
  }

  /** Disconnect the workspace's domain. The add-on stays, and another domain can be connected. */
  public async disconnect(auth: IAuthKeyPayload): Promise<CustomDomainDetail> {
    const db = this.getRepo().db;
    const before = await readCustomDomain(db, auth.tenant_id);
    if (before) {
      await removeCustomDomain(db, auth.tenant_id);
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'settings',
        metadata: { action: 'custom_domain_disconnected', domain: before.host },
      });
    }
    return this.getDetail(auth);
  }

  /**
   * Another workspace has recorded `host`. The DNS record decides whose it is. A domain that is live
   * there stays there, unless its record now names this workspace: then whoever controls the domain
   * has moved it. A domain that never went live there was never proven, and is taken from them, so
   * that nobody can hold a domain they do not control.
   */
  private async releaseFromHolder(holderId: string, tenantId: string, host: string): Promise<void> {
    const db = this.getRepo().db;
    const held = await readCustomDomain(db, holderId);
    if (!held || held.host !== host) return;
    let current: StoredCustomDomain;
    try {
      current = (await refreshCustomDomain(db, holderId, held)).stored;
    } catch (err) {
      logger.warn({ err }, `Could not read the state of ${host}, held by tenant ${holderId}`);
      throw new ConflictError(CUSTOM_DOMAIN_TAKEN_MESSAGE);
    }
    if (current.status === 'active' && !(await recordNamesWorkspace(db, host, tenantId))) {
      throw new ConflictError(CUSTOM_DOMAIN_TAKEN_MESSAGE);
    }
    // The hostname at Cloudflare is kept: `registerHostname` finds it again for the new workspace.
    await clearCustomDomain(db, holderId, host);
    logger.info(`Custom domain ${host} moved away from tenant ${holderId}`);
  }
}
