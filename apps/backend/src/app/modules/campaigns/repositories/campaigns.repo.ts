import { sql } from 'kysely';

import type { Selectable, Transaction } from 'kysely';

import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import type { QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { dateColumnString } from '../../../lib/pdf/pdf-common';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

const ARCHIVED_MESSAGE = 'This campaign is archived and read-only. Unarchive it to make changes.';

/** The driver reads a Postgres `date` column as a Date object. */
function dateText(value: unknown): string | null {
  if (value == null) return null;
  return value instanceof Date ? dateColumnString(value) : String(value);
}

type WithDateText<R> = { [K in keyof R]: K extends 'startdate' | 'enddate' ? string | null : R[K] };

/**
 * The same campaign with its first and last day as `YYYY-MM-DD` text. The campaign form shows a value
 * that is not text as an empty box and then saves it as empty. A row read without its dates is unchanged.
 */
function withDateText<R extends object>(row: R): WithDateText<R> {
  // TypeScript cannot follow a conditional spread through a generic row; the two spreads do what the type says.
  return {
    ...row,
    ...('startdate' in row && { startdate: dateText(row.startdate) }),
    ...('enddate' in row && { enddate: dateText(row.enddate) }),
  } as WithDateText<R>;
}

export class CampaignsRepo extends BaseRepository<'campaigns'> {
  constructor() {
    super('campaigns');
  }

  public override async getOneById(input: { tenant_id: string; id: string }, trx?: Transaction<Models>) {
    const row = await super.getOneById(input, trx);
    return row && withDateText(row);
  }

  public override async getAll(
    input: { tenant_id: string; options?: QueryParams<'campaigns'> },
    trx?: Transaction<Models>,
  ) {
    const rows = await super.getAll(input, trx);
    return rows.map((row) => withDateText(row));
  }

  public override async addMany(
    input: { rows: OperationDataType<'campaigns', 'insert'>[] },
    trx?: Transaction<Models>,
  ) {
    const rows = await super.addMany(input, trx);
    return rows.map((row) => withDateText(row));
  }

  public override async update(
    input: { tenant_id: string; id: string; row: OperationDataType<'campaigns', 'update'> },
    trx?: Transaction<Models>,
  ) {
    const row = await super.update(input, trx);
    return row ? withDateText(row) : row;
  }

  /**
   * Lightweight list for the header context switcher — office first, newest elections after.
   *
   * Carries the office columns as well as the name, because the frontend resolves every geography
   * word it prints (riding, ward, congressional district, constituency) from the active campaign's
   * jurisdiction, region and override. Without them the context payload cannot label anything, and
   * the alternative is a second round trip on every page that shows a district.
   */
  public async getSwitcherList(input: { tenant_id: string }, trx?: Transaction<Models>) {
    const rows = await this.getSelect(trx)
      .where('tenant_id', '=', input.tenant_id)
      .select([
        'id',
        'name',
        'kind',
        'status',
        'startdate',
        'enddate',
        'jurisdiction',
        'office_region',
        'office_locality',
        'chamber',
        'seat_type',
        'seat_name',
        'seat_position',
        'seat_label_override',
        'office_title',
      ])
      .orderBy(sql`CASE WHEN kind = 'office' THEN 0 ELSE 1 END`)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((row) => withDateText(row));
  }

  /**
   * Resolve the campaign a new campaign-scoped row belongs to (§15): an explicit
   * id is validated (exists, tenant-owned, active). With no id, a caller limited to
   * one campaign writes into that campaign — writing into the office instead would
   * create a record they cannot see. Everyone else falls back to the tenant's office
   * context, which always exists. The app refuses a second office context, but the
   * database does not, so the order is fixed: the oldest one is chosen, never whichever is read first.
   */
  public async resolveForWrite(
    input: { tenant_id: string; campaign_id?: string | null },
    trx?: Transaction<Models>,
  ): Promise<string> {
    const campaignId = input.campaign_id || pinnedCampaignId();
    if (!campaignId) return this.findOfficeId(input.tenant_id, trx);
    await this.assertWritable({ tenant_id: input.tenant_id, campaign_id: String(campaignId) }, trx);
    return String(campaignId);
  }

  /** The same choice as {@link resolveForWrite} for a request that only reads: archived campaigns are allowed. */
  public async resolveForRead(input: { tenant_id: string; campaign_id?: string | null }): Promise<string> {
    const campaignId = input.campaign_id || pinnedCampaignId();
    if (!campaignId) return this.findOfficeId(input.tenant_id);
    await this.findStatus({ tenant_id: input.tenant_id, campaign_id: String(campaignId) });
    return String(campaignId);
  }

  private async findOfficeId(tenant_id: string, trx?: Transaction<Models>): Promise<string> {
    const office = await this.getSelect(trx)
      .where('tenant_id', '=', tenant_id)
      .where('kind', '=', 'office')
      .select(['id'])
      .orderBy('created_at')
      .orderBy('id')
      .executeTakeFirst();
    if (!office) throw new NotFoundError('No campaign context exists for this organization.');
    return String(office.id);
  }

  /**
   * Guard for campaign-scoped mutations (Campaigns §15): the target campaign must exist,
   * belong to the tenant, and be active — archived campaigns are read-only history.
   */
  public async assertWritable(input: { tenant_id: string; campaign_id: string }, trx?: Transaction<Models>) {
    if ((await this.findStatus(input, trx)) === 'archived') {
      throw new BadRequestError(ARCHIVED_MESSAGE);
    }
  }

  /**
   * The same check as {@link assertWritable}, and its answer stays true until the transaction ends:
   * archiving waits for it. Call it before the transaction locks other rows, because archiving locks the
   * campaign first too.
   */
  public async holdWritable(input: { tenant_id: string; campaign_id: string }, trx: Transaction<Models>) {
    if (await this.isArchived(input, trx)) throw new BadRequestError(ARCHIVED_MESSAGE);
  }

  /** Whether a campaign is archived. In a transaction the answer stays true until it ends, as with {@link holdWritable}. */
  public async isArchived(
    input: { tenant_id: string; campaign_id: string },
    trx?: Transaction<Models>,
  ): Promise<boolean> {
    return (await this.findStatus(input, trx, trx && 'share')) === 'archived';
  }

  /** Before archiving: waits for the work that holds the campaign open, and keeps new work waiting. */
  public async lockForArchiving(
    input: { tenant_id: string; campaign_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await this.findStatus(input, trx, 'update');
  }

  /** Throws when the workspace has no such campaign. `lock` holds the row until the transaction ends. */
  private async findStatus(
    input: { tenant_id: string; campaign_id: string },
    trx?: Transaction<Models>,
    lock?: 'share' | 'update',
  ) {
    const row = await this.getSelect(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.campaign_id)
      .select(['id', 'status'])
      .$if(lock === 'share', (qb) => qb.forShare())
      .$if(lock === 'update', (qb) => qb.forNoKeyUpdate())
      .executeTakeFirst();
    if (!row) throw new NotFoundError('We couldn’t find that campaign.');
    return row.status;
  }

  /** The campaign a user is assigned to (`authusers.campaign_id`); undefined when the user is not found. */
  public findUserCampaignAssignment(input: {
    tenant_id: string;
    user_id: string;
  }): Promise<Pick<Selectable<Models['authusers']>, 'campaign_id'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select('campaign_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.user_id)
      .executeTakeFirst();
  }

  /** Clear the campaign assignment of every user assigned to this campaign. */
  public async unassignUsersFromCampaign(
    input: { tenant_id: string; campaign_id: string; user_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('authusers')
      .set({ campaign_id: null, updated_at: new Date(), updatedby_id: input.user_id })
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .execute();
  }
}
