import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { runWithTenant } from '../../lib/tenant-context';
import type { NewsletterWorkspace } from '../../lib/test-utils/newsletter-workspace';
import {
  addList,
  addNewsletter,
  newsletterRow,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { NewslettersController } from './controller';
import { NewslettersRepo } from './repositories/newsletters.repo';

const HOUR_MS = 3_600_000;
/** How long the first save waits for the second one, which may be waiting for the first. */
const MEET_MS = 500;

describe('saving a newsletter', () => {
  const newsletters = new NewslettersController();
  let w: NewsletterWorkspace;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeNewsletterWorkspace(w);
  });

  /** What the composer sends every few seconds: always status draft, without a send date. */
  const autosave = (id: string, subject: string, include: string[] = [], exclude: string[] = []): Promise<unknown> =>
    newsletters.update(
      {
        tenant_id: w.tenantId,
        id,
        row: {
          status: 'draft',
          subject,
          send_date: null,
          target_lists: JSON.stringify({ include, exclude }),
          updatedby_id: w.userId,
        } as never,
      },
      { skipActivity: true },
    );

  const listsOf = async (id: string): Promise<string[]> => {
    const rows = await BaseRepository.dbInstance
      .selectFrom('map_newsletters_lists')
      .select(['list_id', 'mode'])
      .where('tenant_id', '=', w.tenantId)
      .where('newsletter_id', '=', id)
      .execute();
    return rows.map((row) => `${row.mode}:${row.list_id}`).sort();
  };

  // D2:2: a tab that was opened before the newsletter was scheduled turned it back into a draft.
  describe('automatically', () => {
    it('is refused once the newsletter is scheduled, and changes nothing', async () => {
      const sendDate = new Date(Date.now() + HOUR_MS);
      const id = await addNewsletter(w, { status: 'scheduled', sendDate });

      const outcome = await autosave(id, 'Old wording').then(
        () => 'saved',
        (err: unknown) => String(err),
      );

      const stored = await newsletterRow(w, id);
      expect(stored).toMatchObject({ status: 'scheduled', subject: 'Hello', send_date: sendDate });
      expect(outcome).toMatch(/was scheduled after you opened it here/);
    });

    it('control: saves a draft', async () => {
      const id = await addNewsletter(w, {});

      await autosave(id, 'New wording');

      expect((await newsletterRow(w, id)).subject).toBe('New wording');
    });

    it('control: cancelling the schedule still makes it a draft', async () => {
      const id = await addNewsletter(w, { status: 'scheduled', sendDate: new Date(Date.now() + HOUR_MS) });

      await newsletters.cancelSchedule(w.tenantId, id, w.userId);

      expect(await newsletterRow(w, id)).toMatchObject({ status: 'draft', send_date: null });
    });
  });

  // A04-2: only subscribers of the newsletter's own campaign receive it.
  describe('with a list of another campaign', () => {
    const listOfOtherCampaign = async (): Promise<string> => {
      const id = await addList(w, 'Election supporters');
      await BaseRepository.dbInstance
        .updateTable('lists')
        .set({ campaign_id: w.otherCampaignId })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', id)
        .execute();
      return id;
    };

    it('is refused, included or excluded, and keeps the lists it had', async () => {
      const own = await addList(w, 'Volunteers');
      const other = await listOfOtherCampaign();
      const id = await addNewsletter(w, { includeLists: [own] });

      await expect(autosave(id, 'New', [own, other])).rejects.toThrow(/a list of another campaign/);
      await expect(autosave(id, 'New', [own], [other])).rejects.toThrow(/a list of another campaign/);
      expect(await listsOf(id)).toEqual([`include:${own}`]);
    });

    it('is refused for a new newsletter', async () => {
      const row = {
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        name: 'New',
        status: 'draft',
        target_lists: JSON.stringify({ include: [await listOfOtherCampaign()], exclude: [] }),
        createdby_id: w.userId,
        updatedby_id: w.userId,
      };
      await expect(newsletters.add(row as never)).rejects.toThrow(/a list of another campaign/);
    });

    it('is saved when the newsletter already has that list', async () => {
      const other = await listOfOtherCampaign();
      const id = await addNewsletter(w, { includeLists: [other] });

      await autosave(id, 'New wording', [other]);

      expect((await newsletterRow(w, id)).subject).toBe('New wording');
      expect(await listsOf(id)).toEqual([`include:${other}`]);
    });
  });

  // Item 315 of the browser test: Save draft in an older tab took the newsletter off the calendar, and the
  // answer did not say so.
  describe('by hand', () => {
    const save = (id: string, status: string) =>
      newsletters.update({
        tenant_id: w.tenantId,
        id,
        row: { status, subject: 'New wording', updatedby_id: w.userId } as never,
      });

    it('tells the page that it cancelled the schedule', async () => {
      const id = await addNewsletter(w, { status: 'scheduled', sendDate: new Date(Date.now() + HOUR_MS) });

      expect(await save(id, 'draft')).toMatchObject({ status: 'draft', schedule_cancelled: true });
    });

    it('also when somebody scheduled the newsletter while the save was running', async () => {
      const id = await addNewsletter(w, {});
      const read = newsletters.getOneById.bind(newsletters);
      vi.spyOn(newsletters, 'getOneById').mockImplementationOnce(async (input) => {
        const before = await read(input);
        await BaseRepository.dbInstance
          .updateTable('newsletters')
          .set({ status: 'scheduled', send_date: new Date(Date.now() + HOUR_MS) })
          .where('tenant_id', '=', w.tenantId)
          .where('id', '=', id)
          .execute();
        return before;
      });

      expect(await save(id, 'draft')).toMatchObject({ status: 'draft', schedule_cancelled: true });
    });

    it.each([
      ['a draft is saved', 'draft', 'draft'],
      ['a scheduled newsletter stays scheduled', 'scheduled', 'scheduled'],
    ])('control: says nothing about a schedule when %s', async (_when, stored, sent) => {
      const id = await addNewsletter(w, { status: stored, sendDate: new Date(Date.now() + HOUR_MS) });

      expect(await save(id, sent)).not.toHaveProperty('schedule_cancelled');
    });
  });

  // G3-3: a composer opened before a colleague changed the draft put the old text back without a word.
  describe('from a page that was opened earlier', () => {
    const COLLEAGUE = String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

    beforeEach(async () => {
      await BaseRepository.dbInstance
        .insertInto('authusers')
        .values({
          id: COLLEAGUE,
          tenant_id: w.tenantId,
          email: `colleague-${w.userId}@example.com`,
          password: 'x',
          first_name: 'Casey',
          last_name: 'Colleague',
          verified: true,
          role: 'user',
          two_factor_enabled: false,
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
    });

    const save = (id: string, subject: string, by: string, loadedAt?: Date, row = {}, skipActivity = false) =>
      newsletters.update(
        { tenant_id: w.tenantId, id, row: { status: 'draft', subject, updatedby_id: by, ...row } as never },
        { skipActivity, loadedAt },
      );
    /** The change time is compared in milliseconds, and without the wait the next save can fall in the same one. */
    const loadedAtOf = async (id: string): Promise<Date> => {
      const row = await newsletterRow(w, id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return row.updated_at;
    };
    const CHANGED = /was changed after you opened it here, so your changes were not saved/;

    it.each([
      ['Save draft', {}, false],
      ['an automatic save', {}, true],
      ['Schedule', { status: 'scheduled', send_date: new Date(Date.now() + HOUR_MS) }, false],
    ])('%s is refused once a colleague changed the draft, and keeps their text', async (_how, row, auto) => {
      const id = await addNewsletter(w, {});
      const opened = await loadedAtOf(id);
      await save(id, 'Text of the colleague', COLLEAGUE, opened);

      await expect(save(id, 'My text', w.userId, opened, row, auto)).rejects.toThrow(CHANGED);

      expect(await newsletterRow(w, id)).toMatchObject({ subject: 'Text of the colleague', status: 'draft' });
      // Opened again, it can be saved.
      await save(id, 'Both texts', w.userId, await loadedAtOf(id), row, auto);
      expect((await newsletterRow(w, id)).subject).toBe('Both texts');
    });

    it('does not tell somebody limited to another campaign that the draft was changed', async () => {
      const id = await addNewsletter(w, {});
      const opened = await loadedAtOf(id);
      await save(id, 'Text of the colleague', COLLEAGUE, opened);

      const outside = runWithTenant(w.tenantId, () => save(id, 'My text', w.userId, opened), w.otherCampaignId);

      await expect(outside).rejects.toMatchObject({ name: 'NotFoundError' });
      expect((await newsletterRow(w, id)).subject).toBe('Text of the colleague');
    });

    it('is refused when the colleague saves while this save is running', async () => {
      const id = await addNewsletter(w, {});
      const opened = await loadedAtOf(id);
      const read = newsletters.getOneById.bind(newsletters);
      vi.spyOn(newsletters, 'getOneById').mockImplementationOnce(async (input) => {
        const before = await read(input);
        await save(id, 'Text of the colleague', COLLEAGUE, opened);
        return before;
      });

      await expect(save(id, 'My text', w.userId, opened)).rejects.toThrow(CHANGED);
      expect((await newsletterRow(w, id)).subject).toBe('Text of the colleague');
    });

    it('control: takes a save made with the time that the answer to the last one gave', async () => {
      const id = await addNewsletter(w, {});
      const first = await save(id, 'One', COLLEAGUE, await loadedAtOf(id), {}, true);
      // What the page is told is what is stored: this answer is the last change that anybody made.
      const { updated_at } = first as { updated_at: Date };
      expect(updated_at).toEqual(await loadedAtOf(id));
      await save(id, 'Two', w.userId, updated_at);

      expect((await newsletterRow(w, id)).subject).toBe('Two');
    });

    it('control: takes the next save when the answer to your own last one was lost', async () => {
      const id = await addNewsletter(w, {});
      const opened = await loadedAtOf(id);
      await save(id, 'One', w.userId, opened, {}, true);
      await save(id, 'Two', w.userId, opened);

      expect((await newsletterRow(w, id)).subject).toBe('Two');
    });

    it('control: takes a save without that time, from a page of an older version', async () => {
      const id = await addNewsletter(w, {});
      await save(id, 'Text of the colleague', COLLEAGUE);
      await save(id, 'My text', w.userId);

      expect((await newsletterRow(w, id)).subject).toBe('My text');
    });

    // Sending or scheduling an outdated text is not the same as Save draft: nobody would see it in time.
    it.each([
      ['Send now', {}, { beforeSend: true }],
      ['Schedule', { status: 'scheduled', send_date: new Date(Date.now() + 2 * HOUR_MS) }, {}],
    ])('%s is refused once a colleague changed and scheduled it, and keeps their schedule', async (_how, row, how) => {
      const id = await addNewsletter(w, {});
      const opened = await loadedAtOf(id);
      const send_date = new Date(Date.now() + HOUR_MS);
      await save(id, 'Text of the colleague', COLLEAGUE, opened, { status: 'scheduled', send_date });

      const outdated = newsletters.update(
        {
          tenant_id: w.tenantId,
          id,
          row: { status: 'draft', subject: 'My text', updatedby_id: w.userId, ...row } as never,
        },
        { loadedAt: opened, ...how },
      );

      await expect(outdated).rejects.toThrow(CHANGED);
      expect(await newsletterRow(w, id)).toMatchObject({
        subject: 'Text of the colleague',
        status: 'scheduled',
        send_date,
      });
    });

    it('control: Save draft still takes a newsletter off the calendar that a colleague scheduled, and says so', async () => {
      const id = await addNewsletter(w, {});
      const opened = await loadedAtOf(id);
      const send_date = new Date(Date.now() + HOUR_MS);
      await save(id, 'Hello', COLLEAGUE, opened, { status: 'scheduled', send_date });

      expect(await save(id, 'Hello', w.userId, opened)).toMatchObject({ status: 'draft', schedule_cancelled: true });
    });
  });

  // D2:7: the row and its lists were written separately.
  describe('with its lists', () => {
    it('two saves at once keep the lists of one of them, the same one as the subject', async () => {
      const lists = { A: await addList(w, 'A'), B: await addList(w, 'B') };
      const id = await addNewsletter(w, {});
      const insert = NewslettersRepo.prototype.insertTargetLists;
      vi.spyOn(NewslettersRepo.prototype, 'insertTargetLists').mockImplementation(async function (
        this: NewslettersRepo,
        ...args
      ) {
        await new Promise((resolve) => setTimeout(resolve, MEET_MS));
        return insert.apply(this, args);
      });

      await Promise.all([autosave(id, 'A', [lists.A]), autosave(id, 'B', [lists.B])]);

      const { subject } = (await newsletterRow(w, id)) as { subject: 'A' | 'B' };
      expect(await listsOf(id)).toEqual([`include:${lists[subject]}`]);
    });

    it('a failure while the lists are saved leaves the newsletter as it was', async () => {
      const [all, doNotMail, extra] = [await addList(w, 'All'), await addList(w, 'No'), await addList(w, 'Extra')];
      const id = await addNewsletter(w, { includeLists: [all], excludeLists: [doNotMail] });
      vi.spyOn(NewslettersRepo.prototype, 'insertTargetLists').mockRejectedValue(new Error('connection lost'));

      await expect(autosave(id, 'Changed', [all, extra], [doNotMail])).rejects.toThrow('connection lost');

      expect(await listsOf(id)).toEqual([`exclude:${doNotMail}`, `include:${all}`]);
      expect((await newsletterRow(w, id)).subject).toBe('Hello');
    });

    it('a failure while the lists of a new newsletter are saved leaves no newsletter behind', async () => {
      const all = await addList(w, 'All');
      vi.spyOn(NewslettersRepo.prototype, 'insertTargetLists').mockRejectedValue(new Error('connection lost'));

      const created = newsletters.add({
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        name: 'May update',
        target_lists: JSON.stringify({ include: [all], exclude: [] }),
        createdby_id: w.userId,
        updatedby_id: w.userId,
      } as never);

      await expect(created).rejects.toThrow('connection lost');
      const stored = await BaseRepository.dbInstance
        .selectFrom('newsletters')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(stored).toEqual([]);
    });

    it('control: one save replaces the lists', async () => {
      const [before, after] = [await addList(w, 'Before'), await addList(w, 'After')];
      const id = await addNewsletter(w, { includeLists: [before] });

      await autosave(id, 'Changed', [after]);

      expect(await listsOf(id)).toEqual([`include:${after}`]);
    });
  });
});
