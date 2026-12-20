import type { EmailStatus } from '../../../../../../../libs/common/src';
import type { Models, TypeTenantId } from '../../../../../../../libs/common/src/lib/kysely.models';
import { SPECIAL_FOLDERS } from '../../../../../../../libs/common/src';

import type { Selectable, Transaction, UpdateResult } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import { EmailAttachmentsRepo } from './email-attachments.repo';
import { EmailHeadersRepo } from './email-headers.repo';
import { EmailRecipientsRepo } from './email-recipients.repo';
import { EmailTrashRepo } from './email-trash.repo';
import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';

type AuthUserRow = Selectable<Models['authusers']>;
type PersonRow = Selectable<Models['persons']>;

/** The address and first name of a user, with the notification preferences of their profile if they have one. */
export interface UserContactAndPreferences {
  email: AuthUserRow['email'];
  first_name: AuthUserRow['first_name'];
  profile_preferences: Selectable<Models['profiles']>['preferences'] | null;
}

/** The person shown next to an email, with the name of their company if they have one. */
export interface EmailSenderPerson extends Pick<
  PersonRow,
  'id' | 'first_name' | 'last_name' | 'email' | 'mobile' | 'notes'
> {
  company_name: Selectable<Models['companies']>['name'] | null;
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
      const trashId = ALL_FOLDERS.TRASH;

      const res = await this.getDelete(trx)
        .where('tenant_id', '=', tenantId)
        .where('folder_id', '=', trashId)
        .executeTakeFirst();

      // email_trash rows should be cleaned via FK ON DELETE CASCADE
      return Number(res.numDeletedRows ?? 0);
    });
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
  ): Promise<any[]> {
    const whereForFolder = this.buildFolderPredicate(folder_id, user_id);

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
      // matching partial index (idx_persons_tenant_email_lookup / _email2_lookup) as a per-row
      // probe. COALESCE below prefers the primary-address match, like the OR's left operand did.
      .leftJoin('persons as p_sender', (join) =>
        join
          .onRef('p_sender.tenant_id', '=', 'emails.tenant_id')
          .on(sql<boolean>`lower(p_sender.email) = lower(emails.from_email)`),
      )
      .leftJoin('persons as p_sender2', (join) =>
        join
          .onRef('p_sender2.tenant_id', '=', 'emails.tenant_id')
          .on(sql<boolean>`lower(p_sender2.email2) = lower(emails.from_email)`),
      )
      // `date_sent` now comes from selectAll('emails') — it is denormalized onto the row and kept
      // in step with the header, so selecting eh.date_sent as well would duplicate the alias.
      .selectAll('emails')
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
      .orderBy('emails.date_sent', 'desc')
      // Paging tiebreaker: timestamps collide (bulk syncs land whole batches with
      // identical date_sent), and without a unique sort key limit/offset pages can
      // repeat or skip rows. `emails.id` makes the order total and stable.
      .orderBy('emails.id', 'desc');

    // The paging backstop, like every other list read: an omitted limit used to mean NO limit —
    // the whole folder through six joins. The shipped client always sends one; this guards the
    // contract. resolvePageWindow honours explicit limit/offset and defaults otherwise.
    const page = resolvePageWindow({ limit, offset }, 100);
    q = q.limit(page.limit).offset(page.offset);

    return q.execute();
  }

  public async getByIdsInFolder(tenant_id: string, emailIds: string[], folder_id: string) {
    if (!emailIds?.length) return [];
    return this.getSelect()
      .selectAll()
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
    //    them would leave a badge number the list cannot account for.
    const regular = await this.getSelect()
      .select(['folder_id'])
      .select((eb) => eb.fn.count('id').as('count'))
      .where('tenant_id', '=', tenant_id)
      .where('campaign_id', '=', campaign_id)
      .where('detached_at', 'is', null)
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
        sql<number>`count(*) filter (where status = 'open' and folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null)`.as(
          'all_open',
        ),
        sql<number>`count(*) filter (where status = 'closed' and folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null)`.as(
          'closed',
        ),
        sql<number>`count(*) filter (where assigned_to = ${user_id} and status = 'open' and folder_id = ${ALL_FOLDERS.INBOX})`.as(
          'assigned',
        ),
        sql<number>`count(*) filter (where assigned_to is null and status = 'open' and folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null)`.as(
          'unassigned',
        ),
        sql<number>`count(*) filter (where is_favourite = true and status = 'open' and folder_id = ${ALL_FOLDERS.INBOX})`.as(
          'favourites',
        ),
        sql<number>`count(*) filter (where folder_id = ${ALL_FOLDERS.INBOX} and detached_at is null and (ers.is_read is not true))`.as(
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

  public async getAssignmentStats(input: { tenant_id: string; user_id: string }) {
    const row = await this.getSelect()
      .select(() => [
        sql<number>`count(*)`.as('total'),
        sql<number>`count(*) filter (where status = 'open')`.as('open'),
        sql<number>`count(*) filter (where status = 'closed')`.as('closed'),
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

  public async moveToTrash(tenant_id: string, emailIds: string[]) {
    if (!emailIds?.length) return 0;

    return this.transaction().execute(async (trx) => {
      const trashFolderId = ALL_FOLDERS.TRASH;

      // Remember provenance (skip ones already in Trash)
      await this.emailTrashRepo.addFromEmails({ tenant_id, emailIds, folder_id: trashFolderId }, trx);

      const res = (await this.getUpdate(trx)
        .set({ folder_id: trashFolderId, deleted_at: new Date() })
        .where('tenant_id', '=', tenant_id)
        .where('id', 'in', emailIds)
        .executeTakeFirst()) as unknown as UpdateResult;

      return Number(res.numUpdatedRows ?? 0);
    });
  }

  public async restoreFromTrash(tenantId: string, emailIds: string[]): Promise<number> {
    if (!emailIds?.length) return 0;

    return this.transaction().execute(async (trx) => {
      // UPDATE emails e
      // SET folder_id = et.from_folder_id, deleted_at = null
      // FROM email_trash et
      // WHERE e.tenant_id = et.tenant_id AND e.id = et.email_id
      //   AND e.tenant_id = :tenantId AND e.id IN (:emailIds)

      const updated = (await this.getUpdate(trx)
        .set({
          folder_id: sql`et.from_folder_id`,
          deleted_at: null,
        })
        .from('email_trash as et')
        .whereRef('et.tenant_id', '=', 'emails.tenant_id')
        .whereRef('et.email_id', '=', 'emails.id')
        .where('emails.tenant_id', '=', tenantId)
        .where('emails.id', 'in', emailIds)
        .executeTakeFirst()) as unknown as UpdateResult;

      // Clean up only the provenance rows we used
      await this.emailTrashRepo.deleteByEmailIds({ tenant_id: tenantId as TypeTenantId<'email_trash'>, emailIds }, trx);

      return Number(updated?.numUpdatedRows ?? 0);
    });
  }

  public async setFavourite(tenant_id: string, id: string, is_favourite: boolean) {
    await this.getUpdate()
      .set({ is_favourite })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', id)
      .executeTakeFirst();

    return is_favourite;
  }

  public async setStatus(tenant_id: string, id: string, status: EmailStatus) {
    await this.getUpdate().set({ status }).where('tenant_id', '=', tenant_id).where('id', '=', id).executeTakeFirst();
    return status;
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
   */
  private buildFolderPredicate(folder_id: string, user_id: string): (eb: any) => any {
    const attached = (eb: any) => eb('emails.detached_at', 'is', null);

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

  /** The role and campaign of a user who is neither deactivated nor deleted. */
  public findActiveUserRoleAndCampaign(
    tenant_id: string,
    user_id: string,
  ): Promise<Pick<AuthUserRow, 'role' | 'campaign_id'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select(['role', 'campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
  }

  public findUserContactAndPreferences(
    tenant_id: string,
    user_id: string,
  ): Promise<UserContactAndPreferences | undefined> {
    return this.db
      .selectFrom('authusers')
      .leftJoin('profiles', 'profiles.auth_id', 'authusers.id')
      .select(['authusers.email', 'authusers.first_name', 'profiles.preferences as profile_preferences'])
      .where('authusers.tenant_id', '=', tenant_id)
      .where('authusers.id', '=', user_id)
      .executeTakeFirst();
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
        'companies.name as company_name',
      ])
      .where('persons.tenant_id', '=', tenant_id)
      .where((eb) =>
        eb.or([
          eb(sql`lower(persons.email)`, '=', lowerCaseEmail),
          eb(sql`lower(persons.email2)`, '=', lowerCaseEmail),
        ]),
      )
      .executeTakeFirst();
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
