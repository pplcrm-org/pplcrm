import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { runWithTenant } from '../../lib/tenant-context';
import {
  addNewsletter,
  newsletterRow,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
  type NewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { NewslettersController } from './controller';

/**
 * Only a draft can be deleted. A scheduled newsletter would silently not go out, and one that was sent
 * takes its report with it.
 */
describe('deleting a newsletter', () => {
  const newsletters = new NewslettersController();
  let w: NewsletterWorkspace;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await BaseRepository.dbInstance.deleteFrom('files').where('tenant_id', '=', w.tenantId).execute();
    await removeNewsletterWorkspace(w);
  });

  const loggedDeletions = (): Promise<unknown[]> =>
    BaseRepository.dbInstance
      .selectFrom('user_activity')
      .select('entity_id')
      .where('tenant_id', '=', w.tenantId)
      .where('activity', '=', 'delete')
      .where('entity', '=', 'newsletters')
      .execute();

  it('removes a draft and writes it to the activity log', async () => {
    const id = await addNewsletter(w, {});

    expect(await newsletters.delete(w.tenantId, id, w.userId)).toBe(true);

    expect(await newsletterRow(w, id)).toBeUndefined();
    expect(await loggedDeletions()).toHaveLength(1);
  });

  it('writes nothing to the activity log when there was no such newsletter', async () => {
    const id = await addNewsletter(w, {});
    await newsletters.delete(w.tenantId, id, w.userId);

    expect(await newsletters.delete(w.tenantId, id, w.userId)).toBe(false);

    expect(await loggedDeletions()).toHaveLength(1);
  });

  it.each([
    ['scheduled', /Cancel its schedule first/],
    ['queuing', /is being sent/],
    ['sending', /is being sent/],
    ['paused', /already sent to some people/],
    ['sent', /has been sent/],
    ['archived', /is archived/],
  ])('is refused for a %s newsletter, one at a time and together with a draft', async (status, reason) => {
    const id = await addNewsletter(w, { status });
    const draft = await addNewsletter(w, {});

    await expect(newsletters.delete(w.tenantId, id, w.userId)).rejects.toThrow(reason);
    await expect(newsletters.deleteMany(w.tenantId, [draft, id])).rejects.toThrow(reason);

    expect(await newsletterRow(w, id)).toBeDefined();
    expect(await newsletterRow(w, draft)).toBeDefined();
    expect(await loggedDeletions()).toEqual([]);
  });

  describe('with attached files', () => {
    const attach = async (newsletterId: string, storage_key: string): Promise<void> => {
      await BaseRepository.dbInstance
        .insertInto('files')
        .values({
          tenant_id: w.tenantId,
          filename: 'flyer.pdf',
          storage_key,
          entity_type: 'newsletter',
          entity_id: newsletterId,
        })
        .execute();
    };
    const storedKeys = async (): Promise<string[]> => {
      const rows = await BaseRepository.dbInstance
        .selectFrom('files')
        .select('storage_key')
        .where('tenant_id', '=', w.tenantId)
        .orderBy('storage_key')
        .execute();
      return rows.map((row) => row.storage_key);
    };

    it('deletes the files of the draft and no others', async () => {
      const draft = await addNewsletter(w, {});
      const other = await addNewsletter(w, {});
      await attach(draft, 'uploads/draft');
      await attach(other, 'uploads/other');

      await newsletters.delete(w.tenantId, draft, w.userId);

      expect(await storedKeys()).toEqual(['uploads/other']);
      expect(vi.mocked(StorageService.prototype.delete).mock.calls).toEqual([['uploads/draft']]);
    });

    it('keeps the files of the original when an unsent resend is deleted', async () => {
      const original = await addNewsletter(w, { status: 'sent' });
      const resend = await addNewsletter(w, { resendOf: original });
      await attach(original, 'uploads/original');

      await newsletters.delete(w.tenantId, resend, w.userId);

      expect(await storedKeys()).toEqual(['uploads/original']);
    });

    it('keeps the files when the deletion is refused', async () => {
      const draft = await addNewsletter(w, {});
      const sent = await addNewsletter(w, { status: 'sent' });
      await attach(draft, 'uploads/draft');

      await expect(newsletters.deleteMany(w.tenantId, [draft, sent])).rejects.toThrow(/has been sent/);

      expect(await storedKeys()).toEqual(['uploads/draft']);
      expect(StorageService.prototype.delete).not.toHaveBeenCalled();
    });
  });

  // The resend leaves out the people who opened the original, so the original must stay.
  it('removes a resend that was not sent, and keeps its original', async () => {
    const original = await addNewsletter(w, { status: 'sent' });
    const resend = await addNewsletter(w, { resendOf: original });

    await expect(newsletters.delete(w.tenantId, original, w.userId)).rejects.toThrow(/has been sent/);
    await newsletters.delete(w.tenantId, resend, w.userId);

    expect(await newsletterRow(w, resend)).toBeUndefined();
    expect(await newsletterRow(w, original)).toBeDefined();
  });

  it('leaves a draft of another workspace alone', async () => {
    const other = await seedNewsletterWorkspace();
    try {
      const id = await addNewsletter(other, {});
      expect(await newsletters.delete(w.tenantId, id, w.userId)).toBe(false);
      expect(await newsletterRow(other, id)).toBeDefined();
    } finally {
      await removeNewsletterWorkspace(other);
    }
  });

  it('does not find a draft of another campaign, for someone limited to one', async () => {
    const id = await addNewsletter(w, { campaignId: w.otherCampaignId });

    await expect(
      runWithTenant(w.tenantId, () => newsletters.delete(w.tenantId, id, w.userId), w.campaignId),
    ).rejects.toMatchObject({ name: 'NotFoundError' });

    expect(await newsletterRow(w, id)).toBeDefined();
  });

  // A page that is still open in another tab goes on saving.
  it('is final: a later save of that draft does not bring it back', async () => {
    const id = await addNewsletter(w, {});
    await newsletters.delete(w.tenantId, id, w.userId);

    await expect(
      newsletters.update(
        {
          tenant_id: w.tenantId,
          id,
          row: { status: 'draft', subject: 'Typed later', updatedby_id: w.userId } as never,
        },
        { skipActivity: true },
      ),
    ).rejects.toMatchObject({ name: 'NotFoundError' });

    expect(await newsletterRow(w, id)).toBeUndefined();
  });
});
