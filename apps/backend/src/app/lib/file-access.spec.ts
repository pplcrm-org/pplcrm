import { Readable } from 'node:stream';

import { createSigner } from 'fast-jwt';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../env';
import { BugReportsController } from '../modules/bug-reports/controller';
import { FilesRouter } from '../modules/files/trpc.router';
import filesRoute from '../modules/files/routes/files.route';
import { NewslettersRouter } from '../modules/newsletters/trpc.router';
import { BaseRepository } from './base.repo';
import { trackRequestScope } from './request-scope';
import { signUploadHandle, signedFileDownloadUrl } from './signed-download';
import { StorageService } from './storage.service';
import { runWithTenant } from './tenant-context';
import { hashToken } from './token-hash';

/**
 * Who may open one file (lib/file-access.ts), through the download route and every tRPC call that
 * takes or returns a file id. Until 2026-12-22 these checked the workspace only, so an Editor limited
 * to one campaign could list and download every other campaign's email attachments and all receipts.
 *
 * Real sessions, real rows, the real REST plugin; only the blob store is replaced.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const MISSING_ID = '999999999999';

const FILES = [
  'mailX',
  'mailY',
  'newsletterX',
  'newsletterY',
  'imageX',
  'imageY',
  'receiptX',
  'replacedReceiptPdf',
  'team',
  'avatar',
  'editorUpload',
  'editorUploadInMailY',
  'adminUpload',
] as const;
type FileName = (typeof FILES)[number];

interface Caller {
  userId: string;
  session: string;
  opens: readonly FileName[];
}

let tenantId: string;
let app: FastifyInstance;
let campaignX: string;
let newsletterX: string;
let newsletterY: string;
const files = {} as Record<FileName, string>;
const callers = {} as Record<'admin' | 'owner' | 'editorX' | 'viewerX' | 'officeEditor', Caller>;

async function insert(table: string, values: Record<string, unknown>): Promise<string> {
  const row = await db
    .insertInto(table)
    .values({ tenant_id: tenantId, ...values })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

async function seedCaller(role: string, campaign_id: string | null, opens: readonly FileName[]): Promise<Caller> {
  const userId = rand();
  const session = `file-access-${rand()}`;
  await insert('authusers', {
    id: userId,
    email: `file-access-${userId}@example.com`,
    password: 'password',
    first_name: role,
    last_name: 'Caller',
    verified: true,
    role,
    campaign_id,
    createdby_id: userId,
    updatedby_id: userId,
  });
  await insert('sessions', {
    id: rand(),
    session_id: hashToken(session),
    user_id: userId,
    ip_address: '127.0.0.1',
    status: 'active',
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
  });
  return { userId, session, opens };
}

const ctx = (c: Caller): any => ({ auth: { tenant_id: tenantId, user_id: c.userId, session_id: c.session } });
const download = (c: Caller, id: string) => {
  const sign = createSigner({ algorithm: 'HS256', key: env.sharedSecret, expiresIn: '1h' });
  const token = sign({ tenant_id: tenantId, user_id: c.userId, session_id: c.session });
  return app.inject({ url: `/api/files/download/${id}`, headers: { authorization: `Bearer ${token}` } });
};
const fileRow = (id: string) => db.selectFrom('files').selectAll().where('id', '=', id).executeTakeFirst();

beforeAll(async () => {
  tenantId = rand();
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'File access', subscription_plan: 'movement', campaign_addon_status: 'active' })
    .execute();
  const admin = (callers.admin = await seedCaller('admin', null, FILES));
  callers.owner = await seedCaller('owner', null, FILES);
  const audit = { createdby_id: admin.userId, updatedby_id: admin.userId };
  const campaign = (kind: string): Promise<string> =>
    insert('campaigns', { ...audit, admin_id: admin.userId, name: `${kind} ${rand()}`, kind });
  await campaign('office');
  campaignX = await campaign('election');
  const campaignY = await campaign('election');

  const seesX = ['mailX', 'newsletterX', 'imageX', 'team', 'avatar'] as const;
  callers.editorX = await seedCaller('user', campaignX, [...seesX, 'editorUpload']);
  callers.viewerX = await seedCaller('viewer', campaignX, seesX);
  callers.officeEditor = await seedCaller('user', null, ['team', 'avatar']);

  const newsletter = (campaign_id: string): Promise<string> =>
    insert('newsletters', { ...audit, campaign_id, name: `Newsletter ${rand()}` });
  newsletterX = await newsletter(campaignX);
  newsletterY = await newsletter(campaignY);

  const file = async (name: FileName, extra: Record<string, unknown> = {}): Promise<string> =>
    (files[name] = await insert('files', {
      filename: `${name}.png`,
      mime_type: 'image/png',
      size_bytes: 10,
      storage_key: `uploads/${tenantId}/${name}-${rand()}`,
      sha256_hex: Buffer.from(name.padEnd(32, '.')).toString('hex'),
      uploaded_by: admin.userId,
      ...extra,
    }));
  const attach = async (file_id: string, campaign_id: string): Promise<void> => {
    const email_id = await insert('emails', {
      ...audit,
      campaign_id,
      folder_id: '11',
      status: 'open',
      from_email: 'sender@example.com',
      to_email: 'campaign@example.com',
      subject: 'With a file',
    });
    const row = { ...audit, email_id, file_id, filename: 'a.png', content_type: 'image/png', size_bytes: 10 };
    await insert('email_attachments', row);
  };

  await attach(await file('mailX', { uploaded_by: null }), campaignX);
  await attach(await file('mailY', { uploaded_by: null }), campaignY);
  await file('newsletterX', { entity_type: 'newsletter', entity_id: newsletterX });
  await file('newsletterY', { entity_type: 'newsletter', entity_id: newsletterY });
  for (const [name, newsletter_id] of [
    ['imageX', newsletterX],
    ['imageY', newsletterY],
  ] as const) {
    const file_id = await file(name);
    const public_id = rand().padEnd(22, 'A').slice(0, 22);
    await insert('newsletter_images', { file_id, public_id, newsletter_id, content_type: 'image/png', size_bytes: 10 });
  }
  // The receipt is of campaign X, and still not for that campaign's Editor.
  await insert('donation_receipts', {
    ...audit,
    campaign_id: campaignX,
    file_id: await file('receiptX'),
    kind: 'acknowledgement',
    year: 2026,
    serial: 1,
    receipt_number: 'A-1',
    donor_name: 'Dana Donor',
    amount_cents: 100,
    eligible_cents: 100,
    issuer_snapshot: '{}',
  });
  // The first PDF of a cancelled receipt: the receipt points at a newer one. The Editor recorded the gift.
  await file('replacedReceiptPdf', {
    storage_key: `receipts/${tenantId}/${rand()}.pdf`,
    uploaded_by: callers.editorX.userId,
  });
  await file('team', { entity_type: 'team', entity_id: await insert('teams', { ...audit, name: 'Team' }) });
  await insert('profiles', { ...audit, auth_id: admin.userId, avatar_file_id: await file('avatar') });
  await file('editorUpload', { uploaded_by: callers.editorX.userId });
  await attach(await file('editorUploadInMailY', { uploaded_by: callers.editorX.userId }), campaignY);
  await file('adminUpload');

  app = Fastify();
  trackRequestScope(app);
  await app.register(filesRoute, { prefix: '/api/files' });
  await app.ready();
}, 60_000);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation((key) =>
    Promise.resolve({ stream: Readable.from([`bytes of ${key}`]), contentLength: null }),
  );
  vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
  vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValue(10);
});

afterAll(async () => {
  await app?.close();
  vi.restoreAllMocks();
  await db.updateTable('authusers').set({ campaign_id: null }).where('tenant_id', '=', tenantId).execute();
  for (const table of [
    'background_jobs',
    'user_activity',
    'bug_reports',
    'newsletter_images',
    'donation_receipts',
    'email_attachments',
    'emails',
    'profiles',
    'files',
    'newsletters',
    'teams',
    'sessions',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

describe('opening a file', () => {
  it.each(['admin', 'owner', 'editorX', 'viewerX', 'officeEditor'] as const)(
    'gives %s exactly the files they may open, by download and in the list',
    async (name) => {
      const caller = callers[name];
      const downloaded: FileName[] = [];
      for (const file of FILES) {
        const res = await download(caller, files[file]);
        expect([200, 404], file).toContain(res.statusCode);
        expect(res.body.includes('bytes of'), file).toBe(res.statusCode === 200);
        if (res.statusCode === 200) downloaded.push(file);
      }
      expect(downloaded.sort()).toEqual([...caller.opens].sort());

      const { rows } = await FilesRouter.createCaller(ctx(caller)).getAll();
      const expected = caller.opens.map((file) => files[file]);
      expect(rows.map((r: { id: unknown }) => String(r.id)).sort()).toEqual(expected.sort());
    },
  );

  it('answers a refused file exactly as it answers one that does not exist', async () => {
    const refused = await download(callers.editorX, files.mailY);
    const missing = await download(callers.editorX, MISSING_ID);
    expect(refused.statusCode).toBe(404);
    expect(refused.body).toBe(missing.body);
  });

  it('refuses a request with no sign-in', async () => {
    expect((await app.inject({ url: `/api/files/download/${files.mailX}` })).statusCode).toBe(401);
  });

  it('serves a signed link for the one file it names, and for no other', async () => {
    const url = signedFileDownloadUrl(files.receiptX, tenantId);
    expect((await app.inject({ url })).statusCode).toBe(200);
    expect((await app.inject({ url: url.replace(files.receiptX, files.mailY) })).statusCode).toBe(401);
  });

  it('names only files the caller may open in the storage summary', async () => {
    const names = async (c: Caller): Promise<string> =>
      JSON.stringify((await FilesRouter.createCaller(ctx(c)).getUsageSummary()).largestFiles);
    const forbidden = FILES.filter((f) => !callers.officeEditor.opens.includes(f)).map((f) => `${f}.png`);
    const seen = await names(callers.officeEditor);
    expect(forbidden.filter((f) => seen.includes(f))).toEqual([]);
    expect(await names(callers.admin)).toContain('.png');
  });
});

describe('using a file', () => {
  const upload = (c: Caller, input: Record<string, unknown>) =>
    FilesRouter.createCaller(ctx(c)).registerFile({
      filename: 'new.png',
      mimeType: 'image/png',
      uploadHandle: signUploadHandle(`uploads/${tenantId}/${rand()}_new.png`, tenantId),
      ...input,
    });

  it('does not delete a file of another campaign, alone or in a selection', async () => {
    const router = FilesRouter.createCaller(ctx(callers.editorX));
    await router.delete(files.newsletterY);
    await router.deleteMany([files.newsletterY]);
    expect(await fileRow(files.newsletterY)).toBeDefined();
    expect(StorageService.prototype.delete).not.toHaveBeenCalled();
  });

  it("attaches a file to a newsletter of the caller's campaign only", async () => {
    await expect(upload(callers.editorX, { entityType: 'newsletter', entityId: newsletterY })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const attached = await db.selectFrom('files').select('id').where('entity_id', '=', newsletterY).execute();
    expect(attached).toHaveLength(1);

    const own = await upload(callers.editorX, { entityType: 'newsletter', entityId: newsletterX });
    expect(own).toMatchObject({ entity_id: newsletterX });
    expect(await FilesRouter.createCaller(ctx(callers.editorX)).delete(String(own?.id))).toBe(true);
  });

  it('gives an uploader their own row, not the row another campaign has for the same bytes', async () => {
    const sha256Hex = (await fileRow(files.mailY)).sha256_hex;
    const row = await upload(callers.editorX, { sha256Hex });
    expect(String(row?.id)).not.toBe(files.mailY);
    expect((await download(callers.editorX, String(row?.id))).statusCode).toBe(200);
    // Changing the indexed hash and back stores the older row after the newer one, where an unsorted
    // lookup finds the newer one first.
    for (const sha256_hex of ['moved', sha256Hex]) {
      await db.updateTable('files').set({ sha256_hex }).where('id', '=', files.mailY).execute();
    }
    expect(String((await upload(callers.admin, { sha256Hex }))?.id)).toBe(files.mailY);
    await db.deleteFrom('files').where('id', '=', String(row?.id)).execute();
  });

  it('does not make a file or newsletter of another campaign public as a newsletter image', async () => {
    const images = NewslettersRouter.createCaller(ctx(callers.editorX));
    await expect(images.addImage({ fileId: files.mailY })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(images.addImage({ fileId: files.imageY })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(images.addImage({ fileId: files.editorUpload, newsletterId: newsletterY })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const rows = await db.selectFrom('newsletter_images').select('id').where('tenant_id', '=', tenantId).execute();
    expect(rows).toHaveLength(2);
    // Control: the same caller may use the image of their own campaign.
    await expect(images.addImage({ fileId: files.imageX, newsletterId: newsletterX })).resolves.toMatchObject({
      url: expect.stringContaining('.png'),
    });
  });

  it('does not put a file of another campaign on a bug report', async () => {
    const auth = { ...ctx(callers.editorX).auth, name: 'Editor', role: 'user' };
    const report = (screenshot_file_id: string): Promise<{ id: string }> =>
      runWithTenant(
        tenantId,
        () => new BugReportsController().report(auth, { description: 'It broke here', screenshot_file_id }),
        campaignX,
      );
    await expect(report(files.newsletterY)).rejects.toThrow('We couldn’t find the screenshot');
    expect((await fileRow(files.newsletterY)).entity_type).toBe('newsletter');
    await expect(report(files.editorUpload)).resolves.toHaveProperty('id');
  });
});
