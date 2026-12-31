import type { Selectable } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

/** A row count as the query returns it. */
interface CountRow {
  n: string;
}

/**
 * The reads and writes the billing controller makes outside the `webhook_events` table: the
 * workspace's own row in `tenants` and the counts shown before a downgrade.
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

  /** How many published events of the workspace have not ended. */
  public countOpenEvents(tenantId: string): Promise<CountRow | undefined> {
    return this.db
      .selectFrom('events')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .where('is_published', '=', true)
      .where('end_time', '>=', new Date())
      .executeTakeFirst();
  }

  /** How many volunteer shifts of the workspace have not ended. Each one has a public sign-up page. */
  public countOpenShifts(tenantId: string): Promise<CountRow | undefined> {
    return this.db
      .selectFrom('volunteer_events')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .where('end_time', '>=', new Date())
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

  /** How many maps with outlines the workspace has. Area names from a CSV file have none. */
  public countBoundaryMaps(tenantId: string): Promise<CountRow | undefined> {
    return this.db
      .selectFrom('boundary_sets')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .where('source', '<>', 'import')
      .executeTakeFirst();
  }

  /** The person of the workspace whose main email equals `lowerCaseEmail`. */
  public findPersonIdByEmail(
    tenantId: string,
    lowerCaseEmail: string,
  ): Promise<Pick<Selectable<Models['persons']>, 'id'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('email', '=', lowerCaseEmail)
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
