import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { NewsletterEmailService } from '../../lib/mail/newsletter-mail.service';
import {
  addLabel,
  addNewsletter,
  addSubscriber,
  newsletterRow,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../modules/newsletters/test-utils/newsletter-workspace';
import type { NewsletterWorkspace } from '../../modules/newsletters/test-utils/newsletter-workspace';
import { handleSendNewsletter } from './newsletter.handlers';

/**
 * A large send gives up its place after ten batches, so that other workspaces' jobs get a turn, and hands the
 * rest to a new job. If that job is not queued, or starts in the wrong place, part of the audience gets
 * nothing or gets the newsletter twice. A batch is one person here.
 */
const BATCHES_PER_JOB = 10;
const PAUSE_BETWEEN_BATCHES_MS = 1000;

vi.mock('../../modules/newsletters/send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  remainingSendAllowance: vi.fn(() => Promise.resolve(1)),
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

const db = BaseRepository.dbInstance;

describe('a newsletter with more batches than one job sends', () => {
  let w: NewsletterWorkspace;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    await db
      .insertInto('settings')
      .values({
        tenant_id: w.tenantId,
        key: 'communications.default_from_email',
        value: JSON.stringify('news@portions.example'),
      })
      .execute();
    // The pause between two batches would make this test last ten seconds.
    const wait = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
      wait(run, ms === PAUSE_BETWEEN_BATCHES_MS ? 0 : ms)) as typeof setTimeout);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['newsletter_send_log', 'settings'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeNewsletterWorkspace(w);
  });

  const followUps = async (): Promise<JobPayloadOf<'send-newsletter'>[]> => {
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', w.tenantId).execute();
    return rows
      .map((row) => row.payload as unknown as JobPayloadOf<'send-newsletter'>)
      .filter((payload) => payload.type === 'send-newsletter');
  };

  it('queues one job for the rest, which mails exactly the people who are left', async () => {
    const names = Array.from({ length: BATCHES_PER_JOB + 2 }, (_, i) => `p${String(i).padStart(2, '0')}-${w.tenantId}`);
    const people: string[] = [];
    for (const name of names) people.push(await addSubscriber(w, name));
    await addLabel(w, 'Everyone', people);
    const newsletterId = await addNewsletter(w, { status: 'sending', include: ['Everyone'] });
    const mailed: string[] = [];
    vi.spyOn(NewsletterEmailService.prototype, 'sendNewsletter').mockImplementation((options) => {
      mailed.push(...options.recipients.map((recipient) => recipient.email));
      return Promise.resolve(options.recipients.length);
    });

    await handleSendNewsletter(
      {
        type: 'send-newsletter',
        tenantId: w.tenantId,
        newsletterId,
        userId: w.userId,
        offset: 0,
        deliveredCount: 0,
        cursor: null,
      },
      db,
    );
    expect(mailed).toEqual(names.slice(0, BATCHES_PER_JOB).map((name) => `${name}@example.com`));
    expect((await newsletterRow(w, newsletterId)).status).toBe('sending');

    const queued = await followUps();
    expect(queued).toHaveLength(1);
    await handleSendNewsletter(queued[0] as JobPayloadOf<'send-newsletter'>, db);

    expect(mailed).toEqual(names.map((name) => `${name}@example.com`));
    expect(await newsletterRow(w, newsletterId)).toMatchObject({ status: 'sent', delivered_count: names.length });
    expect(await followUps()).toHaveLength(1);
  });
});
