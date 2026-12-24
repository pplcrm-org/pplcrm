import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { BaseRepository } from '../../../lib/base.repo';
import { StorageService } from '../../../lib/storage.service';
import type { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { GoogleSyncService } from '../../google-sync/google-sync.service';
import { EmailsController } from '../controller';

/**
 * A06-4: the pictures of an email that pplCRM stored in Spam must be shown once it is marked
 * "Not spam". A06-5: a picture part without a file name must be stored, or at least be listed.
 */
describe('pictures inside a synced Gmail message', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const HOUR_MS = 60 * 60 * 1000;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let label: 'INBOX' | 'SPAM';
  let filename: string;

  function answerGmail(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(String(url));
        if (parsed.pathname.endsWith('/messages')) {
          const listed = (parsed.searchParams.get('q') ?? '').startsWith(`label:${label}`);
          return Response.json({ messages: listed ? [{ id: 'm1' }] : [] });
        }
        if (parsed.pathname.includes('/attachments/')) {
          return Response.json({ data: Buffer.from('png-bytes').toString('base64url') });
        }
        return Response.json({
          id: 'm1',
          labelIds: [label],
          payload: {
            mimeType: 'multipart/related',
            headers: [
              { name: 'From', value: 'sender@example.com' },
              { name: 'Message-ID', value: '<m1@example.com>' },
            ],
            parts: [
              {
                mimeType: 'text/html',
                filename: '',
                headers: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
                body: { data: Buffer.from('<p>Poster</p><img src="cid:poster1">').toString('base64url') },
              },
              {
                mimeType: 'image/png',
                filename,
                headers: [
                  { name: 'Content-ID', value: '<poster1>' },
                  { name: 'Content-Disposition', value: 'inline' },
                ],
                body: { attachmentId: 'att1', size: 9 },
              },
            ],
          },
        });
      }),
    );
  }

  const sync = (): Promise<unknown> =>
    new GoogleSyncService(db, {
      getValidToken: async () => 'token',
      getDeltaLink: async () => null,
    } as unknown as GoogleOAuthService).syncTenant(tenantId, campaignId, userId);

  const storedEmail = () =>
    db.selectFrom('emails').select(['id', 'folder_id']).where('tenant_id', '=', tenantId).executeTakeFirstOrThrow();
  const shownBody = async (id: string): Promise<string> =>
    (await new EmailsController().getEmailBody(tenantId, id, userId, 'owner')).body_html;

  beforeEach(async () => {
    [tenantId, userId, campaignId] = [rand(), rand(), rand()];
    label = 'INBOX';
    filename = 'poster.png';
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    answerGmail();
    const by = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        role: 'owner',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
    await db
      .insertInto('google_oauth_tokens')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        user_id: userId,
        access_token: 'enc-access',
        refresh_token: '',
        expires_at: new Date(Date.now() + HOUR_MS),
        google_email: 'office@example.com',
      })
      .execute();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const table of [
      'user_activity',
      'email_attachments',
      'files',
      'email_recipients',
      'email_headers',
      'email_bodies',
      'emails',
      'google_oauth_tokens',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('control: the picture of an Inbox message is shown from our own address', async () => {
    await sync();
    const { id } = await storedEmail();
    expect(await shownBody(String(id))).toContain('/attachments/cid/poster1');
  });

  it('the picture is shown after staff mark the message "Not spam"', async () => {
    label = 'SPAM';
    await sync();
    const { id, folder_id } = await storedEmail();
    expect(String(folder_id)).toBe(ALL_FOLDERS.SPAM);
    expect(await shownBody(String(id))).toContain('cid:poster1'); // no picture is loaded in Spam

    await new EmailsController().moveToFolder(tenantId, String(id), ALL_FOLDERS.INBOX, userId, 'owner');

    expect(await shownBody(String(id))).toContain('/attachments/cid/poster1');
  });

  it('the picture is shown after the message left Spam in Gmail and was synced again', async () => {
    label = 'SPAM';
    await sync();
    label = 'INBOX';
    await sync();
    const { id, folder_id } = await storedEmail();
    expect(String(folder_id)).toBe(ALL_FOLDERS.INBOX);

    expect(await shownBody(String(id))).toContain('/attachments/cid/poster1');
  });

  it('a picture part without a file name is stored', async () => {
    filename = '';
    await sync();
    const attachments = await db
      .selectFrom('email_attachments')
      .select(['cid', 'filename', 'is_inline'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(attachments).toEqual([{ cid: 'poster1', filename: 'image.png', is_inline: true }]);
  });
});
