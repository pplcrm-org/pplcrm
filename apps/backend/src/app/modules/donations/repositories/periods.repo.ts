import { sql, type Selectable } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';
import { torontoDateString } from '../../../lib/pdf/pdf-common';

export class DonationPeriodsRepo extends BaseRepository<'donation_periods'> {
  constructor() {
    super('donation_periods');
  }

  /** The periods the caller may see: all of them, or only their own campaign's (Campaigns §15). */
  public async getAllForTenant(tenantId: string): Promise<Selectable<Models['donation_periods']>[]> {
    const campaignId = this.campaignPin();
    return this.db
      .selectFrom('donation_periods')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .$if(campaignId !== null, (qb) => qb.where('campaign_id', '=', campaignId))
      .orderBy('start_date', 'desc')
      .execute();
  }

  /**
   * Return the single active period that covers today, or null if none defined.
   * If multiple active periods overlap today, returns the most recently started one.
   *
   * "Today" is the calendar date in Toronto, the zone every donation date is read in (see
   * donation-time.ts). The server's own date is UTC, which is already tomorrow from 19:00 or 20:00
   * Toronto time, so using it ended a period four or five hours before its last day was over.
   *
   * The date is sent as text and cast to `date` in SQL. Sending a JS Date would make the driver
   * write it out in the process time zone first, which can move it to the day before.
   */
  public async getActivePeriodForToday(
    tenantId: string,
    now: Date = new Date(),
  ): Promise<Selectable<Models['donation_periods']> | null> {
    const today = sql<Date>`${torontoDateString(now)}::date`;
    const row = await this.db
      .selectFrom('donation_periods')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('is_active', '=', true)
      .where('start_date', '<=', today)
      .where((eb) => eb.or([eb('end_date', 'is', null), eb('end_date', '>=', today)]))
      .orderBy('start_date', 'desc')
      .limit(1)
      .executeTakeFirst();

    return row ?? null;
  }
}
