import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_NEWSLETTER_FILES_BYTES } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import {
  addLabel,
  addNewsletter,
  addSubscriber,
  newsletterRow,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
  type NewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { NewslettersController } from './controller';
import { NewsletterPreflightService } from './preflight.service';

// The anti-abuse gate has its own spec and needs a verified domain.
vi.mock('./send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

/**
 * A06-7. SendGrid refuses a message above its size limit on every try. The user must hear that before
 * the send starts, with the names of the files.
 */
describe('sending a newsletter with large files', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = BaseRepository.dbInstance as any;
  let w: NewsletterWorkspace;

  beforeEach(async () => {
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(undefined);
    w = await seedNewsletterWorkspace();
    await addLabel(w, 'Members', [await addSubscriber(w, 'ann')]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('files').where('tenant_id', '=', w.tenantId).execute();
    await removeNewsletterWorkspace(w);
  });

  const attach = (newsletterId: string, filename: string, size_bytes: number): Promise<unknown> =>
    db
      .insertInto('files')
      .values({
        tenant_id: w.tenantId,
        filename,
        mime_type: 'application/pdf',
        size_bytes,
        storage_key: `uploads/${w.tenantId}/${filename}`,
        entity_type: 'newsletter',
        entity_id: newsletterId,
      })
      .execute();

  const send = (id: string): Promise<unknown> => new NewslettersController().sendNewsletter(w.tenantId, id, w.userId);

  it('is refused before it starts when they are too large together, and names them', async () => {
    const id = await addNewsletter(w, { include: ['Members'] });
    await attach(id, 'agenda.pdf', MAX_NEWSLETTER_FILES_BYTES / 2);
    await attach(id, 'photos.pdf', MAX_NEWSLETTER_FILES_BYTES / 2 + 1);

    await expect(send(id)).rejects.toThrow(
      /"agenda\.pdf" \(10 MB\).*"photos\.pdf" \(10\.1 MB\)|"photos\.pdf".*"agenda\.pdf"/,
    );
    expect((await newsletterRow(w, id)).status).toBe('draft');
  });

  it('counts the files of the newsletter that it repeats', async () => {
    const original = await addNewsletter(w, { include: ['Members'], status: 'sent' });
    // The repeat goes to those who got the original and did not open it.
    await db
      .insertInto('newsletter_recipients')
      .values({ tenant_id: w.tenantId, newsletter_id: original, email: 'ann@example.com' })
      .execute();
    await attach(original, 'agenda.pdf', MAX_NEWSLETTER_FILES_BYTES + 1);
    const id = await addNewsletter(w, { include: ['Members'], resendOf: original });

    await expect(send(id)).rejects.toThrow(/"agenda\.pdf"/);
  });

  it('control: starts when they are exactly at the limit', async () => {
    const id = await addNewsletter(w, { include: ['Members'] });
    await attach(id, 'agenda.pdf', MAX_NEWSLETTER_FILES_BYTES);

    await send(id);

    expect((await newsletterRow(w, id)).status).toBe('queuing');
  });
});
