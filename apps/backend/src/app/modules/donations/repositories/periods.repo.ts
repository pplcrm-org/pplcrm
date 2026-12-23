import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';
import { dateColumnString, torontoDateString } from '../../../lib/pdf/pdf-common';

/** A donation period with its first and last day as `YYYY-MM-DD` text, which is what the settings page reads. */
export type DonationPeriodRow = Omit<Selectable<Models['donation_periods']>, 'start_date' | 'end_date'> & {
  start_date: string;
  end_date: string | null;
};

function withDateText(row: Selectable<Models['donation_periods']>): DonationPeriodRow {
  return {
    ...row,
    start_date: dateColumnString(row.start_date),
    end_date: row.end_date && dateColumnString(row.end_date),
  };
}

export class DonationPeriodsRepo extends BaseRepository<'donation_periods'> {
  constructor() {
    super('donation_periods');
  }

  /** The periods the caller may see: all of them, or only their own campaign's (Campaigns §15). */
  public async getAllForTenant(tenantId: string): Promise<DonationPeriodRow[]> {
    const campaignId = this.campaignPin();
    const rows = await this.db
      .selectFrom('donation_periods')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .$if(campaignId !== null, (qb) => qb.where('campaign_id', '=', campaignId))
      .orderBy('start_date', 'desc')
      .execute();
    return rows.map(withDateText);
  }

  /**
   * Return the campaign's active period that covers today, or null if it has none. Each campaign has
   * its own limits, so another campaign's period is never used.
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
    campaignId: string,
    now: Date = new Date(),
  ): Promise<Selectable<Models['donation_periods']> | null> {
    const today = sql<Date>`${torontoDateString(now)}::date`;
    const row = await this.db
      .selectFrom('donation_periods')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('is_active', '=', true)
      .where('start_date', '<=', today)
      .where((eb) => eb.or([eb('end_date', 'is', null), eb('end_date', '>=', today)]))
      .orderBy('start_date', 'desc')
      .limit(1)
      .executeTakeFirst();

    return row ?? null;
  }

  public async insertPeriod(row: Insertable<Models['donation_periods']>): Promise<DonationPeriodRow> {
    const inserted = await this.db.insertInto('donation_periods').values(row).returningAll().executeTakeFirstOrThrow();
    return withDateText(inserted);
  }

  /** Update one period and return it. Throws when no row matches. */
  public async updatePeriod(
    tenantId: string,
    id: string,
    set: Updateable<Models['donation_periods']>,
  ): Promise<DonationPeriodRow> {
    const updated = await this.db
      .updateTable('donation_periods')
      .set(set)
      .where('id', '=', id)
      .where('tenant_id', '=', tenantId)
      .returningAll()
      .executeTakeFirstOrThrow();
    return withDateText(updated);
  }

  public async deletePeriod(tenantId: string, id: string): Promise<void> {
    await this.db.deleteFrom('donation_periods').where('id', '=', id).where('tenant_id', '=', tenantId).execute();
  }
}
