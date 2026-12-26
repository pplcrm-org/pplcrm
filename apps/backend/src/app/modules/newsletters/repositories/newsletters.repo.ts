import type { Insertable, SelectQueryBuilder, Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { personNotOptedOut } from '../../../lib/email-opt-outs.repo';

import type { QueryParams } from '../../../lib/base.repo';
import { escapeLike } from '../../../lib/like-escape';
import { BaseRepository } from '../../../lib/base.repo';
import { NEWSLETTER_CLOSED_STATUSES } from '../../../lib/newsletter-audience';
import { clampPageLimit, clampRowOffset, resolvePageWindow } from '../../../lib/paging';
import type { GridFilterModel } from '../../../../../../../libs/common/src';
import type {
  Models,
  OperationDataType,
  TypeId,
  TypeTenantId,
} from '../../../../../../../libs/common/src/lib/kysely.models';

/** SendGrid's event for an address it decided not to mail. */
const EVENT_TYPE_NEVER_SENT = 'dropped';

/**
 * The stored statuses from which the generic update may change a newsletter's status: one that
 * has not been handed to the send pipeline yet. Once `newsletters.send` has claimed a newsletter
 * (`queuing`, `sending`), finished it (`sent`) or stopped partway (`paused`), its status belongs
 * to the server — moving it back to `draft` would let it be claimed and mailed a second time.
 * `archived` is not written by any flow today and is treated as closed too.
 */
export const NEWSLETTER_STATUS_CHANGE_ALLOWED_FROM = ['draft', 'scheduled'] as const;

type NewsletterRow = Selectable<Models['newsletters']>;
type PersonRow = Selectable<Models['persons']>;

/** The persons a newsletter would be mailed to, before any column is selected. */
export type NewsletterRecipientQuery = SelectQueryBuilder<Models, 'persons', object>;

/** Which people a newsletter targets: its campaign, its lists and tags, and the newsletter it resends. */
export interface NewsletterRecipientTargeting {
  campaign_id: string;
  include_list_ids: string[];
  exclude_list_ids: string[];
  include_tags: string[];
  exclude_tags: string[];
  /** The original newsletter when this one is a resend to its non-openers, else null. */
  resend_of_id: string | null;
}

export class NewslettersRepo extends BaseRepository<'newsletters'> {
  constructor() {
    super('newsletters');
  }

  /**
   * The generic by-id update, with one difference: a write that sets `status` only matches a row
   * whose stored status is still `draft` or `scheduled`. The condition is part of the UPDATE
   * statement itself, so it holds against a concurrent `newsletters.send` — a read-then-check in
   * the controller cannot, because the send can claim the row between the read and this write.
   * When the stored status is anything else, no row is written and the result is `undefined`;
   * NewslettersController.update turns that into the refusal the user sees.
   *
   * `onlyFrom` replaces the statuses the row may have now, and then applies to every write, also one
   * that sets no status. An automatic save passes `['draft']`.
   *
   * Server-side status transitions (the send claim, the worker's sending/sent/paused writes, the
   * cron's back-to-draft) do not come through here — they are their own statements.
   */
  public override async update(
    input: {
      tenant_id: TypeTenantId<'newsletters'>;
      id: TypeId<'newsletters'>;
      row: OperationDataType<'newsletters', 'update'>;
    },
    trx?: Transaction<Models>,
    onlyFrom?: readonly string[],
  ) {
    if (input.row.status === undefined && onlyFrom === undefined) return super.update(input, trx);

    let query = (trx ?? this.db)
      .updateTable('newsletters')
      .set(input.row)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('status', 'in', [...(onlyFrom ?? NEWSLETTER_STATUS_CHANGE_ALLOWED_FROM)]);
    // Same campaign pin the base update applies to a by-id write (§15).
    const campaignId = this.campaignPin();
    if (campaignId) query = query.where('campaign_id', '=', campaignId);
    const updated = await query.returningAll().executeTakeFirst();
    // No row means either "another campaign's newsletter", refused here as in the base update, or
    // "its status moved on", which the controller explains.
    if (!updated && campaignId) await this.assertWithinPin({ tenant_id: input.tenant_id, ids: [input.id] }, trx);
    return updated;
  }

  /** The stored status of a newsletter and its last change. Nobody else can change it until `trx` ends. */
  public async holdForUpdate(
    input: { tenant_id: string; id: string },
    trx: Transaction<Models>,
  ): Promise<Pick<NewsletterRow, 'status' | 'updated_at' | 'updatedby_id'> | undefined> {
    return trx
      .selectFrom('newsletters')
      .select(['status', 'updated_at', 'updatedby_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .forUpdate()
      .executeTakeFirst();
  }

  public async getAllWithCount(
    tenant_id: string,
    options?: QueryParams<'newsletters'>,
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const opts: QueryParams<'newsletters'> = options ?? {};
    const searchStr = this.normalizeSearch(opts.searchStr);
    const filterModel = (opts?.filterModel ?? {}) as GridFilterModel;
    // `offset` is this repo's own alias for `startRow`; either may be used. A request that
    // supplies neither a `limit` nor an `endRow` used to emit no LIMIT clause at all, so it read
    // every newsletter in the workspace — resolvePageWindow gives that case MAX_PAGE_SIZE.
    const startRow = typeof opts.startRow === 'number' ? clampRowOffset(opts.startRow) : clampRowOffset(opts.offset);
    const limit =
      typeof opts.limit === 'number'
        ? clampPageLimit(opts.limit)
        : resolvePageWindow({ startRow, endRow: opts.endRow }).limit;

    const campaignId = this.campaignScope(opts);

    const applyFilters = <QB extends ReturnType<typeof this.getSelect>>(qb: QB) =>
      qb
        .where('newsletters.tenant_id', '=', tenant_id)
        .$if(!!campaignId, (q) => q.where('newsletters.campaign_id', '=', campaignId))
        .$if(!!searchStr, (q) => q.where(sql<boolean>`LOWER(newsletters.name) LIKE ${searchStr}`))
        .$if(!!filterModel['name']?.value, (q) =>
          q.where('newsletters.name', 'ilike', `%${escapeLike(String(filterModel['name']?.value))}%`),
        )
        .$if(!!filterModel['status']?.value || typeof filterModel['status'] === 'string', (q) => {
          const raw: unknown = filterModel['status']?.value ?? filterModel['status'];
          const text = String(raw ?? '')
            .trim()
            .toLowerCase();
          if (!text) return q;
          return q.where('newsletters.status', '=', text);
        })
        .$if(!!filterModel['delivered_count']?.value || typeof filterModel['delivered_count'] === 'string', (q) => {
          const raw: unknown = filterModel['delivered_count']?.value ?? filterModel['delivered_count'];
          const text = String(raw ?? '').trim();
          if (!text) return q;
          if (/^\d+$/.test(text)) return q.where('newsletters.delivered_count', '=', Number(text));
          return q.where(sql<boolean>`CAST(newsletters.delivered_count AS TEXT) ILIKE ${'%' + escapeLike(text) + '%'}`);
        })
        .$if(!!filterModel['open_rate']?.value || typeof filterModel['open_rate'] === 'string', (q) => {
          const raw: unknown = filterModel['open_rate']?.value ?? filterModel['open_rate'];
          const text = String(raw ?? '').trim();
          if (!text) return q;
          const numeric = Number(text.replace(/%/g, ''));
          if (!Number.isNaN(numeric)) return q.where('newsletters.open_rate', '=', String(numeric));
          return q.where(sql<boolean>`CAST(newsletters.open_rate AS TEXT) ILIKE ${'%' + escapeLike(text) + '%'}`);
        })
        .$if(!!filterModel['click_rate']?.value || typeof filterModel['click_rate'] === 'string', (q) => {
          const raw: unknown = filterModel['click_rate']?.value ?? filterModel['click_rate'];
          const text = String(raw ?? '').trim();
          if (!text) return q;
          const numeric = Number(text.replace(/%/g, ''));
          if (!Number.isNaN(numeric)) return q.where('newsletters.click_rate', '=', String(numeric));
          return q.where(sql<boolean>`CAST(newsletters.click_rate AS TEXT) ILIKE ${'%' + escapeLike(text) + '%'}`);
        })
        .$if(!!filterModel['send_date']?.value, (q) =>
          q.where(
            sql<boolean>`CAST(newsletters.send_date AS TEXT) ILIKE ${'%' + escapeLike(String(filterModel['send_date']?.value)) + '%'}`,
          ),
        )
        .$if(!!filterModel['total_recipients']?.value || typeof filterModel['total_recipients'] === 'string', (q) => {
          const raw: unknown = filterModel['total_recipients']?.value ?? filterModel['total_recipients'];
          const text = String(raw ?? '').trim();
          if (!text) return q;
          if (/^\d+$/.test(text)) return q.where('newsletters.total_recipients', '=', Number(text));
          return q.where(
            sql<boolean>`CAST(newsletters.total_recipients AS TEXT) ILIKE ${'%' + escapeLike(text) + '%'}`,
          );
        })
        .$if(!!filterModel['updated_at']?.value, (q) =>
          q.where(
            sql<boolean>`CAST(newsletters.updated_at AS TEXT) ILIKE ${'%' + escapeLike(String(filterModel['updated_at']?.value)) + '%'}`,
          ),
        )
        .$if(!!filterModel['subject']?.value, (q) =>
          q.where('newsletters.subject', 'ilike', `%${escapeLike(String(filterModel['subject']?.value))}%`),
        )
        .$if(!!filterModel['summary']?.value, (q) =>
          q.where('newsletters.summary', 'ilike', `%${escapeLike(String(filterModel['summary']?.value))}%`),
        );

    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.countAll<string>().as('total')])
      .executeTakeFirst();
    const count = Number(countResult?.total ?? 0);

    let query = applyFilters(this.getSelect(trx)).select([
      'newsletters.id',
      'newsletters.name',
      'newsletters.status',
      'newsletters.delivered_count',
      'newsletters.total_recipients',
      'newsletters.open_rate',
      'newsletters.click_rate',
      'newsletters.send_date',
      'newsletters.updated_at',
      'newsletters.subject',
      'newsletters.summary',
    ]);

    if (opts.sortModel?.length) {
      query = opts.sortModel.reduce((acc: typeof query, sort) => acc.orderBy(sql.ref(sort.colId), sort.sort), query);
    }

    query = query.orderBy('newsletters.id');

    if (startRow > 0) {
      query = query.offset(startRow);
    }

    query = query.limit(limit);

    const rowsRaw = await query.execute();

    const rows = rowsRaw.map((row) => ({
      id: String(row.id),
      name: row.name,
      status: row.status,
      delivered_count: Number(row.delivered_count ?? 0),
      total_recipients: Number(row.total_recipients ?? 0),
      open_rate: row.open_rate != null ? Number(row.open_rate) : null,
      click_rate: row.click_rate != null ? Number(row.click_rate) : null,
      send_date: row.send_date ?? null,
      updated_at: row.updated_at,
      subject: row.subject ?? null,
      summary: row.summary ?? null,
    }));

    return { rows, count };
  }

  /**
   * The lists, out of the ids given, that exist in the tenant. They cannot be deleted until the
   * caller's transaction ends, so a list chosen here is still there when its row is inserted.
   */
  public findExistingLists(
    input: { tenant_id: string; ids: string[] },
    trx: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['lists']>, 'campaign_id' | 'id' | 'name' | 'object'>[]> {
    return trx
      .selectFrom('lists')
      .select(['campaign_id', 'id', 'name', 'object'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .orderBy('id')
      .forKeyShare()
      .execute();
  }

  /** Remove every list-targeting row of one newsletter. */
  public async deleteTargetLists(
    input: { tenant_id: string; newsletter_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    const db = trx ?? this.db;
    await db
      .deleteFrom('map_newsletters_lists')
      .where('tenant_id', '=', input.tenant_id)
      .where('newsletter_id', '=', input.newsletter_id)
      .execute();
  }

  /** Insert list-targeting rows. */
  public async insertTargetLists(
    values: Insertable<Models['map_newsletters_lists']>[],
    trx?: Transaction<Models>,
  ): Promise<void> {
    const db = trx ?? this.db;
    await db.insertInto('map_newsletters_lists').values(values).execute();
  }

  /** The lists one newsletter targets, each with its include/exclude mode. */
  public findTargetListModes(
    input: { tenant_id: string; newsletter_id: string },
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['map_newsletters_lists']>, 'list_id' | 'mode'>[]> {
    return (trx ?? this.db)
      .selectFrom('map_newsletters_lists')
      .select(['list_id', 'mode'])
      .where('tenant_id', '=', input.tenant_id)
      .where('newsletter_id', '=', input.newsletter_id)
      .execute();
  }

  /** The lists one newsletter includes or excludes that are not lists of people. */
  public findTargetListsNotOfPeople(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<Pick<Selectable<Models['lists'] & Models['map_newsletters_lists']>, 'id' | 'mode' | 'name'>[]> {
    return this.db
      .selectFrom('map_newsletters_lists')
      .innerJoin('lists', 'lists.id', 'map_newsletters_lists.list_id')
      .select(['lists.id', 'lists.name', 'map_newsletters_lists.mode'])
      .where('map_newsletters_lists.tenant_id', '=', input.tenant_id)
      .where('map_newsletters_lists.newsletter_id', '=', input.newsletter_id)
      .where('lists.tenant_id', '=', input.tenant_id)
      .where('lists.object', '!=', 'people')
      .orderBy('lists.name')
      .execute();
  }

  /** The name and rules of each smart list that one newsletter includes. */
  public findIncludedSmartLists(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<Pick<Selectable<Models['lists']>, 'definition' | 'name'>[]> {
    return this.db
      .selectFrom('map_newsletters_lists')
      .innerJoin('lists', 'lists.id', 'map_newsletters_lists.list_id')
      .select(['lists.name', 'lists.definition'])
      .where('map_newsletters_lists.tenant_id', '=', input.tenant_id)
      .where('map_newsletters_lists.newsletter_id', '=', input.newsletter_id)
      .where('map_newsletters_lists.mode', '=', 'include')
      .where('lists.tenant_id', '=', input.tenant_id)
      .where('lists.is_dynamic', '=', true)
      .orderBy('lists.name')
      .execute();
  }

  /** Out of these names and list ids, those that no tag, issue or list of the tenant has any more. */
  public async findLostExclusions(
    input: { tenant_id: string; names: string[]; list_ids: string[] },
    trx?: Transaction<Models>,
  ): Promise<{ names: string[]; list_ids: string[] }> {
    const db = trx ?? this.db;
    const labels =
      input.names.length === 0
        ? []
        : await db
            .selectFrom('tags')
            .select('name')
            .where('tenant_id', '=', input.tenant_id)
            .where('name', 'in', input.names)
            .execute();
    const lists =
      input.list_ids.length === 0
        ? []
        : await db
            .selectFrom('lists')
            .select('id')
            .where('tenant_id', '=', input.tenant_id)
            .where('id', 'in', input.list_ids)
            .execute();
    const knownNames = new Set(labels.map((row) => row.name));
    const knownLists = new Set(lists.map((row) => String(row.id)));
    return {
      names: input.names.filter((name) => !knownNames.has(name)),
      list_ids: input.list_ids.filter((id) => !knownLists.has(id)),
    };
  }

  /**
   * Unfinished resends of these newsletters, other than the newsletters themselves. The newsletters
   * are locked, so that no resend of them can be added until the caller's transaction ends.
   */
  public async findUnfinishedResendsOf(
    input: { tenant_id: string; ids: string[] },
    trx: Transaction<Models>,
  ): Promise<Pick<NewsletterRow, 'name'>[]> {
    await trx
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .orderBy('id')
      .forUpdate()
      .execute();
    return trx
      .selectFrom('newsletters')
      .select('name')
      .where('tenant_id', '=', input.tenant_id)
      .where('resend_of_id', 'in', input.ids)
      .where('id', 'not in', input.ids)
      .where('status', 'not in', [...NEWSLETTER_CLOSED_STATUSES])
      .orderBy('id')
      .execute();
  }

  /**
   * The query for the persons a newsletter is mailed to: sendable in the newsletter's campaign,
   * in at least one included list or tag, and in no excluded list or tag. No column is selected
   * and nothing is executed; the caller adds the select and runs it.
   *
   * `include_tags` and `exclude_tags` hold names without a type, and a tag and an issue may have the
   * same name. An included name means the tag, and means the issue only when there is no such tag. An
   * excluded name means both, because leaving out somebody the sender meant to exclude is worse.
   */
  public buildRecipientQuery(tenant_id: string, targeting: NewsletterRecipientTargeting): NewsletterRecipientQuery {
    const db = this.db;
    const campaignId = targeting.campaign_id;
    const includeListIds = targeting.include_list_ids;
    const excludeListIds = targeting.exclude_list_ids;
    const includeTags = targeting.include_tags;
    const excludeTags = targeting.exclude_tags;
    let query = db
      .selectFrom('persons')
      .where('persons.tenant_id', '=', tenant_id)
      .where('persons.email', 'is not', null)
      .where('persons.email', '!=', '')
      // Sendability (§15) = subscribed in THIS campaign ∧ not unsubscribed from the whole organization
      // ∧ address not suppressed ∧ not DNC(email).
      // 1. Per-campaign consent: an explicit subscribed row in the newsletter's campaign.
      .where((eb) =>
        eb.exists(
          db
            .selectFrom('campaign_subscriptions')
            .select('campaign_subscriptions.person_id')
            .where('campaign_subscriptions.tenant_id', '=', tenant_id)
            .where('campaign_subscriptions.campaign_id', '=', campaignId)
            .where('campaign_subscriptions.status', '=', 'subscribed')
            .where(sql<boolean>`campaign_subscriptions.person_id = persons.id`),
        ),
      )
      // 2. The person's own unsubscribe from all email. It overrides every campaign.
      .where(personNotOptedOut())
      // 3. Global address health: hard bounces / spam complaints kill the address everywhere.
      .where((eb) =>
        eb.not(
          eb.exists(
            db
              .selectFrom('email_suppressions')
              .select('email_suppressions.id')
              .where('email_suppressions.tenant_id', '=', tenant_id)
              .where(sql<boolean>`email_suppressions.email = persons.email`),
          ),
        ),
      )
      // 4. Person-level do-not-contact (null channel list = all channels).
      .where(
        sql<boolean>`NOT (persons.do_not_contact AND (persons.do_not_contact_channels IS NULL OR 'email' = ANY(persons.do_not_contact_channels)))`,
      );

    query = query.where((eb) => {
      const conditions = [];
      if (includeListIds.length > 0) {
        conditions.push(
          eb.exists(
            db
              .selectFrom('map_lists_persons')
              .select('person_id')
              .where('map_lists_persons.tenant_id', '=', tenant_id)
              .where(sql<boolean>`map_lists_persons.person_id = persons.id`)
              .where('map_lists_persons.list_id', 'in', includeListIds),
          ),
        );
      }
      if (includeTags.length > 0) {
        conditions.push(
          eb.exists(
            db
              .selectFrom('map_peoples_tags')
              .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
              .select('map_peoples_tags.person_id')
              .where('map_peoples_tags.tenant_id', '=', tenant_id)
              .where(sql<boolean>`map_peoples_tags.person_id = persons.id`)
              .where('tags.name', 'in', includeTags)
              .where((inner) =>
                inner.or([
                  inner('tags.type', '!=', 'issue'),
                  inner.not(
                    inner.exists(
                      db
                        .selectFrom('tags as same_name')
                        .select('same_name.id')
                        .where('same_name.tenant_id', '=', tenant_id)
                        .where('same_name.type', '=', 'tag')
                        .where(sql<boolean>`same_name.name = tags.name`),
                    ),
                  ),
                ]),
              ),
          ),
        );
      }

      if (conditions.length === 0) {
        return eb.val(false);
      }
      return eb.or(conditions);
    });

    if (excludeListIds.length > 0) {
      query = query.where((eb) =>
        eb.not(
          eb.exists(
            db
              .selectFrom('map_lists_persons')
              .select('person_id')
              .where('map_lists_persons.tenant_id', '=', tenant_id)
              .where(sql<boolean>`map_lists_persons.person_id = persons.id`)
              .where('map_lists_persons.list_id', 'in', excludeListIds),
          ),
        ),
      );
    }

    if (excludeTags.length > 0) {
      query = query.where((eb) =>
        eb.not(
          eb.exists(
            db
              .selectFrom('map_peoples_tags')
              .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
              .select('map_peoples_tags.person_id')
              .where('map_peoples_tags.tenant_id', '=', tenant_id)
              .where(sql<boolean>`map_peoples_tags.person_id = persons.id`)
              .where('tags.name', 'in', excludeTags),
          ),
        ),
      );
    }

    // A resend targets the ORIGINAL's audience minus anyone who engaged with it (opened or
    // clicked). Evaluated at send time, so late opens between creating the resend and sending
    // it still drop out. Note the asymmetry Apple Mail Privacy Protection introduces: MPP
    // machine-opens make Apple users look like openers, so a resend reaches fewer people than
    // truly didn't read — the safe direction.
    const resendOfId = targeting.resend_of_id;
    if (resendOfId !== null) {
      // Only the people the original was sent to: somebody who joined a list later never got it. The
      // events cover a newsletter whose addresses were not saved because the server stopped after the
      // send. A `dropped` event means that the address was not mailed.
      query = query.where((eb) =>
        eb.or([
          eb.exists(
            db
              .selectFrom('newsletter_recipients')
              .select('newsletter_recipients.email')
              .where('newsletter_recipients.tenant_id', '=', tenant_id)
              .where('newsletter_recipients.newsletter_id', '=', resendOfId)
              .where(sql<boolean>`newsletter_recipients.email = persons.email`),
          ),
          eb.exists(
            db
              .selectFrom('newsletter_events')
              .select('newsletter_events.id')
              .where('newsletter_events.tenant_id', '=', tenant_id)
              .where('newsletter_events.newsletter_id', '=', resendOfId)
              .where('newsletter_events.event_type', '!=', EVENT_TYPE_NEVER_SENT)
              .where(sql<boolean>`newsletter_events.email = persons.email`),
          ),
        ]),
      );
      query = query.where((eb) =>
        eb.not(
          eb.exists(
            db
              .selectFrom('newsletter_events')
              .select('newsletter_events.id')
              .where('newsletter_events.tenant_id', '=', tenant_id)
              .where('newsletter_events.newsletter_id', '=', resendOfId)
              .where('newsletter_events.event_type', 'in', ['open', 'click'])
              .where(sql<boolean>`newsletter_events.email = persons.email`),
          ),
        ),
      );
      // The raw events above are not kept forever: prune_newsletter_events folds them into
      // person_newsletter_engagements (one row per newsletter and lowercased address) and deletes
      // them. Without this second check a resend made after that pruning would reach people who
      // opened or clicked the original.
      query = query.where((eb) =>
        eb.not(
          eb.exists(
            db
              .selectFrom('person_newsletter_engagements')
              .select('person_newsletter_engagements.email')
              .where('person_newsletter_engagements.tenant_id', '=', tenant_id)
              .where('person_newsletter_engagements.newsletter_id', '=', resendOfId)
              .where((inner) =>
                inner.or([
                  inner('person_newsletter_engagements.open_count', '>', 0),
                  inner('person_newsletter_engagements.click_count', '>', 0),
                ]),
              )
              .where(sql<boolean>`person_newsletter_engagements.email = persons.email`),
          ),
        ),
      );
    }

    return query;
  }

  /** How many addresses a newsletter is known to have been sent to (see `buildRecipientQuery`). */
  public async countKnownRecipients(input: { tenant_id: string; newsletter_id: string }): Promise<number> {
    const saved = await this.db
      .selectFrom('newsletter_recipients')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('tenant_id', '=', input.tenant_id)
      .where('newsletter_id', '=', input.newsletter_id)
      .executeTakeFirst();
    const reportedOnly = await this.db
      .selectFrom('newsletter_events')
      .select(sql<string>`count(DISTINCT newsletter_events.email)`.as('count'))
      .where('newsletter_events.tenant_id', '=', input.tenant_id)
      .where('newsletter_events.newsletter_id', '=', input.newsletter_id)
      .where('newsletter_events.event_type', '!=', EVENT_TYPE_NEVER_SENT)
      .where((eb) =>
        eb.not(
          eb.exists(
            this.db
              .selectFrom('newsletter_recipients')
              .select('newsletter_recipients.email')
              .where('newsletter_recipients.tenant_id', '=', input.tenant_id)
              .where('newsletter_recipients.newsletter_id', '=', input.newsletter_id)
              .where(sql<boolean>`newsletter_recipients.email = newsletter_events.email`),
          ),
        ),
      )
      .executeTakeFirst();
    return Number(saved?.count ?? 0) + Number(reportedOnly?.count ?? 0);
  }

  /**
   * The number of distinct email addresses a recipient query matches. With `afterEmail`, only
   * the addresses that sort after it are counted.
   */
  public countDistinctRecipientEmails(
    query: NewsletterRecipientQuery,
    afterEmail: string | null,
  ): Promise<{ count: string | number | bigint } | undefined> {
    const toCount = afterEmail === null ? query : query.where('persons.email', '>', afterEmail);
    return toCount.select(({ fn }) => fn.count(sql`DISTINCT persons.email`).as('count')).executeTakeFirst();
  }

  /**
   * Claim a newsletter for sending: set it to `queuing` with the given send position, only when it
   * is not already sent, queuing, sending or archived. With `only_if_due_at` it must also still be
   * scheduled for that time or earlier. Returns the row, or undefined when it could not be claimed.
   */
  public claimForSending(
    input: {
      tenant_id: string;
      id: string;
      user_id: string;
      total_recipients: number;
      delivered_count: number;
      send_offset: number;
      send_cursor: string | null;
      only_if_due_at?: Date;
    },
    trx: Transaction<Models>,
  ): Promise<NewsletterRow | undefined> {
    const dueAt = input.only_if_due_at;
    return trx
      .updateTable('newsletters')
      .set({
        status: 'queuing',
        total_recipients: input.total_recipients,
        delivered_count: input.delivered_count,
        // The row is the record of what was delivered, so it must agree with where this send starts.
        send_offset: input.send_offset,
        send_cursor: input.send_cursor,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where('status', 'not in', ['sent', 'queuing', 'sending', 'archived'])
      .$if(dueAt !== undefined, (qb) => qb.where('status', '=', 'scheduled').where('send_date', '<=', dueAt ?? null))
      .returningAll()
      .executeTakeFirst();
  }

  /** Queue the background job that sends one newsletter from the given position. */
  public async insertSendNewsletterJob(
    input: {
      tenant_id: string;
      newsletter_id: string;
      user_id: string;
      offset: number;
      delivered_count: number;
      cursor: string | null;
    },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-newsletter',
          newsletterId: input.newsletter_id,
          tenantId: input.tenant_id,
          userId: input.user_id,
          offset: input.offset,
          deliveredCount: input.delivered_count,
          cursor: input.cursor,
        }),
        run_at: new Date(),
      })
      .execute();
  }

  /** The newsletter that is a resend of the given one, if there is one. */
  public findResendOf(input: { tenant_id: string; id: string }): Promise<Pick<NewsletterRow, 'id'> | undefined> {
    return this.db
      .selectFrom('newsletters')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('resend_of_id', '=', input.id)
      .executeTakeFirst();
  }

  /** The account email address of one user; undefined when the user is not in the tenant. */
  public findUserEmail(input: {
    tenant_id: string;
    user_id: string;
  }): Promise<Pick<Selectable<Models['authusers']>, 'email'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select('email')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.user_id)
      .executeTakeFirst();
  }

  /** The tenant's stored settings for the given keys. */
  public findSettings(input: {
    tenant_id: string;
    keys: string[];
  }): Promise<Pick<Selectable<Models['settings']>, 'key' | 'value'>[]> {
    return this.db
      .selectFrom('settings')
      .select(['key', 'value'])
      .where('tenant_id', '=', input.tenant_id)
      .where('key', 'in', input.keys)
      .execute();
  }

  /** The persons whose email address is one of those given (in lowercase), with their names. */
  public findPersonsByLowercasedEmail(input: {
    tenant_id: string;
    emails: string[];
  }): Promise<Pick<PersonRow, 'id' | 'public_id' | 'first_name' | 'last_name' | 'email'>[]> {
    return this.db
      .selectFrom('persons')
      .select(['id', 'public_id', 'first_name', 'last_name', 'email'])
      .where('tenant_id', '=', input.tenant_id)
      .where('persons.email', 'in', input.emails)
      .execute();
  }

  /** The ids of the persons whose email address is one of those given (in lowercase). */
  public findPersonIdsByLowercasedEmail(input: {
    tenant_id: string;
    emails: string[];
  }): Promise<Pick<PersonRow, 'id'>[]> {
    return this.db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('persons.email', 'in', input.emails)
      .execute();
  }

  /** The lists one newsletter targets, with each list's name and include/exclude mode. */
  public findTargetListsWithNames(input: { tenant_id: string; newsletter_id: string }): Promise<
    {
      id: Selectable<Models['lists']>['id'];
      name: Selectable<Models['lists']>['name'];
      mode: Selectable<Models['map_newsletters_lists']>['mode'];
    }[]
  > {
    return this.db
      .selectFrom('map_newsletters_lists')
      .innerJoin('lists', 'lists.id', 'map_newsletters_lists.list_id')
      .select(['lists.id as id', 'lists.name as name', 'map_newsletters_lists.mode as mode'])
      .where('map_newsletters_lists.tenant_id', '=', input.tenant_id)
      .where('lists.tenant_id', '=', input.tenant_id)
      .where('map_newsletters_lists.newsletter_id', '=', input.newsletter_id)
      .execute();
  }

  /** The number of distinct members of each of the given lists. */
  public countMembersPerList(input: {
    tenant_id: string;
    list_ids: string[];
  }): Promise<(Pick<Selectable<Models['map_lists_persons']>, 'list_id'> & { members: string })[]> {
    return this.db
      .selectFrom('map_lists_persons')
      .select(['list_id', sql<string>`COUNT(DISTINCT person_id)`.as('members')])
      .where('tenant_id', '=', input.tenant_id)
      .where('list_id', 'in', input.list_ids)
      .groupBy('list_id')
      .execute();
  }

  /** The number of distinct persons who are a member of at least one of the given lists. */
  public countDistinctMembersAcrossLists(input: {
    tenant_id: string;
    list_ids: string[];
  }): Promise<{ distinct_members: string } | undefined> {
    return this.db
      .selectFrom('map_lists_persons')
      .select(sql<string>`COUNT(DISTINCT person_id)`.as('distinct_members'))
      .where('tenant_id', '=', input.tenant_id)
      .where('list_id', 'in', input.list_ids)
      .executeTakeFirst();
  }

  /** The number of distinct members of the given lists whose email address is suppressed. */
  public countSuppressedMembersAcrossLists(input: {
    tenant_id: string;
    list_ids: string[];
  }): Promise<{ suppressed: string } | undefined> {
    const db = this.db;
    return db
      .selectFrom('map_lists_persons')
      .innerJoin('persons', 'persons.id', 'map_lists_persons.person_id')
      .select(sql<string>`COUNT(DISTINCT persons.id)`.as('suppressed'))
      .where('map_lists_persons.tenant_id', '=', input.tenant_id)
      .where('persons.tenant_id', '=', input.tenant_id)
      .where('map_lists_persons.list_id', 'in', input.list_ids)
      .where((eb) =>
        eb.exists(
          db
            .selectFrom('email_suppressions')
            .select('email_suppressions.id')
            .where('email_suppressions.tenant_id', '=', input.tenant_id)
            .where(sql<boolean>`email_suppressions.email = persons.email`),
        ),
      )
      .executeTakeFirst();
  }

  /**
   * The newest five sent newsletters of one campaign (or of no campaign, when `campaign_id` is
   * null) that were sent before `send_date`, together with the newsletter `id` itself, newest first.
   */
  public findPreviousSends(input: {
    tenant_id: string;
    id: string;
    send_date: Date;
    campaign_id: string | null;
  }): Promise<
    Pick<
      NewsletterRow,
      | 'id'
      | 'name'
      | 'send_date'
      | 'open_rate'
      | 'click_rate'
      | 'unsubscribe_count'
      | 'bounce_count'
      | 'delivered_count'
      | 'total_recipients'
    >[]
  > {
    let prevQuery = this.db
      .selectFrom('newsletters')
      .select([
        'id',
        'name',
        'send_date',
        'open_rate',
        'click_rate',
        'unsubscribe_count',
        'bounce_count',
        'delivered_count',
        'total_recipients',
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('status', '=', 'sent')
      .where('send_date', 'is not', null)
      .where((eb) => eb.or([eb('send_date', '<', input.send_date), eb('id', '=', input.id)]))
      .orderBy('send_date', 'desc')
      .limit(5);
    const campaignId = input.campaign_id;
    prevQuery =
      campaignId != null ? prevQuery.where('campaign_id', '=', campaignId) : prevQuery.where('campaign_id', 'is', null);
    return prevQuery.execute();
  }
}
