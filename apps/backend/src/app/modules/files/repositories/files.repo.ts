import type { JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { fileOpenableBy, type FileReader } from '../../../lib/file-access';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import type { Selectable, SelectQueryBuilder, Transaction } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

type FilesQuery = SelectQueryBuilder<Models, 'files', unknown>;

/** The plan columns of a workspace that decide its storage quota. */
export type TenantStoragePlan = Pick<Selectable<Models['tenants']>, 'subscription_plan' | 'subscription_quantity'>;

/** The id and blob key of one file. */
export type FileStorageKeyRow = Pick<Selectable<Models['files']>, 'id' | 'storage_key'>;

export class FilesRepo extends BaseRepository<'files'> {
  constructor() {
    super('files');
  }

  public override async getAllWithCounts(
    input: {
      tenant_id: string;
      options?: JoinedQueryParams & { entityType?: string; entityId?: string };
      /** Only files this caller may open. Absent for background jobs, which read for the workspace. */
      reader?: FileReader;
    },
    trx?: Transaction<Models>,
  ) {
    const db = trx || this.db;
    let query = db
      .selectFrom('files')
      .leftJoin('authusers as creator', 'creator.id', 'files.uploaded_by')
      .where('files.tenant_id', '=', input.tenant_id);

    const reader = input.reader;
    if (reader) query = query.where((eb) => fileOpenableBy(eb, reader));
    if (input.options?.entityType) {
      query = query.where('files.entity_type', '=', input.options.entityType);
    }
    if (input.options?.entityId) {
      query = query.where('files.entity_id', '=', input.options.entityId);
    }

    if (input.options) {
      // The shared helper is written for a query on this table alone; this one also joins the uploader.
      query = this.applyOptions(
        query as unknown as FilesQuery,
        input.options as QueryParams<'files'>,
      ) as unknown as typeof query;
    } else {
      query = query.orderBy('files.created_at', 'desc');
    }

    const rows = await query
      .select([
        'files.id',
        'files.tenant_id',
        'files.filename',
        'files.mime_type',
        'files.size_bytes',
        'files.storage_key',
        'files.sha256_hex',
        'files.uploaded_by',
        'files.entity_type',
        'files.entity_id',
        'files.created_at',
        'creator.email as creator_email',
        'creator.first_name as creator_first_name',
        'creator.last_name as creator_last_name',
      ])
      .orderBy('files.id', 'desc')
      .execute();

    const mappedRows = rows.map((row) => {
      const name = [row.creator_first_name, row.creator_last_name].filter(Boolean).join(' ').trim();
      return {
        id: row.id,
        tenant_id: row.tenant_id,
        filename: row.filename,
        mime_type: row.mime_type,
        size_bytes: row.size_bytes == null ? null : Number(row.size_bytes),
        storage_key: row.storage_key,
        sha256_hex: row.sha256_hex,
        uploaded_by: row.uploaded_by,
        entity_type: row.entity_type,
        entity_id: row.entity_id,
        created_at: row.created_at,
        updated_at: row.created_at,
        createdBy: row.uploaded_by
          ? {
              id: row.uploaded_by,
              name: name || null,
              email: row.creator_email || null,
            }
          : null,
      };
    });

    return {
      rows: mappedRows,
      count: mappedRows.length,
    };
  }

  public async getTotalBytes(tenantId: string): Promise<number> {
    const row = await this.db
      .selectFrom('files')
      .select(this.db.fn.sum('size_bytes').as('total'))
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    return Number(row?.total || 0);
  }

  public async getLargestFiles(tenantId: string, limit: number, reader: FileReader) {
    // Campaigns §15. The file stays in the list for every caller, because it counts towards the
    // storage total shown above it; only its name and the other campaign's subject line are withheld.
    const campaignId = pinnedCampaignId();
    const isHidden = (newsletterCampaign: unknown): boolean =>
      campaignId !== null && newsletterCampaign != null && String(newsletterCampaign) !== campaignId;
    const rows = await this.db
      .selectFrom('files')
      .leftJoin('newsletters', (join) =>
        join
          .onRef('newsletters.id', '=', 'files.entity_id')
          // entity_id is what the uploader sent, so it must not be able to name another workspace's record.
          .onRef('newsletters.tenant_id', '=', 'files.tenant_id')
          .on('files.entity_type', '=', 'newsletter'),
      )
      .leftJoin('teams', (join) =>
        join
          .onRef('teams.id', '=', 'files.entity_id')
          .onRef('teams.tenant_id', '=', 'files.tenant_id')
          .on('files.entity_type', '=', 'team'),
      )
      .where('files.tenant_id', '=', tenantId)
      .select([
        'files.id',
        'files.filename',
        'files.size_bytes',
        'files.entity_type',
        'files.entity_id',
        'newsletters.subject as newsletter_subject',
        'newsletters.campaign_id as newsletter_campaign_id',
        'teams.name as team_name',
        (eb) => fileOpenableBy(eb, reader).as('openable'),
      ])
      // Descending order puts NULL first, so a file with no recorded size would head the list.
      .orderBy('files.size_bytes', (ob) => ob.desc().nullsLast())
      .orderBy('files.id', 'desc')
      .limit(limit)
      .execute();

    return rows.map((row) => ({
      id: row.id,
      filename: row.openable ? row.filename : 'A file you do not have access to',
      size_bytes: row.size_bytes == null ? null : Number(row.size_bytes),
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      attachedToLabel:
        row.entity_type === 'newsletter' && isHidden(row.newsletter_campaign_id)
          ? 'a newsletter in another campaign'
          : row.entity_type === 'newsletter' && row.newsletter_subject
            ? `"${row.newsletter_subject}" newsletter`
            : row.entity_type === 'team' && row.team_name
              ? `the ${row.team_name} team`
              : null,
    }));
  }

  /** The workspace's plan and seat quantity, which set its storage quota. */
  public findTenantStoragePlan(tenant_id: string): Promise<TenantStoragePlan | undefined> {
    return this.db
      .selectFrom('tenants')
      .select(['subscription_plan', 'subscription_quantity'])
      .where('id', '=', tenant_id)
      .executeTakeFirst();
  }

  /** The tenant's oldest file whose content hash is `sha256_hex`, when one is already stored. */
  public findBySha256(input: {
    tenant_id: string;
    sha256_hex: string;
    /** Only a file that belongs to this record. */
    entity?: { type: string; id: string | null };
    /** Only a file this caller may open: the row is handed back to them. */
    reader: FileReader;
  }): Promise<Selectable<Models['files']> | undefined> {
    let query = this.db
      .selectFrom('files')
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('sha256_hex', '=', input.sha256_hex)
      .where((eb) => fileOpenableBy(eb, input.reader));
    if (input.entity) {
      query = query
        .where('entity_type', '=', input.entity.type)
        .where('entity_id', input.entity.id === null ? 'is' : '=', input.entity.id);
    }
    return query.orderBy('id').executeTakeFirst();
  }

  /** Whether a newsletter is in the given campaign. */
  public async newsletterInCampaign(input: {
    tenant_id: string;
    newsletter_id: string;
    campaign_id: string;
  }): Promise<boolean> {
    const row = await this.db
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.newsletter_id)
      .where('campaign_id', '=', input.campaign_id)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The id and blob key of one file in the tenant, if this caller may open it. */
  public findStorageKeyById(input: {
    tenant_id: string;
    id: string;
    reader: FileReader;
  }): Promise<FileStorageKeyRow | undefined> {
    return this.db
      .selectFrom('files')
      .select(['id', 'storage_key'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where((eb) => fileOpenableBy(eb, input.reader))
      .executeTakeFirst();
  }
}
