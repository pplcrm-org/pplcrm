import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../../lib/base.repo';
import { StorageService } from '../../../lib/storage.service';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { MsOAuthService } from '../../ms-sync/ms-oauth.service';
import { MAX_MATERIALIZED_ATTACHMENT_BYTES, materializeAttachment } from './attachment-materializer';

// Attachments synced without their payload are fetched here, on first click. What matters:
// the spam refusal cannot be bypassed, an unreachable provider reports honestly instead of as a
// server error, and a successful fetch is stored once and remembered.
describe('materializeAttachment (integration)', () => {
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);

  const INBOX = '11';
  const SPAM = '4';

  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let uploadSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();

    uploadSpy = vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('test-token');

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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const table of ['email_recipients', 'email_attachments', 'email_headers', 'email_bodies']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** Seeds an email plus a deferred attachment row (no payload), and returns the attachment. */
  async function seedDeferredAttachment(opts: { folderId: string; providerId: string; fileId?: string | null }) {
    const email = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: opts.folderId,
        from_email: 'sender@example.com',
        to_email: `user-${userId}@example.com`,
        subject: 'Has an attachment',
        provider_message_id: opts.providerId,
        is_favourite: false,
        status: 'open',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const attachment = await db
      .insertInto('email_attachments')
      .values({
        tenant_id: tenantId,
        email_id: String(email.id),
        filename: 'report.pdf',
        content_type: 'application/pdf',
        size_bytes: 4096,
        cid: null,
        is_inline: false,
        pos: 1,
        file_id: opts.fileId ?? null,
        remote_ref: 'REMOTE_REF_1',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return {
      id: String(attachment.id),
      email_id: String(email.id),
      filename: String(attachment.filename),
      content_type: String(attachment.content_type),
      size_bytes: Number(attachment.size_bytes),
      file_id: attachment.file_id === null ? null : String(attachment.file_id),
      remote_ref: attachment.remote_ref === null ? null : String(attachment.remote_ref),
    };
  }

  /** Gmail responses for the two calls the Google path makes: the message, then the payload. */
  function stubGmail(content: Buffer, filename = 'report.pdf') {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/attachments/')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: content.toString('base64url') }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            payload: { parts: [{ filename, body: { attachmentId: 'FRESH_ATTACHMENT_ID' } }] },
          }),
        };
      }),
    );
  }

  const attachmentFileId = async (attachmentId: string) => {
    const row = await db
      .selectFrom('email_attachments')
      .select('file_id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', attachmentId)
      .executeTakeFirst();
    return row?.file_id == null ? null : String(row.file_id);
  };

  it('refuses a spam attachment without contacting the provider', async () => {
    const attachment = await seedDeferredAttachment({ folderId: SPAM, providerId: 'google:MSG_SPAM' });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = await materializeAttachment(db, tenantId, attachment);

    expect(result.status).toBe('forbidden');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(uploadSpy).not.toHaveBeenCalled();
    // And nothing was recorded: spam payloads never enter the storage account.
    expect(await attachmentFileId(attachment.id)).toBeNull();
  });

  it('refuses an attachment above the size limit without contacting the provider', async () => {
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_HUGE' });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = await materializeAttachment(db, tenantId, {
      ...attachment,
      size_bytes: String(MAX_MATERIALIZED_ATTACHMENT_BYTES + 1),
    });

    expect(result.status).toBe('too_large');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(await attachmentFileId(attachment.id)).toBeNull();
  });

  it('fetches an attachment of exactly the size limit', async () => {
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_AT_LIMIT' });
    stubGmail(Buffer.from('bytes'));

    const result = await materializeAttachment(db, tenantId, {
      ...attachment,
      size_bytes: String(MAX_MATERIALIZED_ATTACHMENT_BYTES),
    });

    expect(result.status).toBe('ok');
  });

  it('keeps a sender-chosen path out of the storage key, and the name as received for display', async () => {
    const hostile = 'a/../../../catalog/boundaries/x.geojson';
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_PATH' });
    await db
      .updateTable('email_attachments')
      .set({ filename: hostile })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', attachment.id)
      .execute();
    stubGmail(Buffer.from('sender bytes'), hostile);

    const result = await materializeAttachment(db, tenantId, { ...attachment, filename: hostile });

    expect(result.status).toBe('ok');
    const [key] = uploadSpy.mock.calls[0] as [string];
    expect(key).toMatch(/^emails\/attachments\/[0-9a-f-]{36}_x\.geojson$/);
    const file = await db
      .selectFrom('files')
      .select(['filename', 'storage_key'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    expect(file.storage_key).toBe(key);
    expect(file.filename).toBe(hostile);
  });

  it('fetches, stores and remembers an Inbox attachment on first request', async () => {
    const content = Buffer.from('the actual pdf bytes');
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_1' });
    stubGmail(content);

    const result = await materializeAttachment(db, tenantId, attachment);

    expect(result.status).toBe('ok');
    expect(uploadSpy).toHaveBeenCalledTimes(1);

    // The row now points at the stored file, so a second request serves from storage.
    const fileId = await attachmentFileId(attachment.id);
    expect(fileId).not.toBeNull();
    expect(result.status === 'ok' && result.fileId).toBe(fileId);

    const file = await db
      .selectFrom('files')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', String(fileId))
      .executeTakeFirst();
    expect(Number(file?.size_bytes)).toBe(content.length);
  });

  it('serves an already-materialized attachment without touching the provider', async () => {
    const file = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'report.pdf',
        mime_type: 'application/pdf',
        size_bytes: 10,
        storage_key: `emails/attachments/${rand()}_report.pdf`,
        sha256_hex: rand() + rand(),
        uploaded_by: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const attachment = await seedDeferredAttachment({
      folderId: INBOX,
      providerId: 'google:MSG_2',
      fileId: String(file.id),
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = await materializeAttachment(db, tenantId, attachment);

    expect(result).toEqual({ status: 'ok', fileId: String(file.id) });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports unavailable when the provider no longer has the message', async () => {
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_GONE' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })),
    );

    const result = await materializeAttachment(db, tenantId, attachment);

    // Not a 500: the file is genuinely beyond reach, and the route says so.
    expect(result.status).toBe('unavailable');
    expect(await attachmentFileId(attachment.id)).toBeNull();
  });

  it('reports unavailable when the provider connection times out', async () => {
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_SLOW' });
    // What AbortSignal.timeout() produces when the deadline passes mid-request.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))),
    );

    const result = await materializeAttachment(db, tenantId, attachment);

    expect(result.status).toBe('unavailable');
    expect(await attachmentFileId(attachment.id)).toBeNull();
  });

  it('reports unavailable for an email with no provider key', async () => {
    // A locally composed message has no provider-side copy to fetch from.
    const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'a plain preview' });

    const result = await materializeAttachment(db, tenantId, attachment);

    expect(result.status).toBe('unavailable');
  });

  it('reuses an existing blob when two messages carry identical content', async () => {
    const content = Buffer.from('identical attachment bytes');
    const first = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_A' });
    const second = await seedDeferredAttachment({ folderId: INBOX, providerId: 'google:MSG_B' });
    stubGmail(content);

    const a = await materializeAttachment(db, tenantId, first);
    const b = await materializeAttachment(db, tenantId, second);

    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    // Hashed and deduped before upload — the second fetch must not write a second blob.
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(await attachmentFileId(first.id)).toBe(await attachmentFileId(second.id));
  });

  it('refuses a Spam attachment even when its payload is already stored', async () => {
    const file = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'report.pdf',
        mime_type: 'application/pdf',
        size_bytes: 10,
        storage_key: `emails/attachments/${rand()}_report.pdf`,
        sha256_hex: rand() + rand(),
        uploaded_by: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const attachment = await seedDeferredAttachment({
      folderId: SPAM,
      providerId: 'google:MSG_MOVED_TO_SPAM',
      fileId: String(file.id),
    });

    expect(await materializeAttachment(db, tenantId, attachment)).toEqual({ status: 'forbidden' });
  });

  // inbox-edge-3: the part used to be found by filename alone, so every same-named attachment of an
  // email was stored with the first one's bytes.
  describe('several Gmail attachments with the same filename', () => {
    /** Gmail lists `parts` and answers a payload request with the bytes named after the id asked for. */
    function stubParts(parts: Array<{ id: string; size: number }>) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const id = /\/attachments\/(.+)$/.exec(String(url))?.[1];
          if (id) return Response.json({ data: Buffer.from(`bytes of ${id}`).toString('base64url') });
          return Response.json({
            payload: {
              parts: parts.map((p) => ({ filename: 'report.pdf', body: { attachmentId: p.id, size: p.size } })),
            },
          });
        }),
      );
    }

    /** An email with one deferred report.pdf per given size; `size_bytes` is a string, as the driver returns it. */
    async function seedReports(providerId: string, sizes: number[]) {
      const first = await seedDeferredAttachment({ folderId: INBOX, providerId });
      await db.deleteFrom('email_attachments').where('tenant_id', '=', tenantId).where('id', '=', first.id).execute();
      const rows = [];
      for (const [i, size] of sizes.entries()) {
        rows.push(
          await db
            .insertInto('email_attachments')
            .values({
              tenant_id: tenantId,
              email_id: first.email_id,
              filename: 'report.pdf',
              content_type: 'application/pdf',
              size_bytes: size,
              is_inline: false,
              pos: i + 1,
              remote_ref: `STALE_${i + 1}`,
              createdby_id: userId,
              updatedby_id: userId,
            })
            .returningAll()
            .executeTakeFirstOrThrow(),
        );
      }
      return rows;
    }

    const storedText = () => uploadSpy.mock.calls.map((c: unknown[]) => String(c[1]));

    it('stores each one with its own bytes, told apart by size', async () => {
      const [first, second] = await seedReports('google:TWO_SIZES', [300_000, 400_000]);
      stubParts([
        { id: 'FRESH_1', size: 300_000 },
        { id: 'FRESH_2', size: 400_000 },
      ]);

      expect((await materializeAttachment(db, tenantId, second)).status).toBe('ok');
      expect((await materializeAttachment(db, tenantId, first)).status).toBe('ok');
      expect(storedText()).toEqual(['bytes of FRESH_2', 'bytes of FRESH_1']);
    });

    it('tells equal sizes apart by their order, or by the stored id when Gmail still uses it', async () => {
      const [, first, second] = await seedReports('google:SAME_SIZE', [100, 300_000, 300_000]);
      stubParts([
        { id: 'FRESH_1', size: 300_000 },
        { id: 'FRESH_2', size: 300_000 },
        { id: 'SMALL', size: 100 },
      ]);
      await materializeAttachment(db, tenantId, second);
      await materializeAttachment(db, tenantId, first);
      expect(storedText()).toEqual(['bytes of FRESH_2', 'bytes of FRESH_1']);

      uploadSpy.mockClear();
      const [, other] = await seedReports('google:SAME_ID', [300_000, 300_000]);
      stubParts([
        { id: 'STALE_2', size: 300_000 },
        { id: 'STALE_1', size: 300_000 },
      ]);
      await materializeAttachment(db, tenantId, other);
      expect(storedText()).toEqual(['bytes of STALE_2']);
    });

    it('uses the stored id, not another file, when no size matches', async () => {
      const [row] = await seedReports('google:NO_SIZE', [999]);
      stubParts([
        { id: 'FRESH_1', size: 300_000 },
        { id: 'FRESH_2', size: 400_000 },
      ]);
      await materializeAttachment(db, tenantId, row);
      expect(storedText()).toEqual(['bytes of STALE_1']);
    });
  });

  describe('Microsoft message whose ids changed after a folder move', () => {
    const content = Buffer.from('graph attachment bytes');

    /** Graph answers: the stored attachment id is gone; the current message lists the file under a new id. */
    function stubGraph(list: Array<{ id: string; name: string; size: number }>) {
      const urls: string[] = [];
      vi.spyOn(MsOAuthService.prototype, 'getValidToken').mockResolvedValue('ms-token');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          const url = decodeURIComponent(input instanceof Request ? input.url : String(input));
          urls.push(url);
          if (url.includes('/attachments/REMOTE_REF_1')) {
            return Response.json({ error: { code: 'ErrorItemNotFound', message: 'gone' } }, { status: 404 });
          }
          if (url.includes('/attachments?')) return Response.json({ value: list });
          return Response.json({ contentBytes: content.toString('base64') });
        }),
      );
      return urls;
    }

    it('finds the attachment on the current message by name and size', async () => {
      const urls = stubGraph([
        { id: 'OTHER', name: 'other.pdf', size: 4096 },
        { id: 'NEW_ID', name: 'report.pdf', size: 4096 },
      ]);
      const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'ms:NEW_MSG' });

      const result = await materializeAttachment(db, tenantId, attachment);

      expect(result.status).toBe('ok');
      expect(urls.some((u) => u.includes('/me/messages/NEW_MSG/attachments/NEW_ID'))).toBe(true);
      expect(await attachmentFileId(attachment.id)).not.toBeNull();
    });

    it('reports unavailable when no attachment matches by name and size', async () => {
      stubGraph([{ id: 'NEW_ID', name: 'report.pdf', size: 1 }]);
      const attachment = await seedDeferredAttachment({ folderId: INBOX, providerId: 'ms:NEW_MSG' });

      expect((await materializeAttachment(db, tenantId, attachment)).status).toBe('unavailable');
      expect(await attachmentFileId(attachment.id)).toBeNull();
    });
  });
});
