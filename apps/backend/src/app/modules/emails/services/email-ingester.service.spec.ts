import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BaseRepository } from '../../../lib/base.repo';
import { EmailIngesterService, type IngestableEmail } from './email-ingester.service';

// Integration tests for sync de-duplication against locally composed/sent emails.
//
// Microsoft Graph reassigns a message's ID when it moves between folders
// (e.g. Drafts -> Sent), so the optimistically-saved local copy and the
// copy pulled back by sync have different provider IDs. The stable
// internetMessageId header is used to reconcile them. These tests guard
// against the duplicate-in-Sent regression and preserve the send-to-self
// (Sent + Inbox) behaviour.
describe('EmailIngesterService dedup (integration)', () => {
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let ingester: EmailIngesterService;

  const SENT = '3';
  const INBOX = '11';

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    ingester = new EmailIngesterService(db, 'ms');

    await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Test Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    for (const table of ['email_recipients', 'email_attachments', 'email_headers', 'email_bodies']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  // Mirrors what the send route persists: a local copy in Sent tagged with the
  // draft's provider ID, with the stable Message-ID in email_headers.
  async function seedLocalSentEmail(internetMessageId: string, draftId: string) {
    const created = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: SENT,
        from_email: `user-${userId}@example.com`,
        to_email: 'external@gmail.com',
        subject: 'Hello',
        provider_message_id: `ms:${draftId}`,
        assigned_to: userId,
        is_favourite: false,
        status: 'open',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await db
      .insertInto('email_headers')
      .values({
        tenant_id: tenantId,
        email_id: String(created.id),
        headers_json: JSON.stringify({ internetMessageId }),
        raw_headers: `Message-ID: ${internetMessageId}\r\nSubject: Hello\r\n`,
        date_sent: new Date(),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    return String(created.id);
  }

  /**
   * `stillInFolder` answers the ingester's "does the provider still list the stored id here?" —
   * false by default, as for a local copy tagged with a draft id that Graph replaced on send.
   */
  function makeIngestable(internetMessageId: string, providerId: string, stillInFolder = false): IngestableEmail {
    return {
      isStillInFolder: async () => stillInFolder,
      id: providerId,
      internetMessageId,
      fromEmail: `user-${userId}@example.com`,
      toEmail: 'external@gmail.com',
      subject: 'Hello',
      dateSent: new Date(),
      bodyHtml: '<p>Hello</p>',
      recipients: [{ kind: 'to', name: null, email: 'external@gmail.com' }],
      attachments: [],
    };
  }

  const countByFolder = async (folderId: string) => {
    const rows = await db
      .selectFrom('emails')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('folder_id', '=', folderId)
      .execute();
    return rows.length;
  };

  it("stores the sender's name, and nothing when the provider only repeats the address", async () => {
    const store = async (id: string, fromName: string | null): Promise<string | null> => {
      const email = { ...makeIngestable(`<${rand()}@example.com>`, id), fromName };
      await ingester.ingestEmail(email, tenantId, campaignId, userId, INBOX);
      const row = await db
        .selectFrom('emails')
        .select('from_name')
        .where('tenant_id', '=', tenantId)
        .where('provider_message_id', 'like', `%${id}`)
        .executeTakeFirstOrThrow();
      return row.from_name;
    };
    expect(await store('NAMED', 'Jane Smith')).toBe('Jane Smith');
    expect(await store('REPEATED', `user-${userId}@example.com`)).toBeNull();
    expect(await store('MISSING', null)).toBeNull();
  });

  it('does not duplicate a sent email when sync returns it under a new provider ID', async () => {
    const imid = `<${rand()}@example.com>`;
    await seedLocalSentEmail(imid, 'DRAFT_ID');

    // Sync pulls the Sent item back with a DIFFERENT provider ID.
    const inserted = await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID'), tenantId, campaignId, userId, SENT);

    expect(inserted).toBe(false); // reconciled, not inserted
    expect(await countByFolder(SENT)).toBe(1);

    // The local copy's dedupe key should be refreshed to the new provider ID
    // so subsequent syncs match by provider id directly.
    const refreshed = await db
      .selectFrom('emails')
      .select('provider_message_id')
      .where('tenant_id', '=', tenantId)
      .where('folder_id', '=', SENT)
      .executeTakeFirst();
    expect(refreshed?.provider_message_id).toBe('ms:SENT_ID');
  });

  it('is idempotent across repeated syncs of the same sent item', async () => {
    const imid = `<${rand()}@example.com>`;
    await seedLocalSentEmail(imid, 'DRAFT_ID');

    await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID'), tenantId, campaignId, userId, SENT);
    await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID'), tenantId, campaignId, userId, SENT);
    await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID_2'), tenantId, campaignId, userId, SENT);

    expect(await countByFolder(SENT)).toBe(1);
  });

  it('keeps a single copy per folder for send-to-self (Sent + Inbox)', async () => {
    const imid = `<${rand()}@example.com>`;
    await seedLocalSentEmail(imid, 'DRAFT_ID');

    // Same message comes back from Sent and Inbox (each with its own provider ID).
    await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID'), tenantId, campaignId, userId, SENT);
    await ingester.ingestEmail(makeIngestable(imid, 'INBOX_ID'), tenantId, campaignId, userId, INBOX);

    expect(await countByFolder(SENT)).toBe(1);
    expect(await countByFolder(INBOX)).toBe(1);
  });

  it('handles send-to-self when Inbox is synced before Sent', async () => {
    const imid = `<${rand()}@example.com>`;
    await seedLocalSentEmail(imid, 'DRAFT_ID');

    await ingester.ingestEmail(makeIngestable(imid, 'INBOX_ID'), tenantId, campaignId, userId, INBOX);
    await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID'), tenantId, campaignId, userId, SENT);

    expect(await countByFolder(SENT)).toBe(1);
    expect(await countByFolder(INBOX)).toBe(1);
  });

  // The sender chooses the Message-ID, and it goes into a LIKE pattern. Unescaped, `%` and `_` in it
  // matched some other stored message: the new mail was dropped and the other one's key overwritten.
  it.each([
    ['%', (id: string) => `<${id}%>`],
    ['_', (id: string) => `<${id}_mail@example.com>`],
  ])('a Message-ID containing %s does not match a different message', async (_char, craft) => {
    const id = rand();
    await seedLocalSentEmail(`<${id}.mail@example.com>`, 'ORIGINAL');

    const crafted = makeIngestable(craft(id), 'CRAFTED');
    expect(await ingester.ingestEmail(crafted, tenantId, campaignId, userId, SENT)).toBe(true);

    const rows = await db
      .selectFrom('emails')
      .select('provider_message_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(rows.map((r: { provider_message_id: string }) => r.provider_message_id).sort()).toEqual([
      'ms:CRAFTED',
      'ms:ORIGINAL',
    ]);
  });

  it('a Message-ID containing %, _ and a backslash still matches its own message', async () => {
    const imid = `<${rand()}\\a_b%c@example.com>`;
    await seedLocalSentEmail(imid, 'DRAFT_ID');

    expect(await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID'), tenantId, campaignId, userId, SENT)).toBe(false);
    expect(await countByFolder(SENT)).toBe(1);
  });

  // Detaching is what the sync does when a message merely leaves the folder. Disconnecting the
  // mailbox is different: the user asked for the synced copy to be gone, and that must still
  // destroy everything, including the comments — otherwise "remove local emails" is a lie.
  describe('detach vs. destroy', () => {
    async function seedSyncedInboxEmailWithComment(providerId: string) {
      const created = await db
        .insertInto('emails')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          folder_id: INBOX,
          from_email: 'sender@example.com',
          to_email: `user-${userId}@example.com`,
          subject: 'Synced message',
          provider_message_id: `ms:${providerId}`,
          assigned_to: userId,
          is_favourite: true,
          status: 'closed',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      const emailId = String(created.id);
      await db
        .insertInto('email_comments')
        .values({
          tenant_id: tenantId,
          email_id: emailId,
          author_id: userId,
          comment: 'Internal note',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();

      return emailId;
    }

    const emailRow = async (emailId: string) =>
      await db
        .selectFrom('emails')
        .select(['id', 'detached_at', 'assigned_to', 'status', 'is_favourite'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', emailId)
        .executeTakeFirst();

    const commentCount = async (emailId: string) => {
      const rows = await db
        .selectFrom('email_comments')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('email_id', '=', emailId)
        .execute();
      return rows.length;
    };

    it('detachMessage keeps the row, its comment, its assignee and its status', async () => {
      const emailId = await seedSyncedInboxEmailWithComment('GONE_FROM_FOLDER');

      await ingester.detachMessage(tenantId, campaignId, 'GONE_FROM_FOLDER');

      const row = await emailRow(emailId);
      expect(row).toBeTruthy();
      expect(row?.detached_at).not.toBeNull();
      expect(String(row?.assigned_to)).toBe(userId);
      expect(row?.status).toBe('closed');
      expect(row?.is_favourite).toBe(true);
      expect(await commentCount(emailId)).toBe(1);
    });

    it('detachMessage keeps the original detach time when the sync repeats', async () => {
      // Every incremental sync re-reports the same message as gone. If each one rewrote the
      // timestamp, the retention sweep's age clock would reset forever and a row that carries
      // nothing would never become eligible for pruning.
      const emailId = await seedSyncedInboxEmailWithComment('REPEATED');
      // Whole seconds: the row is read back and stringified for comparison, and a stringified JS
      // Date carries no milliseconds.
      const hundredDaysAgo = Date.now() - 100 * 24 * 60 * 60 * 1000;
      const detachedLongAgo = new Date(Math.floor(hundredDaysAgo / 1000) * 1000);

      await db
        .updateTable('emails')
        .set({ detached_at: detachedLongAgo })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', emailId)
        .execute();

      await ingester.detachMessage(tenantId, campaignId, 'REPEATED');

      const after = (await emailRow(emailId))?.detached_at;
      expect(after).toBeTruthy();
      expect(new Date(String(after)).getTime()).toBe(detachedLongAgo.getTime());
    });

    it('removeAllLocalEmails (mailbox disconnect) still hard-deletes the row and its comment', async () => {
      const emailId = await seedSyncedInboxEmailWithComment('DISCONNECTED');

      await ingester.removeAllLocalEmails(tenantId, campaignId);

      expect(await emailRow(emailId)).toBeUndefined();
      expect(await commentCount(emailId)).toBe(0);
    });
  });

  /** A stored synced row with a Message-ID header, in whichever state a test needs. */
  async function seedRow(opts: {
    providerKey: string | null;
    folder: string;
    imid: string;
    detached?: boolean;
    trashed?: boolean;
  }): Promise<string> {
    const created = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: opts.folder,
        from_email: 'sender@example.com',
        to_email: `user-${userId}@example.com`,
        subject: 'Stored',
        provider_message_id: opts.providerKey,
        assigned_to: null,
        is_favourite: false,
        status: 'open',
        detached_at: opts.detached ? new Date() : null,
        deleted_at: opts.trashed ? new Date() : null,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await db
      .insertInto('email_headers')
      .values({
        tenant_id: tenantId,
        email_id: String(created.id),
        headers_json: JSON.stringify({ internetMessageId: opts.imid }),
        raw_headers: `Message-ID: ${opts.imid}\r\n`,
        date_sent: new Date(),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return String(created.id);
  }

  const rowById = async (emailId: string) =>
    await db
      .selectFrom('emails')
      .select(['provider_message_id', 'folder_id', 'detached_at', 'deleted_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', emailId)
      .executeTakeFirstOrThrow();

  // The Message-ID is chosen by the sender. Re-pointing a stored row to every new message that
  // shares one hid the newer message and made the row swap ids on each sync.
  it('disconnecting a mailbox removes the mail of that mailbox only', async () => {
    const otherCampaignId = rand();
    await db
      .insertInto('campaigns')
      .values({
        id: otherCampaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Other Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const seed = (name: string, providerKey: string | null): Promise<string> =>
      seedRow({ providerKey, folder: INBOX, imid: `<${name}@example.com>` });
    await seed('own', 'ms:OWN');
    const kept = [
      await seed('gmail', 'google:GMAIL'),
      await seed('written-here', null),
      await seed('other', 'ms:OTHER'),
    ];
    await db.updateTable('emails').set({ campaign_id: otherCampaignId }).where('id', '=', kept[2]).execute();

    await ingester.removeAllLocalEmails(tenantId, campaignId);

    const left: { id: string }[] = await db
      .selectFrom('emails')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .orderBy('id')
      .execute();
    expect(left.map((row) => String(row.id))).toEqual(kept);
  });

  describe('a Message-ID shared by two different messages', () => {
    it('saves the new message beside a stored one the provider still lists', async () => {
      const imid = `<${rand()}@example.com>`;
      const storedId = await seedRow({ providerKey: 'ms:FIRST', folder: INBOX, imid });

      const inserted = await ingester.ingestEmail(
        makeIngestable(imid, 'SECOND', true),
        tenantId,
        campaignId,
        userId,
        INBOX,
      );

      expect(inserted).toBe(true);
      expect(await countByFolder(INBOX)).toBe(2);
      expect((await rowById(storedId)).provider_message_id).toBe('ms:FIRST');
    });

    it('re-points nothing when the provider cannot be asked', async () => {
      const imid = `<${rand()}@example.com>`;
      const storedId = await seedRow({ providerKey: 'ms:FIRST', folder: INBOX, imid });
      const email = { ...makeIngestable(imid, 'SECOND'), isStillInFolder: undefined };

      expect(await ingester.ingestEmail(email, tenantId, campaignId, userId, INBOX)).toBe(true);
      expect((await rowById(storedId)).provider_message_id).toBe('ms:FIRST');
    });

    it('never takes over a row of the other provider', async () => {
      const imid = `<${rand()}@example.com>`;
      const storedId = await seedRow({ providerKey: 'google:FROM_GMAIL', folder: INBOX, imid });
      let asked = false;
      const email = {
        ...makeIngestable(imid, 'FROM_OUTLOOK'),
        isStillInFolder: async () => {
          asked = true;
          return false;
        },
      };

      expect(await ingester.ingestEmail(email, tenantId, campaignId, userId, INBOX)).toBe(true);
      expect(asked).toBe(false);
      expect((await rowById(storedId)).provider_message_id).toBe('google:FROM_GMAIL');
    });

    it('re-attaches a detached row of the same provider without asking (moved out and back in)', async () => {
      const imid = `<${rand()}@example.com>`;
      const storedId = await seedRow({ providerKey: 'ms:BEFORE_MOVE', folder: INBOX, imid, detached: true });
      let asked = false;
      const email = {
        ...makeIngestable(imid, 'AFTER_MOVE'),
        isStillInFolder: async () => {
          asked = true;
          return true;
        },
      };

      expect(await ingester.ingestEmail(email, tenantId, campaignId, userId, INBOX)).toBe(false);
      expect(asked).toBe(false);
      const row = await rowById(storedId);
      expect(row.provider_message_id).toBe('ms:AFTER_MOVE');
      expect(row.detached_at).toBeNull();
    });

    it('still lets a synced copy adopt a local row that has no provider id yet', async () => {
      const imid = `<${rand()}@example.com>`;
      const storedId = await seedRow({ providerKey: null, folder: SENT, imid });

      expect(
        await ingester.ingestEmail(makeIngestable(imid, 'SENT_ID', true), tenantId, campaignId, userId, SENT),
      ).toBe(false);
      expect((await rowById(storedId)).provider_message_id).toBe('ms:SENT_ID');
    });
  });

  // Gmail keeps one id whichever label a message carries, so the same id can come back from another
  // folder's listing. The row used to stay where it was: a message trashed in Gmail was re-attached
  // in the Inbox after a re-sync, and one marked "not spam" stayed in the CRM's Spam for good.
  describe('a known message listed in another folder', () => {
    const TRASH = '5';
    const SPAM = '4';

    it('follows a Gmail message to its new folder', async () => {
      const gmail = new EmailIngesterService(db, 'google');
      const imid = `<${rand()}@example.com>`;
      const trashedUpstream = await seedRow({ providerKey: 'google:T', folder: INBOX, imid, detached: true });
      const rescued = await seedRow({ providerKey: 'google:S', folder: SPAM, imid: `<${rand()}@example.com>` });

      await gmail.ingestEmail(makeIngestable(imid, 'T'), tenantId, campaignId, userId, TRASH);
      await gmail.ingestEmail(makeIngestable('<other@example.com>', 'S'), tenantId, campaignId, userId, INBOX);

      const t = await rowById(trashedUpstream);
      expect(String(t.folder_id)).toBe(TRASH);
      expect(t.detached_at).toBeNull();
      expect(String((await rowById(rescued)).folder_id)).toBe(INBOX);
    });

    it('leaves a message the user put in the CRM Trash there', async () => {
      const gmail = new EmailIngesterService(db, 'google');
      const id = await seedRow({ providerKey: 'google:CRM_TRASHED', folder: TRASH, imid: '<t@x>', trashed: true });

      await gmail.ingestEmail(makeIngestable('<t@x>', 'CRM_TRASHED'), tenantId, campaignId, userId, INBOX);

      const row = await rowById(id);
      expect(String(row.folder_id)).toBe(TRASH);
      expect(row.deleted_at).not.toBeNull();
    });

    it('does not undo a local move of an Outlook message, whose id changes when it really moves', async () => {
      const id = await seedRow({ providerKey: 'ms:MOVED_IN_CRM', folder: SPAM, imid: '<m@x>' });

      await ingester.ingestEmail(makeIngestable('<m@x>', 'MOVED_IN_CRM'), tenantId, campaignId, userId, INBOX);

      expect(String((await rowById(id)).folder_id)).toBe(SPAM);
    });
  });

  // A reply written in Gmail/Outlook directly marks the email it answers once it reaches Sent.
  describe('a reply sent from the mailbox itself', () => {
    const marker = async (emailId: string) =>
      await db
        .selectFrom('emails')
        .select(['replied_at', 'replied_by_id'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', emailId)
        .executeTakeFirstOrThrow();
    const reply = (inReplyTo: string | null, dateSent: Date, providerId = `R-${rand()}`): IngestableEmail => ({
      ...makeIngestable(`<${rand()}@mailbox.example>`, providerId),
      dateSent,
      inReplyTo: async () => inReplyTo,
    });
    const at = (iso: string) => new Date(iso);

    it('marks the original replied at the reply date, by nobody in the CRM', async () => {
      const original = await seedRow({ providerKey: 'ms:ORIG', folder: INBOX, imid: '<orig@x>' });

      const inserted = await ingester.ingestEmail(
        reply('<orig@x>', at('2026-12-21T15:04:00Z')),
        tenantId,
        campaignId,
        userId,
        SENT,
      );

      expect(inserted).toBe(true);
      const m = await marker(original);
      expect(new Date(m.replied_at).toISOString()).toBe('2026-12-21T15:04:00.000Z');
      expect(m.replied_by_id).toBeNull();
    });

    it('keeps the latest reply: an older one synced later does not roll the marker back', async () => {
      const original = await seedRow({ providerKey: 'ms:ORIG2', folder: INBOX, imid: '<orig2@x>' });
      await db
        .updateTable('emails')
        .set({ replied_at: at('2026-12-21T15:04:00Z'), replied_by_id: userId })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', original)
        .execute();

      await ingester.ingestEmail(reply('<orig2@x>', at('2026-12-20T09:00:00Z')), tenantId, campaignId, userId, SENT);

      const m = await marker(original);
      expect(new Date(m.replied_at).toISOString()).toBe('2026-12-21T15:04:00.000Z');
      expect(String(m.replied_by_id)).toBe(userId);

      await ingester.ingestEmail(reply('<orig2@x>', at('2026-12-22T10:00:00Z')), tenantId, campaignId, userId, SENT);
      const later = await marker(original);
      expect(new Date(later.replied_at).toISOString()).toBe('2026-12-22T10:00:00.000Z');
      expect(later.replied_by_id).toBeNull();
    });

    it('does not mark anything for a reply that lands in the Inbox, or another campaign', async () => {
      const original = await seedRow({ providerKey: 'ms:ORIG3', folder: INBOX, imid: '<orig3@x>' });
      await ingester.ingestEmail(reply('<orig3@x>', at('2026-12-21T15:04:00Z')), tenantId, campaignId, userId, INBOX);
      expect((await marker(original)).replied_at).toBeNull();

      const otherCampaign = rand();
      await db
        .insertInto('campaigns')
        .values({
          id: otherCampaign,
          tenant_id: tenantId,
          admin_id: userId,
          name: 'Other',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      await ingester.ingestEmail(reply('<orig3@x>', at('2026-12-21T15:04:00Z')), tenantId, otherCampaign, userId, SENT);
      expect((await marker(original)).replied_at).toBeNull();
    });

    it("does not mark the original again when the CRM's own sent reply comes back from the mailbox", async () => {
      const original = await seedRow({ providerKey: 'ms:ORIG4', folder: INBOX, imid: '<orig4@x>' });
      await db
        .updateTable('emails')
        .set({ replied_at: at('2026-12-20T09:00:00Z'), replied_by_id: userId })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', original)
        .execute();
      // The send route's local copy of the reply, under the Graph draft's id.
      await seedLocalSentEmail('<crm-reply@x>', 'DRAFT-1');

      const synced: IngestableEmail = {
        ...makeIngestable('<crm-reply@x>', 'SENT-1'),
        dateSent: at('2026-12-21T15:04:00Z'),
        inReplyTo: async () => '<orig4@x>',
      };
      const inserted = await ingester.ingestEmail(synced, tenantId, campaignId, userId, SENT);

      expect(inserted).toBe(false);
      const m = await marker(original);
      expect(String(m.replied_by_id)).toBe(userId);
      expect(new Date(m.replied_at).toISOString()).toBe('2026-12-20T09:00:00.000Z');
    });

    it('ignores a missing or malformed In-Reply-To', async () => {
      const original = await seedRow({ providerKey: 'ms:ORIG5', folder: INBOX, imid: '<orig5@x>' });
      await ingester.ingestEmail(reply(null, at('2026-12-21T15:04:00Z')), tenantId, campaignId, userId, SENT);
      await ingester.ingestEmail(reply('orig5@x', at('2026-12-21T15:04:00Z')), tenantId, campaignId, userId, SENT);
      expect((await marker(original)).replied_at).toBeNull();
    });
  });

  // REVIEW12, S4:INBOX-1: a message that staff deleted for good is still in the mailbox.
  describe('a message staff deleted for good', () => {
    const imid = '<deleted@example.com>';
    const sentAt = new Date('2026-12-20T15:04:05Z');

    const remember = async (providerMessageId: string, campaign = campaignId) =>
      await db
        .insertInto('deleted_provider_messages')
        .values({
          tenant_id: tenantId,
          campaign_id: campaign,
          provider_message_id: providerMessageId,
          internet_message_id: imid,
          date_sent: sentAt,
        })
        .execute();
    const rememberedIds = async () => {
      const rows = await db
        .selectFrom('deleted_provider_messages')
        .select('provider_message_id')
        .where('tenant_id', '=', tenantId)
        .orderBy('provider_message_id')
        .execute();
      return rows.map((r: { provider_message_id: string }) => r.provider_message_id);
    };
    const listed = (id: string, change: Partial<IngestableEmail> = {}): IngestableEmail => ({
      ...makeIngestable(imid, id),
      dateSent: sentAt,
      ...change,
    });
    const ingest = (email: IngestableEmail, by = ingester) =>
      by.ingestEmail(email, tenantId, campaignId, userId, INBOX);

    it('is not stored again under its own id, for either provider', async () => {
      const gmail = new EmailIngesterService(db, 'google');
      await remember('ms:GONE');
      await remember('google:GONE');

      expect(await ingest(listed('GONE'))).toBe(false);
      expect(await ingest(listed('GONE'), gmail)).toBe(false);
      expect(await countByFolder(INBOX)).toBe(0);
    });

    it('is not stored under the new id that Outlook gives it when it is moved', async () => {
      await remember('ms:GONE');

      expect(await ingest(listed('MOVED'))).toBe(false);
    });

    it.each([
      ['a message that reuses the Message-ID at another time', { dateSent: new Date('2026-12-20T15:04:06Z') }],
      ['a message sent at the same moment with another Message-ID', { internetMessageId: '<other@example.com>' }],
      ['a message without a Message-ID', { internetMessageId: null }],
    ])('does not stop %s', async (_name, change) => {
      await remember('ms:GONE');

      expect(await ingest(listed('OTHER', change))).toBe(true);
    });

    it('does not stop a second Gmail message with the same Message-ID and date, because Gmail never changes an id', async () => {
      await remember('google:GONE');

      expect(await ingest(listed('SECOND'), new EmailIngesterService(db, 'google'))).toBe(true);
    });

    it('does not stop the copy in the mailbox of the other provider', async () => {
      await remember('google:GONE');

      expect(await ingest(listed('OUTLOOK_COPY'))).toBe(true);
    });

    it('still brings back a second stored copy that had left the folder', async () => {
      await remember('ms:GONE');
      const other = await seedRow({ providerKey: 'ms:KEPT', folder: INBOX, imid, detached: true });

      await ingest(listed('KEPT_AGAIN'));

      expect(await rowById(other)).toMatchObject({ provider_message_id: 'ms:KEPT_AGAIN', detached_at: null });
    });

    it('is forgotten when the mail of that mailbox is removed, so connecting again brings it', async () => {
      await remember('ms:GONE');
      await remember('google:GONE');

      await ingester.removeAllLocalEmails(tenantId, campaignId);

      expect(await rememberedIds()).toEqual(['google:GONE']);
      expect(await ingest(listed('GONE'))).toBe(true);
    });
  });

  it('hasMessage reports whether a provider id is stored for the campaign', async () => {
    await seedRow({ providerKey: 'ms:KNOWN', folder: INBOX, imid: '<k@x>' });
    expect(await ingester.hasMessage(tenantId, campaignId, 'KNOWN')).toBe(true);
    expect(await ingester.hasMessage(tenantId, campaignId, 'UNKNOWN')).toBe(false);
  });
});
