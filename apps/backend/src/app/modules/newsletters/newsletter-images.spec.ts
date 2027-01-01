import { Readable } from 'node:stream';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import { StorageService } from '../../lib/storage.service';
import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import { NEWSLETTER_IMAGE_MAX_BYTES } from '../../../../../../libs/common/src/lib/newsletter-images';
import newsletterImagesPublicRoute from './routes/newsletter-images-public.route';
import { NewsletterImagesService } from './services/newsletter-images.service';

/**
 * Newsletter images end to end on the backend: `newsletters.addImage` turning a registered upload
 * into a public image, and the public route serving it with no sign-in.
 *
 * Storage is replaced by spies (there is no blob store in tests); the database is real, and the
 * route is driven through a bare Fastify app that starts every request with no workspace scope,
 * as production does.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54]);
const JPEG_WITH_EXIF = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, ...Buffer.from('Exif\0\0'), 0xff, 0xda]);
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ');

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;

interface Workspace {
  tenantId: string;
  userId: string;
}

async function createWorkspace(): Promise<Workspace> {
  const tenantId = rand();
  const userId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Newsletter Images Test' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `images-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  return { tenantId, userId };
}

async function removeWorkspace(ws: Workspace): Promise<void> {
  await db.deleteFrom('newsletter_images').where('tenant_id', '=', ws.tenantId).execute();
  await db.deleteFrom('files').where('tenant_id', '=', ws.tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', ws.tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', ws.tenantId).execute();
}

async function createFile(ws: Workspace, filename = 'photo.png'): Promise<string> {
  const row = await db
    .insertInto('files')
    .values({
      tenant_id: ws.tenantId,
      filename,
      mime_type: 'image/png',
      size_bytes: 100,
      storage_key: `uploads/${ws.tenantId}/${rand()}_${filename}`,
      uploaded_by: ws.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

function auth(ws: Workspace) {
  return { tenant_id: ws.tenantId, user_id: ws.userId, session_id: 's', role: 'owner' } as never;
}

/** Make storage report this content and size for every key. */
function stubStorage(content: Buffer, size = content.length): void {
  vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValue(size);
  vi.spyOn(StorageService.prototype, 'readHead').mockResolvedValue(content);
  vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(() =>
    Promise.resolve({ stream: Readable.from([content]), contentLength: content.length }),
  );
}

describe('newsletters.addImage (NewsletterImagesService)', () => {
  const service = new NewsletterImagesService();
  let ws: Workspace;
  let other: Workspace;

  beforeEach(async () => {
    ws = await createWorkspace();
    other = await createWorkspace();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeWorkspace(ws);
    await removeWorkspace(other);
  });

  it('gives a PNG a permanent public address and records the type from its bytes', async () => {
    stubStorage(PNG);
    const fileId = await createFile(ws);

    const { url } = await service.addImage(auth(ws), { fileId });

    expect(url).toMatch(/\/api\/newsletter-images\/[A-Za-z0-9_-]{22}\.png$/);
    const row = await db
      .selectFrom('newsletter_images')
      .selectAll()
      .where('tenant_id', '=', ws.tenantId)
      .executeTakeFirstOrThrow();
    expect(row.content_type).toBe('image/png');
    expect(String(row.file_id)).toBe(fileId);
    expect(row.first_sent_at).toBeNull();
  });

  it('returns the same address when the same file is added again (deduplicated upload)', async () => {
    stubStorage(PNG);
    const fileId = await createFile(ws);
    const first = await service.addImage(auth(ws), { fileId });
    const second = await service.addImage(auth(ws), { fileId });
    expect(second.url).toBe(first.url);
  });

  it('refuses a file that is no longer in storage', async () => {
    stubStorage(PNG);
    vi.mocked(StorageService.prototype.getSizeBytes).mockResolvedValue(null);
    await expect(service.addImage(auth(ws), { fileId: await createFile(ws) })).rejects.toThrow(
      /Upload the image again/,
    );
  });

  it('refuses another workspace’s file id as not found', async () => {
    stubStorage(PNG);
    const theirFile = await createFile(other);
    await expect(service.addImage(auth(ws), { fileId: theirFile })).rejects.toBeInstanceOf(NotFoundError);
    const rows = await db.selectFrom('newsletter_images').select('id').where('file_id', '=', theirFile).execute();
    expect(rows).toHaveLength(0);
  });

  it('refuses a file over the size limit, measured in storage', async () => {
    stubStorage(PNG, NEWSLETTER_IMAGE_MAX_BYTES + 1);
    const fileId = await createFile(ws);
    await expect(service.addImage(auth(ws), { fileId })).rejects.toThrow(/at most 1\.0 MB/);
  });

  it('refuses a file whose bytes are not JPEG, PNG or GIF, whatever its name says', async () => {
    stubStorage(WEBP);
    const fileId = await createFile(ws, 'renamed.png');
    await expect(service.addImage(auth(ws), { fileId })).rejects.toBeInstanceOf(BadRequestError);
    await expect(service.addImage(auth(ws), { fileId })).rejects.toThrow(/JPEG, PNG or GIF/);
  });

  it('refuses a JPEG that still carries EXIF data', async () => {
    stubStorage(JPEG_WITH_EXIF);
    const fileId = await createFile(ws, 'phone.jpg');
    await expect(service.addImage(auth(ws), { fileId })).rejects.toThrow(/camera or location details/);
  });
});

describe('public newsletter image route', () => {
  const service = new NewsletterImagesService();
  let app: FastifyInstance;
  let ws: Workspace;
  let path: string;

  beforeEach(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(newsletterImagesPublicRoute, { prefix: '/api/newsletter-images' });
    ws = await createWorkspace();
    stubStorage(PNG);
    const { url } = await service.addImage(auth(ws), { fileId: await createFile(ws) });
    path = new URL(url).pathname;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    await removeWorkspace(ws);
  });

  it('serves the image with no sign-in, with its stored type, nosniff and a long public cache', async () => {
    const res = await app.inject({ method: 'GET', url: path });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.rawPayload.equals(PNG)).toBe(true);
  });

  it('answers a revalidation with 304', async () => {
    const first = await app.inject({ method: 'GET', url: path });
    const etag = String(first.headers['etag']);
    const res = await app.inject({ method: 'GET', url: path, headers: { 'if-none-match': etag } });
    expect(res.statusCode).toBe(304);
  });

  it('returns the same 404 for an unknown id, a malformed id and a wrong extension', async () => {
    const unknown = await app.inject({ method: 'GET', url: '/api/newsletter-images/AAAAAAAAAAAAAAAAAAAAAA.png' });
    const malformed = await app.inject({ method: 'GET', url: '/api/newsletter-images/short.png' });
    const wrongExt = await app.inject({ method: 'GET', url: path.replace(/\.png$/, '.jpg') });
    for (const res of [unknown, malformed, wrongExt]) {
      expect(res.statusCode).toBe(404);
      expect(res.body).toBe('Not found');
    }
  });

  it('cannot reach a file that is not registered as a newsletter image', async () => {
    // A plain upload in the same workspace has a files row but no newsletter_images row; nothing
    // the route accepts can name it.
    const plainFileId = await createFile(ws, 'private.png');
    const res = await app.inject({ method: 'GET', url: `/api/newsletter-images/${plainFileId}.png` });
    expect(res.statusCode).toBe(404);
  });

  it('stops serving once the image row is gone (workspace deleted)', async () => {
    await db.deleteFrom('newsletter_images').where('tenant_id', '=', ws.tenantId).execute();
    const res = await app.inject({ method: 'GET', url: path });
    expect(res.statusCode).toBe(404);
  });
});
