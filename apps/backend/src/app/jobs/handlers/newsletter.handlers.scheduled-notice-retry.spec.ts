import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The cron re-queues itself through scheduleNextRun. That row is global and is not what this spec is about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/jobs/reschedule')>();
  return { ...actual, scheduleNextRun: vi.fn().mockResolvedValue(undefined) };
});

import { BadRequestError, ConflictError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { NewslettersController } from '../../modules/newsletters/controller';
import { handleProcessScheduledNewsletters } from './newsletter.handlers';

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const MINUTE_MS = 60_000;

/**
 * J1:BG-9. The newsletter went back to draft in one write, and the notice was written in later ones.
 * When a later write failed, the next run found no scheduled newsletter, so nobody was ever told.
 *
 * The rows are committed: a database error inside a shared test transaction would end that transaction.
 */
describe('the notice that a scheduled newsletter was not sent, when writing it fails', () => {
  let tenantId: string;
  let userId: string;
  let newsletterIds: string[];

  const addNewsletter = async (campaignId: string): Promise<string> => {
    const id = rand();
    await db
      .insertInto('newsletters')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: `Update ${id}`,
        subject: 'Hello',
        html_content: '<p>Hi</p>',
        status: 'scheduled',
        send_date: new Date(Date.now() - MINUTE_MS),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  };

  const state = async (): Promise<{ bell: number; emails: number; statuses: string[] }> => {
    const bell = await db.selectFrom('notifications').select('id').where('tenant_id', '=', tenantId).execute();
    const emails = await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', tenantId).execute();
    const rows = await db
      .selectFrom('newsletters')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .orderBy('status')
      .execute();
    return { bell: bell.length, emails: emails.length, statuses: rows.map((row) => row.status) };
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    const campaignId = rand();
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Scheduled notice retry' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `owner-${userId}@example.com`,
        password: 'x',
        first_name: 'Olive',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, admin_id: userId, name: 'Office', kind: 'office' })
      .execute();
    newsletterIds = [await addNewsletter(campaignId), await addNewsletter(campaignId)];

    vi.spyOn(NewslettersController.prototype, 'sendNewsletter').mockImplementation(async (_tenant, id) => {
      if (!newsletterIds.includes(id)) throw new ConflictError('not this test');
      throw new BadRequestError('The sender address is not verified.');
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['background_jobs', 'notifications', 'newsletters', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('control: tells the user once about each newsletter', async () => {
    await handleProcessScheduledNewsletters(db);
    await handleProcessScheduledNewsletters(db);
    expect(await state()).toEqual({ bell: 2, emails: 2, statuses: ['draft', 'draft'] });
  });

  it('keeps the newsletter scheduled, goes on with the others, and tells the user on the next run', async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockRejectedValueOnce(
      new Error('connection terminated'),
    );

    await handleProcessScheduledNewsletters(db).catch(() => undefined);
    expect(await state()).toEqual({ bell: 1, emails: 1, statuses: ['draft', 'scheduled'] });

    await handleProcessScheduledNewsletters(db);
    expect(await state()).toEqual({ bell: 2, emails: 2, statuses: ['draft', 'draft'] });
  });
});
