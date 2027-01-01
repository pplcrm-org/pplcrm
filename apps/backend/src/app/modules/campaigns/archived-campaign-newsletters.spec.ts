import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addLabel,
  addNewsletter,
  newsletterRow,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
  type NewsletterSeed,
  type NewsletterWorkspace,
} from '../newsletters/test-utils/newsletter-workspace';
import { handleProcessScheduledNewsletters } from '../../jobs/handlers/newsletter.handlers';
import { NewslettersController } from '../newsletters/controller';
import { NewsletterPreflightService } from '../newsletters/preflight.service';
import { waitUntilBlocked } from '../web-forms/test-utils/public-form-workspace';
import { CampaignsController } from './controller';
import { CampaignsRepo } from './repositories/campaigns.repo';

vi.mock('../newsletters/send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Verified domain, phone and postal address are not what this spec is about.
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

// Untyped: fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;
const HOUR_MS = 60 * 60 * 1000;
const inAnHour = (): Date => new Date(Date.now() + HOUR_MS);
const anHourAgo = (): Date => new Date(Date.now() - HOUR_MS);

/** D2:4, S8:OPS-10: a scheduled newsletter was still sent after its campaign was archived. */
describe('the newsletters of an archived campaign', () => {
  const campaigns = new CampaignsController();
  const newsletters = new NewslettersController();
  let w: NewsletterWorkspace;
  let election: string;

  beforeEach(async () => {
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(
      undefined as never,
    );
    w = await seedNewsletterWorkspace();
    election = w.otherCampaignId;
    // One person who receives the newsletters of both campaigns.
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    const { id: person_id } = await db
      .insertInto('persons')
      .values({ ...by, campaign_id: w.campaignId, household_id: w.householdId, email: 'ann@example.com' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('campaign_subscriptions')
      .values(
        [w.campaignId, election].map((campaign_id) => ({
          ...by,
          campaign_id,
          person_id,
          email: 'ann@example.com',
          status: 'subscribed',
        })),
      )
      .execute();
    await addLabel(w, 'voters', [String(person_id)]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('notifications').where('tenant_id', '=', w.tenantId).execute();
    await removeNewsletterWorkspace(w);
  });

  const add = (seed: NewsletterSeed = {}): Promise<string> =>
    addNewsletter(w, { campaignId: election, include: ['voters'], ...seed });
  const stateOf = async (id: string) => {
    const row = await newsletterRow(w, id);
    return { status: row.status, send_date: row.send_date };
  };
  const sendJobs = async (): Promise<number> => {
    const jobs: { payload: { type?: string } }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    return jobs.filter((job) => job.payload.type === 'send-newsletter').length;
  };
  const refusal = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'accepted',
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
  const ARCHIVED = /campaign is archived/i;

  it('control: a due newsletter is sent while its campaign is active', async () => {
    const id = await add({ status: 'scheduled', sendDate: anHourAgo() });
    await handleProcessScheduledNewsletters(db);
    expect(await sendJobs()).toBe(1);
    expect((await stateOf(id)).status).toBe('queuing');
  });

  it('go back to draft when the campaign is archived, and stay drafts when it is unarchived', async () => {
    const id = await add({ status: 'scheduled', sendDate: anHourAgo() });
    await campaigns.archive(election, w.auth);
    expect(await stateOf(id)).toEqual({ status: 'draft', send_date: null });

    await campaigns.unarchive(election, w.auth);
    await handleProcessScheduledNewsletters(db);
    expect(await stateOf(id)).toEqual({ status: 'draft', send_date: null });
    expect(await sendJobs()).toBe(0);
  });

  it('leaves every other status, and the newsletters of other campaigns, as they are', async () => {
    const sendDate = inAnHour();
    const others = {
      sending: await add({ status: 'sending' }),
      queuing: await add({ status: 'queuing' }),
      paused: await add({ status: 'paused' }),
      sent: await add({ status: 'sent', sendDate }),
      scheduled: await add({ status: 'scheduled', sendDate, campaignId: w.campaignId }),
    };
    await campaigns.archive(election, w.auth);
    for (const [status, id] of Object.entries(others)) expect((await stateOf(id)).status).toBe(status);
    expect((await stateOf(others.scheduled)).send_date).toEqual(sendDate);
  });

  it('says in the activity of the newsletter why it is a draft again', async () => {
    const id = await add({ name: 'Vote tomorrow', status: 'scheduled', sendDate: inAnHour() });
    await campaigns.archive(election, w.auth);
    const entries = await db
      .selectFrom('user_activity')
      .select(['entity_id', 'user_id', 'metadata'])
      .where('tenant_id', '=', w.tenantId)
      .where('entity', '=', 'newsletters')
      .execute();
    expect(entries).toEqual([
      {
        entity_id: id,
        user_id: w.userId,
        metadata: expect.objectContaining({ action: 'cancel_schedule', reason: 'campaign_archived' }),
      },
    ]);
  });

  it('tells which newsletters are scheduled before the campaign is archived, the next one first', async () => {
    await add({ name: 'Later', status: 'scheduled', sendDate: new Date(Date.now() + 2 * HOUR_MS) });
    await add({ name: 'Sooner', status: 'scheduled', sendDate: inAnHour() });
    await add({ name: 'A draft' });
    await add({ name: 'Of the office', status: 'scheduled', sendDate: inAnHour(), campaignId: w.campaignId });
    expect(await campaigns.getArchivePreview(election, w.auth)).toEqual({ scheduled_newsletters: ['Sooner', 'Later'] });
    const archived = await campaigns.archive(election, w.auth);
    expect(archived.newsletters_returned_to_draft).toBe(2);
    expect(await campaigns.getArchivePreview(election, w.auth)).toEqual({ scheduled_newsletters: [] });
  });

  it.each(['draft', 'paused'])('refuses to send a %s newsletter of an archived campaign', async (status) => {
    const id = await add({ status });
    await campaigns.archive(election, w.auth);
    expect(await refusal(newsletters.sendNewsletter(w.tenantId, id, w.userId))).toMatch(ARCHIVED);
    expect((await stateOf(id)).status).toBe(status);
    expect(await sendJobs()).toBe(0);
  });

  it('refuses to schedule a draft of an archived campaign, and still saves its text', async () => {
    const id = await add();
    await campaigns.archive(election, w.auth);
    const save = (row: object) =>
      newsletters.update({ tenant_id: w.tenantId, id, row: { ...row, updatedby_id: w.userId } });
    expect(await refusal(save({ status: 'scheduled', send_date: inAnHour() }))).toMatch(ARCHIVED);
    expect(await stateOf(id)).toEqual({ status: 'draft', send_date: null });
    expect(await refusal(save({ status: 'draft', subject: 'Changed' }))).toBe('accepted');
  });

  it('refuses to move a scheduled newsletter to an archived campaign', async () => {
    const id = await add({ status: 'scheduled', sendDate: inAnHour(), campaignId: w.campaignId });
    await campaigns.archive(election, w.auth);
    const row = { campaign_id: election, updatedby_id: w.userId };
    expect(await refusal(newsletters.update({ tenant_id: w.tenantId, id, row }))).toMatch(ARCHIVED);
    expect(String((await newsletterRow(w, id)).campaign_id)).toBe(w.campaignId);
  });

  it('a schedule that is being saved when archiving begins returns to draft too', async () => {
    const id = await add();
    let archived: Promise<string> | undefined;
    await db.transaction().execute(async (trx: typeof db) => {
      await new CampaignsRepo().holdWritable({ tenant_id: w.tenantId, campaign_id: election }, trx);
      await trx
        .updateTable('newsletters')
        .set({ status: 'scheduled', send_date: inAnHour() })
        .where('id', '=', id)
        .execute();
      archived = refusal(campaigns.archive(election, w.auth));
      await waitUntilBlocked('%"campaigns"');
    });
    expect(await archived).toBe('accepted');
    expect(await stateOf(id)).toEqual({ status: 'draft', send_date: null });
  });

  // Archiving has changed the campaign but not finished when each of these begins.
  describe('while the campaign is being archived', () => {
    const duringArchive = async (work: () => Promise<unknown>): Promise<string> => {
      let outcome: Promise<string> | undefined;
      await db.transaction().execute(async (trx: typeof db) => {
        await trx.updateTable('campaigns').set({ status: 'archived' }).where('id', '=', election).execute();
        outcome = refusal(work());
        await waitUntilBlocked('select "id", "status" from "campaigns"');
      });
      return outcome ?? 'not started';
    };

    it('the job that sends scheduled newsletters does not send one', async () => {
      const id = await add({ status: 'scheduled', sendDate: anHourAgo() });
      await duringArchive(() => handleProcessScheduledNewsletters(db));
      expect(await sendJobs()).toBe(0);
      expect(await stateOf(id)).toEqual({ status: 'draft', send_date: null });
    });

    it('a draft is not scheduled', async () => {
      const id = await add();
      const row = { status: 'scheduled', send_date: inAnHour(), updatedby_id: w.userId };
      expect(await duringArchive(() => newsletters.update({ tenant_id: w.tenantId, id, row }))).toMatch(ARCHIVED);
      expect((await stateOf(id)).status).toBe('draft');
    });

    it('a new newsletter is not created as scheduled', async () => {
      const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
      const row = { ...by, campaign_id: election, name: 'New', status: 'scheduled', send_date: inAnHour() };
      expect(await duringArchive(() => newsletters.add(row as never))).toMatch(ARCHIVED);
      const rows = await db.selectFrom('newsletters').select('id').where('tenant_id', '=', w.tenantId).execute();
      expect(rows).toEqual([]);
    });
  });
});
