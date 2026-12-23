import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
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
