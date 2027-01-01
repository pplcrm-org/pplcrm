import type { EmailStatus } from '../../../../../../../libs/common/src';
import type { Models, TypeTenantId } from '../../../../../../../libs/common/src/lib/kysely.models';
import { SPECIAL_FOLDERS } from '../../../../../../../libs/common/src';

import type { Expression, Selectable, SqlBool, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { AnyEB } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { typedPattern } from '../../../lib/like-escape';
import { resolvePageWindow } from '../../../lib/paging';
import { knockNotUndone } from '../../../lib/undone-knock';
import { findUserToNotify, type AssigneeNotificationTarget } from '../../../lib/tenant-members';
import { EmailAttachmentsRepo } from './email-attachments.repo';
import { EmailHeadersRepo } from './email-headers.repo';
import { EmailRecipientsRepo } from './email-recipients.repo';
import { EmailTrashRepo } from './email-trash.repo';
import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';

type AuthUserRow = Selectable<Models['authusers']>;

/** The id of a message in a connected mailbox, as the CHECK on `deleted_provider_messages` requires it. */
const PROVIDER_MESSAGE_ID = '^(google|ms):.';

/** Inbox list order by date sent: newest first (the default) or oldest first. */
export type InboxSortOrder = 'newest' | 'oldest';

/** Folders of mail the workspace wrote. Every sender there is a colleague, so the search reads the To line as well. */
const OUTGOING_FOLDERS: string[] = [ALL_FOLDERS.OUTBOX, ALL_FOLDERS.SENT];

type PersonRow = Selectable<Models['persons']>;

/** The person shown next to an email, with the name of their company if they have one. */
export interface EmailSenderPerson extends Pick<
  PersonRow,
  'id' | 'first_name' | 'last_name' | 'email' | 'mobile' | 'notes' | 'preferred_contact'
> {
  company_name: Selectable<Models['companies']>['name'] | null;
}

/** How a sender stands with one campaign. */
export interface SenderStanding {
  campaign_name: string | null;
  support_level: string | null;
  given: { currency: string; cents: number }[];
  last_knock: { at: Date; outcome: string } | null;
}

/**
 * The display names of whoever last replied to / forwarded the email from the CRM, read per row
 * (a page is at most a few dozen rows, and most have no marker). Null when nobody did, when the
 * reply was written in the mailbox itself, or when the user has no name.
 */
function answererNames() {
  return [
    sql<string | null>`(SELECT nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') FROM authusers u
      WHERE u.id = emails.replied_by_id AND u.tenant_id = emails.tenant_id)`.as('replied_by_name'),
    sql<string | null>`(SELECT nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') FROM authusers u
      WHERE u.id = emails.forwarded_by_id AND u.tenant_id = emails.tenant_id)`.as('forwarded_by_name'),
  ];
}

export class EmailRepo extends BaseRepository<'emails'> {
  private emailAttachmentsRepo = new EmailAttachmentsRepo();
  private emailHeadersRepo = new EmailHeadersRepo();
  private emailRecipientsRepo = new EmailRecipientsRepo();
  private emailTrashRepo = new EmailTrashRepo();

  constructor() {
    super('emails');
  }

  /** Open Inbox conversations assigned to this user — the "Mine" triage count,
   *  as a single cheap scalar for the sidebar badge. */
  public async countAssignedOpen(user_id: string, tenant_id: string, campaign_id: string): Promise<number> {
    const row = await this.getSelect()
      .select((eb) => eb.fn.countAll().as('count'))
      .where('tenant_id', '=', tenant_id)
      .where('campaign_id', '=', campaign_id)
      .where('assigned_to', '=', user_id)
      .where('status', '=', 'open')
      .where('folder_id', '=', ALL_FOLDERS.INBOX)
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  public async emptyTrash(tenantId: string) {
    return this.transaction().execute(async (trx) => {
      // Locked, so that exactly the emails that are remembered are the ones deleted.
      const inTrash = await this.getSelect(trx)
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('folder_id', '=', ALL_FOLDERS.TRASH)
        .forUpdate()
        .execute();
      const ids = inTrash.map((row) => String(row.id));
      await this.rememberDeletedMessages(tenantId, ids, trx);

      const res = await this.getDelete(trx)
        .where('tenant_id', '=', tenantId)
        .where(sql<boolean>`id = ANY(${ids}::bigint[])`)
        .executeTakeFirst();

      // email_trash rows should be cleaned via FK ON DELETE CASCADE
      return Number(res.numDeletedRows ?? 0);
    });
  }

  /**
   * Record which mailbox messages these emails are, before staff delete them for good. The message is
   * still in Gmail or Outlook, and `EmailIngesterService.ingestEmail` leaves out a recorded one instead
   * of storing it as a new email. Call it in the transaction that deletes the emails. An email that no
   * mailbox holds has no provider id and is passed over.
   */
  public async rememberDeletedMessages(tenant_id: string, emailIds: string[], trx: Transaction<Models>): Promise<void> {
    if (emailIds.length === 0) return;
    await trx
      .insertInto('deleted_provider_messages')
      .columns(['tenant_id', 'campaign_id', 'provider_message_id', 'internet_message_id', 'date_sent'])
      .expression((eb) =>
        eb
          .selectFrom('emails as e')
          .leftJoin('email_headers as h', (join) =>
            join.onRef('h.email_id', '=', 'e.id').on('h.tenant_id', '=', tenant_id),
          )
          .select([
            'e.tenant_id',
            'e.campaign_id',
            sql<string>`e.provider_message_id`.as('provider_message_id'),
            'h.internet_message_id',
            'e.date_sent',
          ])
          .where('e.tenant_id', '=', tenant_id)
          .where(sql<boolean>`e.id = ANY(${emailIds}::bigint[])`)
          .where('e.provider_message_id', '~', PROVIDER_MESSAGE_ID),
      )
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  public async getAttachmentsByEmailId(tenant_id: string, email_id: string) {
    return this.emailAttachmentsRepo.getByEmailId(tenant_id, email_id);
  }

  // getByFolder was removed: it was a fully unbounded selectAll() of a folder with no callers —
  // exactly the kind of latent whole-mailbox read the paging backstop exists to prevent.

  public async getByFolderWithAttachmentFlag(
    user_id: string,
    tenant_id: string,
    campaign_id: string,
    folder_id: string,
    limit?: number,
    offset?: number,
    sort: InboxSortOrder = 'newest',
    search?: string,
  ) {
    const whereForFolder = this.buildFolderPredicate(folder_id, user_id);
    const direction = sort === 'oldest' ? 'asc' : 'desc';

    let q = this.getSelect()
      .leftJoin('email_headers as eh', 'eh.email_id', 'emails.id')
      .leftJoin('email_read_states as ers', (join) =>
        join
          .onRef('ers.email_id', '=', 'emails.id')
          .on('ers.user_id', '=', user_id)
          .on('ers.tenant_id', '=', tenant_id),
      )
      // Sender matching is TWO joins (primary address, then email2) instead of one join with an
      // OR across both columns: an OR'd join condition can only be hash/merge-joined by reading
      // the tenant's whole persons table per page, while two strict equality joins each drive the
      // matching index (idx_persons_tenant_email_btree / _email2_lookup) as a per-row
      // probe. COALESCE below prefers the primary-address match, like the OR's left operand did.
      .leftJoin('persons as p_sender', (join) =>
        join.onRef('p_sender.tenant_id', '=', 'emails.tenant_id').onRef('p_sender.email', '=', 'emails.from_email'),
      )
      //
      // The first address belongs to one person in a workspace, the second one can be shared (a
      // couple, an office). A plain join returned an email once per person, so pages held repeats and
      // older emails could not be reached. The person who was added first gives the name.
      .leftJoinLateral(
        (eb) =>
          eb
            .selectFrom('persons as p')
            .select(['p.first_name', 'p.last_name'])
            .whereRef('p.tenant_id', '=', 'emails.tenant_id')
            .whereRef('p.email2', '=', 'emails.from_email')
            .orderBy('p.id')
            .limit(1)
            .as('p_sender2'),
        (join) => join.onTrue(),
      )
      // `date_sent` now comes from selectAll('emails') — it is denormalized onto the row and kept
      // in step with the header, so selecting eh.date_sent as well would duplicate the alias.
      .selectAll('emails')
      .select(answererNames)
      .select(sql<string | null>`coalesce(p_sender.first_name, p_sender2.first_name)`.as('sender_first_name'))
      .select(sql<string | null>`coalesce(p_sender.last_name, p_sender2.last_name)`.as('sender_last_name'))
      // Attachment count as a CORRELATED scalar subselect, probed per visible row. This was a
      // joined `GROUP BY email_id` aggregate over the tenant's ENTIRE email_attachments table —
      // Postgres cannot push the page's email ids through a grouped derived table, so every
      // 25-row page load re-aggregated every attachment the tenant has ever synced.
      .select(
        sql<number>`(SELECT COUNT(*)::int FROM email_attachments ac
          WHERE ac.tenant_id = emails.tenant_id AND ac.email_id = emails.id)`.as('attachment_count'),
      )
      // boolean has_attachment via EXISTS (fast)
      .select((eb) =>
        eb
          .exists(
            eb
              .selectFrom('email_attachments as a')
              .select('a.id')
              .whereRef('a.tenant_id', '=', 'emails.tenant_id')
              .whereRef('a.email_id', '=', 'emails.id'),
          )
          .as('has_attachment'),
      )
      .select((eb) => eb.fn.coalesce(eb.ref('ers.is_read'), eb.val(false)).as('is_read'))
      .where('emails.tenant_id', '=', tenant_id)
      .where('emails.campaign_id', '=', campaign_id)
      .where((eb) => whereForFolder(eb))
      // One indexed column on one table (idx_emails_inbox_sort, added by the 2026-07-26 sort-indexes migration). This was
      // `coalesce(eh.date_sent, emails.created_at)` — a COALESCE across a join, which no index
      // can serve, so every page load fetched the tenant's whole mailbox and sorted it externally.
      //
      // "oldest" is the exact reverse of "newest" (ASC sorts NULL last where DESC sorts it first),
      // so the same index serves both directions and paging stays stable either way.
      .orderBy('emails.date_sent', direction)
      // Paging tiebreaker: timestamps collide (bulk syncs land whole batches with
      // identical date_sent), and without a unique sort key limit/offset pages can
      // repeat or skip rows. `emails.id` makes the order total and stable.
      .orderBy('emails.id', direction);

    // No index serves ILIKE under row-level security, so this reads the folder in date order until the
    // page is full: a text that few emails contain reads all of it.
    if (search) {
      const pattern = `%${typedPattern(search)}%`;
      q = q.where((eb) =>
        eb.or([
          eb('emails.subject', 'ilike', pattern),
          eb('emails.from_email', 'ilike', pattern),
          eb('emails.from_name', 'ilike', pattern),
          // The name the list shows for a sender who is in People.
          sql<boolean>`concat_ws(' ', coalesce(p_sender.first_name, p_sender2.first_name),
            coalesce(p_sender.last_name, p_sender2.last_name)) ILIKE ${pattern}`,
          eb.and([eb('emails.folder_id', 'in', OUTGOING_FOLDERS), eb('emails.to_email', 'ilike', pattern)]),
        ]),
      );
    }

    // The paging backstop, like every other list read: an omitted limit used to mean NO limit —
    // the whole folder through six joins. The shipped client always sends one; this guards the
    // contract. resolvePageWindow honours explicit limit/offset and defaults otherwise.
    const page = resolvePageWindow({ limit, offset }, 100);
    q = q.limit(page.limit).offset(page.offset);

    return q.execute();
  }

  public async getByIdsInFolder(
    tenant_id: string,
    emailIds: string[],
    folder_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['emails']>, 'id'>[]> {
    if (!emailIds?.length) return [];
    return this.getSelect(trx)
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('folder_id', '=', folder_id)
      .where('id', 'in', emailIds)
      .execute();
  }

  public async getEmailCountsByFolder(
    user_id: string,
    tenant_id: string,
    campaign_id: string,
  ): Promise<Record<string, number>> {
    // 1) Regular per-folder counts. Detached rows are excluded here for the same reason
    //    buildFolderPredicate hides them: they are not in that mailbox folder any more, so counting
    //    them would leave a badge number the list cannot account for. Trash counts the ones the user
    //    deleted here, as its list does.
    const regular = await this.getSelect()
      .select(['folder_id'])
      .select((eb) => eb.fn.count('id').as('count'))
      .where('tenant_id', '=', tenant_id)
      .where('campaign_id', '=', campaign_id)
      .where((eb) =>
        eb.or([
          eb('detached_at', 'is', null),
          eb.and([eb('folder_id', '=', ALL_FOLDERS.TRASH), eb('deleted_at', 'is not', null)]),
        ]),
      )
      .groupBy('folder_id')
      .execute();

    // 2) Virtual counts (tenant-wide, not grouped) + Inbox unread count
    const virtual = await this.getSelect()
      .leftJoin('email_read_states as ers', (join) =>
        join
          .onRef('ers.email_id', '=', 'emails.id')
          .on('ers.user_id', '=', user_id)
          .on('ers.tenant_id', '=', tenant_id),
      )
      // Each filter mirrors the matching branch of buildFolderPredicate, including which ones
      // count detached messages: "assigned" and "favourites" do, the mailbox-shaped ones do not.
      .select(() => [
        sql<string>`count(*) filter (where status = 'open' and folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null)`.as(
          'all_open',
        ),
        sql<string>`count(*) filter (where status = 'closed' and folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null)`.as(
          'closed',
        ),
        sql<string>`count(*) filter (where assigned_to = ${user_id} and status = 'open' and folder_id = ${ALL_FOLDERS.INBOX})`.as(
          'assigned',
        ),
        sql<string>`count(*) filter (where assigned_to is null and status = 'open' and folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null)`.as(
          'unassigned',
        ),
        sql<string>`count(*) filter (where is_favourite = true and status = 'open' and folder_id = ${ALL_FOLDERS.INBOX})`.as(
          'favourites',
        ),
        sql<string>`count(*) filter (where folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null and (ers.is_read is not true))`.as(
          'inbox_unread',
        ),
      ])
      .where('emails.tenant_id', '=', tenant_id)
      .where('emails.campaign_id', '=', campaign_id)
      .executeTakeFirst();

    const counts: Record<string, number> = {};

    // Real folders
    for (const row of regular) {
      counts[row.folder_id] = Number(row.count ?? 0);
    }

    // Override Inbox count with the unread count
    counts[ALL_FOLDERS.INBOX] = Number(virtual?.inbox_unread ?? 0);

    // Virtual folders (COALESCE to 0 if tenant has no emails)
    counts[SPECIAL_FOLDERS.ALL_OPEN] = Number(virtual?.all_open ?? 0);
    counts[SPECIAL_FOLDERS.CLOSED] = Number(virtual?.closed ?? 0);
    counts[SPECIAL_FOLDERS.ASSIGNED_TO_ME] = Number(virtual?.assigned ?? 0);
    counts[SPECIAL_FOLDERS.UNASSIGNED] = Number(virtual?.unassigned ?? 0);
    counts[SPECIAL_FOLDERS.FAVOURITES] = Number(virtual?.favourites ?? 0);

    return counts;
  }

  public async getEmailWithHeadersAndRecipients(tenant_id: string, email_id: string, user_id?: string) {
    let query = this.getSelect()
      .selectAll('emails')
      .select(answererNames)
      .where('emails.tenant_id', '=', tenant_id)
      .where('emails.id', '=', email_id);

    if (user_id) {
      query = query
        .leftJoin('email_read_states as ers', (join) =>
          join
            .onRef('ers.email_id', '=', 'emails.id')
            .on('ers.user_id', '=', user_id)
            .on('ers.tenant_id', '=', tenant_id),
        )
        .select((eb) => eb.fn.coalesce(eb.ref('ers.is_read'), eb.val(false)).as('is_read'));
    }

    const email = await query.executeTakeFirst();
    if (!email) return null;

    const emailHeaders = await this.emailHeadersRepo.getByEmailId(tenant_id, email_id);

    const [toRecipients, ccRecipients, bccRecipients] = await Promise.all([
      this.emailRecipientsRepo.getByEmailIdAndKind(tenant_id, email_id, 'to'),
      this.emailRecipientsRepo.getByEmailIdAndKind(tenant_id, email_id, 'cc'),
      this.emailRecipientsRepo.getByEmailIdAndKind(tenant_id, email_id, 'bcc'),
    ]);

    return {
      ...email,
      headers_json: emailHeaders?.headers_json ?? null,
      raw_headers: emailHeaders?.raw_headers ?? null,
      date_sent: emailHeaders?.date_sent ?? null,
      to_list: toRecipients,
      cc_list: ccRecipients,
      bcc_list: bccRecipients,
    };
  }

  public async hasAttachments(tenant_id: string, email_id: string): Promise<boolean> {
    return this.emailAttachmentsRepo.hasAttachment(tenant_id, email_id);
  }

  public async assignEmail(tenant_id: string, id: string, user_id: string | null) {
    return this.getUpdate()
      .set({ assigned_to: user_id })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
  }

  /** Gives the emails to `user_id` (null: to nobody). Returns the ids that had another owner before. */
  public async assignMany(tenant_id: string, ids: string[], user_id: string | null): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.getUpdate()
      .set({ assigned_to: user_id })
      .where('tenant_id', '=', tenant_id)
      .where('id', 'in', ids)
      .where('assigned_to', 'is distinct from', user_id)
      .returning('id')
      .execute();
    return rows.map((row) => String(row.id));
  }

  public async getAssignmentStats(input: { tenant_id: string; user_id: string }) {
    const row = await this.getSelect()
      .select(() => [
        sql<string>`count(*)`.as('total'),
        sql<string>`count(*) filter (where status = 'open')`.as('open'),
        sql<string>`count(*) filter (where status = 'closed')`.as('closed'),
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('assigned_to', '=', input.user_id)
      .executeTakeFirst();

    return {
      total: Number(row?.total ?? 0),
      open: Number(row?.open ?? 0),
      closed: Number(row?.closed ?? 0),
    };
  }

  /**
   * Move emails to Trash, remembering the folder each came from (email_trash) so
   * {@link restoreFromTrash} can put it back. Runs on `trx` when given, else in its own transaction.
   * Returns the ids of the emails that exist and were moved.
   */
  public async moveToTrash(tenant_id: string, emailIds: string[], trx?: Transaction<Models>): Promise<string[]> {
    if (!emailIds?.length) return [];
    if (!trx) return this.transaction().execute((t) => this.moveToTrash(tenant_id, emailIds, t));

    const trashFolderId = ALL_FOLDERS.TRASH;

    // Remember provenance (skip ones already in Trash)
    await this.emailTrashRepo.addFromEmails({ tenant_id, emailIds, folder_id: trashFolderId }, trx);

    const moved = await this.getUpdate(trx)
      .set({ folder_id: trashFolderId, deleted_at: new Date() })
      .where('tenant_id', '=', tenant_id)
      .where('id', 'in', emailIds)
      .returning('id')
      .execute();

    return moved.map((r) => String(r.id));
  }

  /**
   * Move one email to `folder_id`. Trash goes through {@link moveToTrash}, so the email_trash
   * provenance row that restore depends on is written. Any other target clears `deleted_at` and the
   * email's email_trash row, so a later trash-then-restore returns it to where it really came from.
   * It also clears `detached_at`: Trash lists detached emails that were deleted here, and one the
   * user moves out of Trash must be visible in the folder they chose.
   * Returns the updated row, or undefined when no such email exists.
   */
  public async moveToFolder(
    tenant_id: string,
    id: string,
    folder_id: string,
  ): Promise<Selectable<Models['emails']> | undefined> {
    return this.transaction().execute(async (trx) => {
      if (folder_id === ALL_FOLDERS.TRASH) {
        await this.moveToTrash(tenant_id, [id], trx);
      } else {
        await this.getUpdate(trx)
          .set({ folder_id, deleted_at: null, detached_at: null })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', id)
          .executeTakeFirst();
        await this.emailTrashRepo.deleteByEmailIds(
          { tenant_id: tenant_id as TypeTenantId<'email_trash'>, emailIds: [id] },
          trx,
        );
      }
      return this.getSelect(trx).selectAll().where('tenant_id', '=', tenant_id).where('id', '=', id).executeTakeFirst();
    });
  }

  /**
   * Put trashed emails back in the folder they came from. Returns the ids that were restored.
   *
   * An email deleted in Gmail or Outlook is synced into Trash without an email_trash row, so there
   * is no folder to go back to: it goes to Sent when it was sent from a mailbox connected to its
   * campaign, otherwise to the Inbox. The mailbox itself is not changed.
   *
   * Restoring clears `detached_at` too. The folder lists hide an email that has left the mailbox
   * folder, and here the user has asked to see it again.
   */
  public async restoreFromTrash(tenantId: string, emailIds: string[]): Promise<string[]> {
    if (!emailIds?.length) return [];

    return this.transaction().execute(async (trx) => {
      // UPDATE emails e
      // SET folder_id = et.from_folder_id, deleted_at = null
      // FROM email_trash et
      // WHERE e.tenant_id = et.tenant_id AND e.id = et.email_id
      //   AND e.tenant_id = :tenantId AND e.id IN (:emailIds)

      const updated = await this.getUpdate(trx)
        .set({
          folder_id: sql`et.from_folder_id`,
          deleted_at: null,
          detached_at: null,
        })
        .from('email_trash as et')
        .whereRef('et.tenant_id', '=', 'emails.tenant_id')
        .whereRef('et.email_id', '=', 'emails.id')
        .where('emails.tenant_id', '=', tenantId)
        .where('emails.id', 'in', emailIds)
        .returning('emails.id')
        .execute();

      const updatedWithoutProvenance = await this.getUpdate(trx)
        .set({
          folder_id: sql`case when lower(emails.from_email) in (
            select lower(g.google_email) from google_oauth_tokens g
            where g.tenant_id = emails.tenant_id and g.campaign_id = emails.campaign_id
            union all
            select lower(m.ms_email) from ms_oauth_tokens m
            where m.tenant_id = emails.tenant_id and m.campaign_id = emails.campaign_id
          ) then ${ALL_FOLDERS.SENT}::bigint else ${ALL_FOLDERS.INBOX}::bigint end`,
          deleted_at: null,
          detached_at: null,
        })
        .where('emails.tenant_id', '=', tenantId)
        .where('emails.id', 'in', emailIds)
        .where('emails.folder_id', '=', ALL_FOLDERS.TRASH)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('email_trash')
                .select('email_trash.id')
                .where('email_trash.tenant_id', '=', tenantId)
                .whereRef('email_trash.email_id', '=', 'emails.id'),
            ),
          ),
        )
        .returning('emails.id')
        .execute();

      // Clean up only the provenance rows we used
      await this.emailTrashRepo.deleteByEmailIds({ tenant_id: tenantId as TypeTenantId<'email_trash'>, emailIds }, trx);

      return [...updated, ...updatedWithoutProvenance].map((r) => String(r.id));
    });
  }

  /** Returns the stored flag, or undefined when no such email exists. */
  public async setFavourite(tenant_id: string, id: string, is_favourite: boolean): Promise<boolean | undefined> {
    const row = await this.getUpdate()
      .set({ is_favourite })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', id)
      .returning('is_favourite')
      .executeTakeFirst();
    return row?.is_favourite;
  }

  /** Returns the stored status, or undefined when no such email exists. */
  public async setStatus(tenant_id: string, id: string, status: EmailStatus): Promise<EmailStatus | undefined> {
    const row = await this.getUpdate()
      .set({ status })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', id)
      .returning('status')
      .executeTakeFirst();
    return row ? status : undefined;
  }

  /** Returns the ids whose status was another one before. A stored null counts as open. */
  public async setStatusMany(tenant_id: string, ids: string[], status: EmailStatus): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.getUpdate()
      .set({ status })
      .where('tenant_id', '=', tenant_id)
      .where('id', 'in', ids)
      .where((eb) => eb(eb.fn.coalesce('status', eb.val('open')), '<>', status))
      .returning('id')
      .execute();
    return rows.map((row) => String(row.id));
  }

  /**
   * Which listings show a DETACHED message — one the provider stopped listing in the folder it was
   * synced from, because the user archived it, moved it, or a rule filed it.
   *
   * A detached row is kept in full (comments, assignee, status, favourite flag), but it must stop
   * sitting in the CRM's copy of that mailbox folder — a message archived in Outlook is not still
   * in the inbox. So every listing that mirrors the mailbox excludes it: the real folders, plus the
   * triage views over the inbox stream (All open, Closed, Unassigned).
   *
   * The two exceptions are the worklists that exist only because somebody in the CRM acted on the
   * message: "Assigned to me" and "Favourites". Those keep showing it, so archiving a message
   * upstream does not silently drop it off the assignee's list. It also means the comments on such
   * a message stay reachable through the UI rather than only through a stored link.
   *
   * Trash shows a detached message the user deleted here (`deleted_at` is set): deleting took it off
   * those worklists, and without this it would be in no list at all.
   */
  private buildFolderPredicate(folder_id: string, user_id: string): (eb: AnyEB) => Expression<SqlBool> {
    const attached = (eb: AnyEB) => eb('emails.detached_at', 'is', null);

    switch (folder_id) {
      case SPECIAL_FOLDERS.ALL_OPEN:
        return (eb) =>
          eb.and([eb('emails.status', '=', 'open'), eb('emails.folder_id', '=', ALL_FOLDERS.INBOX), attached(eb)]);
      case SPECIAL_FOLDERS.CLOSED:
        return (eb) =>
          eb.and([eb('emails.status', '=', 'closed'), eb('emails.folder_id', '=', ALL_FOLDERS.INBOX), attached(eb)]);
      case SPECIAL_FOLDERS.ASSIGNED_TO_ME:
        // Deliberately not filtered by `detached_at` — see the note above.
        return (eb) =>
          eb.and([
            eb('emails.assigned_to', '=', user_id),
            eb('emails.status', '=', 'open'),
            eb('emails.folder_id', '=', ALL_FOLDERS.INBOX),
          ]);
      case SPECIAL_FOLDERS.UNASSIGNED:
        return (eb) =>
          eb.and([
            eb('emails.assigned_to', 'is', null),
            eb('emails.status', '=', 'open'),
            eb('emails.folder_id', '=', ALL_FOLDERS.INBOX),
            attached(eb),
          ]);
      case SPECIAL_FOLDERS.FAVOURITES:
        // Deliberately not filtered by `detached_at` — see the note above.
        return (eb) =>
          eb.and([
            eb('emails.is_favourite', '=', true),
            eb('emails.status', '=', 'open'),
            eb('emails.folder_id', '=', ALL_FOLDERS.INBOX),
          ]);
      case ALL_FOLDERS.TRASH:
        return (eb) =>
          eb.and([
            eb('emails.folder_id', '=', ALL_FOLDERS.TRASH),
            eb.or([attached(eb), eb('emails.deleted_at', 'is not', null)]),
          ]);
      default:
        // Real folder
        return (eb) => eb.and([eb('emails.folder_id', '=', folder_id), attached(eb)]);
    }
  }

  /** The campaign a user is limited to, if any. */
  public findUserCampaign(tenant_id: string, user_id: string): Promise<Pick<AuthUserRow, 'campaign_id'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select('campaign_id')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .executeTakeFirst();
  }

  /** The campaign an email belongs to. Runs on `trx` when one is given. */
  public findCampaignId(
    tenant_id: string,
    email_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['emails']>, 'campaign_id'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('emails')
      .select('campaign_id')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', email_id)
      .executeTakeFirst();
  }

  /** The campaigns these emails belong to, each once. */
  public async findCampaignIds(tenant_id: string, email_ids: string[]): Promise<string[]> {
    if (email_ids.length === 0) return [];
    const rows = await this.getSelect()
      .select('campaign_id')
      .distinct()
      .where('tenant_id', '=', tenant_id)
      .where('id', 'in', email_ids)
      .execute();
    return rows.map((row) => String(row.campaign_id));
  }

  /** The role, campaign and name of a user who is neither deactivated nor deleted. */
  public findActiveAssignee(
    tenant_id: string,
    user_id: string,
  ): Promise<Pick<AuthUserRow, 'role' | 'campaign_id' | 'first_name' | 'last_name'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select(['role', 'campaign_id', 'first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
  }

  /**
   * The assignee's address and notification preferences. Delegates to the shared lookup so the
   * inbox applies the same rule as tasks and contacts: only live (not deactivated or deleted)
   * users of this tenant are notified.
   */
  public findUserContactAndPreferences(
    tenant_id: string,
    user_id: string,
  ): Promise<AssigneeNotificationTarget | undefined> {
    return findUserToNotify(this.db, tenant_id, user_id);
  }

  /** The address an email was sent from. */
  public findSenderAddress(
    tenant_id: string,
    email_id: string,
  ): Promise<Pick<Selectable<Models['emails']>, 'from_email'> | undefined> {
    return this.db
      .selectFrom('emails')
      .select('from_email')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', email_id)
      .executeTakeFirst();
  }

  /** A person whose first or second email, compared in lower case, equals `lowerCaseEmail`. */
  public findPersonByEmailAddress(tenant_id: string, lowerCaseEmail: string): Promise<EmailSenderPerson | undefined> {
    return this.db
      .selectFrom('persons')
      .leftJoin('companies', 'companies.id', 'persons.company_id')
      .select([
        'persons.id',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'persons.notes',
        'persons.preferred_contact',
        'companies.name as company_name',
      ])
      .where('persons.tenant_id', '=', tenant_id)
      .where((eb) => eb.or([eb('persons.email', '=', lowerCaseEmail), eb('persons.email2', '=', lowerCaseEmail)]))
      .executeTakeFirst();
  }

  /**
   * How a person stands with one campaign: support level, gifts and the last time somebody knocked.
   * Shown beside an email, so the reader knows whom they are answering.
   */
  public async findStandingOfPerson(
    tenant_id: string,
    person_id: string,
    campaign_id: string,
  ): Promise<SenderStanding> {
    const facts = await this.db
      .selectFrom('campaigns')
      .leftJoin('campaign_person_facts as f', (join) =>
        join
          .onRef('f.campaign_id', '=', 'campaigns.id')
          .onRef('f.tenant_id', '=', 'campaigns.tenant_id')
          .on('f.person_id', '=', person_id),
      )
      .select(['campaigns.name as campaign_name', 'f.support_level'])
      .where('campaigns.tenant_id', '=', tenant_id)
      .where('campaigns.id', '=', campaign_id)
      .executeTakeFirst();
    const gifts = await this.db
      .selectFrom('donations')
      .select(['currency', sql<string>`COALESCE(SUM(kept_amount), 0)`.as('cents')])
      .where('tenant_id', '=', tenant_id)
      .where('person_id', '=', person_id)
      .where('campaign_id', '=', campaign_id)
      .where('status', '=', 'succeeded')
      .groupBy('currency')
      .execute();
    const knock = await this.db
      .selectFrom('turf_knocks as k')
      .innerJoin('turfs as t', (join) => join.onRef('t.id', '=', 'k.turf_id').onRef('t.tenant_id', '=', 'k.tenant_id'))
      .select(['k.knocked_at', 'k.outcome'])
      .where('k.tenant_id', '=', tenant_id)
      .where('k.person_id', '=', person_id)
      .where('t.campaign_id', '=', campaign_id)
      .where(knockNotUndone('k'))
      .orderBy('k.knocked_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return {
      campaign_name: facts?.campaign_name ?? null,
      support_level: facts?.support_level ?? null,
      given: gifts.map((gift) => ({ currency: gift.currency, cents: Number(gift.cents) })),
      last_knock: knock ? { at: knock.knocked_at, outcome: knock.outcome } : null,
    };
  }

  /** The tags and issues attached to a person. */
  public findTagsOfPerson(
    tenant_id: string,
    person_id: PersonRow['id'],
  ): Promise<Pick<Selectable<Models['tags']>, 'name' | 'color' | 'type'>[]> {
    return this.db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select(['tags.name', 'tags.color', 'tags.type'])
      .where('map_peoples_tags.tenant_id', '=', tenant_id)
      .where('map_peoples_tags.person_id', '=', person_id)
      .execute();
  }

  /** Records whether a user has read an email, replacing what was recorded before. */
  public async upsertReadState(input: {
    tenant_id: string;
    user_id: string;
    email_id: string;
    is_read: boolean;
  }): Promise<void> {
    const { tenant_id, user_id, email_id, is_read } = input;
    await this.db
      .insertInto('email_read_states')
      .values({
        tenant_id,
        user_id,
        email_id,
        is_read,
      })
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'user_id', 'email_id']).doUpdateSet({
          is_read,
        }),
      )
      .execute();
  }
}
