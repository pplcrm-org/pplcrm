import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { loadSendingTenant } from './send-guards';

const DEFAULT_FROM_NAME = 'pplCRM Team';

/** Who an automation email comes from, and what its footer says. */
export interface AutomationSender {
  tenant: Awaited<ReturnType<typeof loadSendingTenant>>;
  fromName: string;
  /** Undefined while the workspace has not chosen a From address. */
  fromEmail: string | undefined;
  replyTo: string | undefined;
  sendgridApiKey: string | undefined;
  subuserUsername: string | undefined;
  address: string | undefined;
  disclaimer: string | undefined;
}

/** Read once for both the real email and the test of it, so that the test shows what recipients get. */
export async function loadAutomationSender(db: Kysely<Models>, tenantId: string): Promise<AutomationSender> {
  const rows = await db
    .selectFrom('settings')
    .select(['key', 'value'])
    .where('tenant_id', '=', tenantId)
    .where('key', 'in', [
      'communications.sendgrid_api_key',
      'communications.sendgrid_subuser_username',
      'communications.default_from_name',
      'communications.default_from_email',
      'communications.reply_to',
      'communications.footer_disclaimer',
      'communications.verified_emails',
      'organization.address',
    ])
    .execute();

  const settings: Record<string, string> = {};
  let verifiedEmails: string[] = [];
  for (const row of rows) {
    if (typeof row.value === 'string') {
      settings[row.key] = row.value;
    } else if (row.key === 'communications.verified_emails' && Array.isArray(row.value)) {
      verifiedEmails = (row.value as unknown[]).map((e) => String(e).toLowerCase().trim());
    }
  }

  const tenant = await loadSendingTenant(db, tenantId);
  const sendgridApiKey = settings['communications.sendgrid_api_key'];
  const freeTierSubuser = tenant.plan === 'free' && !sendgridApiKey ? env.sendgridFreeTierSubuser : undefined;
  const replyTo = (settings['communications.reply_to'] || '').toLowerCase().trim();
  return {
    tenant,
    fromName: settings['communications.default_from_name'] || DEFAULT_FROM_NAME,
    fromEmail: settings['communications.default_from_email'] || undefined,
    replyTo: replyTo && verifiedEmails.includes(replyTo) ? replyTo : undefined,
    sendgridApiKey,
    subuserUsername: settings['communications.sendgrid_subuser_username'] || freeTierSubuser,
    address: settings['organization.address'],
    disclaimer: settings['communications.footer_disclaimer'],
  };
}
