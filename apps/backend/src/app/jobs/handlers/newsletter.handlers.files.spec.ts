import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { NewsletterEmailService } from '../../lib/mail/newsletter-mail.service';
import {
  addLabel,
  addNewsletter,
  addSubscriber,
  newsletterRow,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
  type NewsletterWorkspace,
} from '../../modules/newsletters/test-utils/newsletter-workspace';
import { MAX_NEWSLETTER_FILES_BYTES } from '../../../../../../libs/common/src';
import { handleSendNewsletter, newsletterSendFailureHook } from './newsletter.handlers';

const download = vi.hoisted(() => vi.fn());
vi.mock('../../lib/storage.service', () => ({
  StorageService: class {
    public download = download;
  },
}));

/**
 * A06-3, A06-7. A file attached to a newsletter must be in the email. When the file cannot be read
 * for a moment, the send must not go to the whole audience without it.
 */
describe('a newsletter whose attached file cannot be read for a moment', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = BaseRepository.dbInstance as any;
  let w: NewsletterWorkspace;
  let newsletterId: string;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    const ann = await addSubscriber(w, 'ann');
    await addLabel(w, 'Members', [ann]);
    newsletterId = await addNewsletter(w, { status: 'sending', include: ['Members'] });
    await db
      .insertInto('settings')
      .values({
        tenant_id: w.tenantId,
        key: 'communications.default_from_email',
        value: JSON.stringify('news@attachment-test.org'),
      })
      .execute();
    await db
      .insertInto('files')
      .values({
        tenant_id: w.tenantId,
        filename: 'agenda.pdf',
        mime_type: 'application/pdf',
        size_bytes: 1024,
        storage_key: `uploads/${w.tenantId}/agenda.pdf`,
        entity_type: 'newsletter',
        entity_id: newsletterId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    download.mockReset();
    for (const table of ['notifications', 'files', 'settings', 'newsletter_send_log', 'newsletter_recipients']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeNewsletterWorkspace(w);
  });

  const run = (): Promise<void> =>
    handleSendNewsletter(
      {
        type: 'send-newsletter',
        tenantId: w.tenantId,
        newsletterId,
        userId: w.userId,
        // Above 0 marks a resumed send, which skips the content check. The sending is the same.
        offset: 1,
        deliveredCount: 0,
        cursor: null,
      },
      db,
    );

  /** For each batch that was handed to SendGrid: the names of the attached files. */
  async function sentBatches(): Promise<string[][]> {
    const send = vi
      .spyOn(NewsletterEmailService.prototype, 'sendNewsletter')
      .mockImplementation((options) => Promise.resolve(options.recipients.length));
    await run().catch(() => undefined);
    return send.mock.calls.map(([options]) => options.attachments?.map((a) => a.filename) ?? []);
  }

  it('control: the file is attached when it can be read', async () => {
    download.mockResolvedValue(Buffer.from('pdf'));
    expect(await sentBatches()).toEqual([['agenda.pdf']]);
  });

  it('no batch goes out without the file', async () => {
    download.mockRejectedValue(new Error('Storage: 503 Server Busy'));
    const batches = await sentBatches();
    const { status } = await newsletterRow(w, newsletterId);
    expect({ status, batchesWithoutFile: batches.filter((names) => names.length === 0).length }).toMatchObject({
      batchesWithoutFile: 0,
    });
  });

  it('after the last try the newsletter is paused and the notice names the file', async () => {
    download.mockRejectedValue(new Error('Storage: 503 Server Busy'));
    const payload = { type: 'send-newsletter', tenantId: w.tenantId, newsletterId, userId: w.userId };
    const { id: jobId } = await db
      .insertInto('background_jobs')
      .values({ tenant_id: w.tenantId, queue: 'default', payload: JSON.stringify(payload), status: 'failed' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const err = await run().then(
      () => undefined,
      (reason: unknown) => reason,
    );

    await newsletterSendFailureHook.onPermanentFailure({
      cause: 'attempts-exhausted',
      db,
      err,
      errorMsg: String(err),
      jobId: String(jobId),
      payload,
      rowMarkedFailed: true,
    });

    expect((await newsletterRow(w, newsletterId)).status).toBe('paused');
    const notices = await db
      .selectFrom('notifications')
      .select('message')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toContain('The attached file "agenda.pdf" could not be read');
    expect(notices[0].message).not.toContain('503');
  });

  it('files that are too large together are not handed to SendGrid', async () => {
    download.mockResolvedValue(Buffer.from('pdf'));
    await db
      .updateTable('files')
      .set({ size_bytes: MAX_NEWSLETTER_FILES_BYTES + 1 })
      .where('tenant_id', '=', w.tenantId)
      .execute();

    await expect(run()).rejects.toThrow(/up to 20 MB together.*"agenda\.pdf" \(20\.1 MB\)/);
    expect(download).not.toHaveBeenCalled();
  });
});
