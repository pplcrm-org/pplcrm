import type { Selectable } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

/** A row count as the query returns it. */
interface CountRow {
  n: string;
}

/**
 * The reads and writes the billing controller makes outside the `webhook_events` table: the
 * workspace's own row in `tenants`, its owner's account, and the counts shown before a downgrade.
 */
export class BillingRepo extends BaseRepository<'tenants'> {
  constructor() {
    super('tenants');
  }

  /** How many of the workspace's web forms are published. */
  public countPublishedForms(tenantId: string): Promise<CountRow | undefined> {
    return this.db
      .selectFrom('web_forms')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'published')
      .executeTakeFirst();
  }

  /** How many API keys the workspace has. */
  public countApiKeys(tenantId: string): Promise<CountRow | undefined> {
    return this.db
      .selectFrom('workspace_api_keys')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
  }

  /** How many of the workspace's automations are active. */
  public countActiveWorkflows(tenantId: string): Promise<CountRow | undefined> {
    return this.db
      .selectFrom('workflows')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'active')
      .executeTakeFirst();
  }

  /**
   * The email and first name of the account with this id. The id comes from `tenants.admin_id`,
   * read by the caller for the workspace it is handling.
   */
  public findUserEmailById(
    userId: string | null,
  ): Promise<Pick<Selectable<Models['authusers']>, 'email' | 'first_name'> | undefined> {
    return this.db.selectFrom('authusers').select(['email', 'first_name']).where('id', '=', userId).executeTakeFirst();
  }

  /** The person of the workspace whose main email, compared in lower case, equals `lowerCaseEmail`. */
  public findPersonIdByEmail(
    tenantId: string,
    lowerCaseEmail: string,
  ): Promise<Pick<Selectable<Models['persons']>, 'id'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where(sql`lower(email)`, '=', lowerCaseEmail)
      .executeTakeFirst();
  }

  /** Deletes the record of which usage-limit alerts were already sent, so they can be sent again. */
  public async deleteLimitAlertsSent(tenantId: string): Promise<void> {
    await this.db
      .deleteFrom('settings')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'billing.limit_alerts_sent')
      .execute();
  }

  /** When the workspace's synced inbox mail is scheduled for deletion, if it is. */
  public findInboxPurgeSchedule(
    tenantId: string,
  ): Promise<Pick<Selectable<Models['tenants']>, 'inbox_purge_scheduled_at'> | undefined> {
    return this.db
      .selectFrom('tenants')
      .select('inbox_purge_scheduled_at')
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }
}
