import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { StorageService } from '../../lib/storage.service';
import { markNewsletterImagesSent } from '../../lib/newsletter-images';
import { NewsletterImagesRepo } from '../../modules/newsletters/repositories/newsletter-images.repo';
import { handleSweepNewsletterImages, sweepNewsletterImagesForTenant } from './newsletter-images.handlers';

// The nightly run queues its own next run; that row would outlive this file.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

/**
 * The nightly newsletter image sweep removes an image only when it was never sent, is older than
 * 30 days and appears in no saved newsletter, template or automation step. Everything else stays,
 * because an image in a sent email must keep loading.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DAY = 24 * 60 * 60 * 1000;

describe('sweepNewsletterImagesForTenant', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let deleteBlob: ReturnType<typeof vi.spyOn>;

  /** Insert a file and an image row; returns the image's public id and file id. */
  async function addImage(opts: { ageDays: number; sent?: boolean }): Promise<{ publicId: string; fileId: string }> {
    const file = await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'img.png',
        mime_type: 'image/png',
        size_bytes: 10,
        storage_key: `uploads/${tenantId}/${rand()}_img.png`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const publicId = `${rand()}${rand()}abcdef`.slice(0, 22);
    await db
      .insertInto('newsletter_images')
      .values({
        tenant_id: tenantId,
        public_id: publicId,
        file_id: file.id,
        content_type: 'image/png',
        size_bytes: 10,
        created_at: new Date(Date.now() - opts.ageDays * DAY),
        first_sent_at: opts.sent ? new Date() : null,
      })
      .execute();
    return { publicId, fileId: String(file.id) };
  }

  const imageExists = async (publicId: string): Promise<boolean> =>
    (await db.selectFrom('newsletter_images').select('id').where('public_id', '=', publicId).executeTakeFirst()) !=
    null;
  const fileExists = async (fileId: string): Promise<boolean> =>
    (await db.selectFrom('files').select('id').where('id', '=', fileId).executeTakeFirst()) != null;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Image Sweep Test' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `sweep-${userId}@example.com`,
        password: 'password',
        first_name: 'T',
        last_name: 'U',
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
        name: 'C',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    deleteBlob = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('sites').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('newsletter_images').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('files').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('removes an old, never-sent, unused image together with its file and blob', async () => {
    const img = await addImage({ ageDays: 31 });
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(1);
    expect(await imageExists(img.publicId)).toBe(false);
    expect(await fileExists(img.fileId)).toBe(false);
    expect(deleteBlob).toHaveBeenCalledTimes(1);
  });

  it('the nightly run goes on with the next workspace when one fails, then ends as failed', async () => {
    const img = await addImage({ ageDays: 31 });
    vi.mocked(scheduleNextRun).mockClear();
    const brokenTenant = rand();
    vi.spyOn(NewsletterImagesRepo.prototype, 'tenantsWithSweepCandidates').mockResolvedValue([brokenTenant, tenantId]);
    const candidates = NewsletterImagesRepo.prototype.sweepCandidates;
    vi.spyOn(NewsletterImagesRepo.prototype, 'sweepCandidates').mockImplementation(function (
      this: NewsletterImagesRepo,
      input,
    ) {
      if (input.tenant_id === brokenTenant) return Promise.reject(new Error('This workspace cannot be read'));
      return candidates.call(this, input);
    });

    await expect(handleSweepNewsletterImages(db)).rejects.toThrow(
      `Removing unused newsletter images failed for 1 workspace(s): ${brokenTenant}`,
    );

    expect(await imageExists(img.publicId)).toBe(false);
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  it('keeps an image that was in a sent email, however old', async () => {
    const img = await addImage({ ageDays: 400, sent: true });
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(0);
    expect(await imageExists(img.publicId)).toBe(true);
  });

  it('keeps an image younger than 30 days', async () => {
    const img = await addImage({ ageDays: 5 });
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(0);
    expect(await imageExists(img.publicId)).toBe(true);
  });

  it('keeps an old unsent image that a saved newsletter still contains', async () => {
    const img = await addImage({ ageDays: 60 });
    await db
      .insertInto('newsletters')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Draft',
        status: 'draft',
        html_content: `<img src="https://api.example/api/newsletter-images/${img.publicId}.png">`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(0);
    expect(await imageExists(img.publicId)).toBe(true);
  });

  it('keeps an old unsent image that is the picture of the one-page website', async () => {
    const img = await addImage({ ageDays: 60 });
    await db
      .insertInto('sites')
      .values({
        tenant_id: tenantId,
        template: 'church',
        accent: '#2F5D4A',
        content: JSON.stringify({ photo_url: `https://api.example/api/newsletter-images/${img.publicId}.png` }),
      })
      .execute();
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(0);
    expect(await imageExists(img.publicId)).toBe(true);

    // Once the site shows another picture, the old one goes like any unused image.
    await db.updateTable('sites').set({ content: '{}' }).where('tenant_id', '=', tenantId).execute();
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(1);
    expect(await imageExists(img.publicId)).toBe(false);
  });

  it('keeps the file when another feature still uses it (deduplicated upload)', async () => {
    const img = await addImage({ ageDays: 31 });
    // The upload deduplicated to a file another feature owns (a team logo tag), so only the image
    // row goes; the file row and its blob stay.
    await db.updateTable('files').set({ entity_type: 'team', entity_id: null }).where('id', '=', img.fileId).execute();
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(1);
    expect(await imageExists(img.publicId)).toBe(false);
    expect(await fileExists(img.fileId)).toBe(true);
    expect(deleteBlob).not.toHaveBeenCalled();
  });

  it('marks images as sent from the HTML of a send, which then protects them', async () => {
    const img = await addImage({ ageDays: 31 });
    await markNewsletterImagesSent(db, tenantId, `<img src="https://x/api/newsletter-images/${img.publicId}.png">`);
    expect(await sweepNewsletterImagesForTenant(db, tenantId)).toBe(0);
    expect(await imageExists(img.publicId)).toBe(true);
  });
});
