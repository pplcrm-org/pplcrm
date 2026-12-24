import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';

import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  connectionsWaitingFor,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { EventsController } from '../events/controller';
import { PersonsMergeRepo } from '../persons/repositories/persons-merge.repo';
import { PersonsService } from '../persons/services/persons.service';
import { VolunteerEventsController } from '../volunteer-events/controller';
import { WebFormsController } from './controller';

/**
 * What a visitor sends to a form, an event page or a volunteer page while another connection writes the
 * same person: a merge by staff (G3-5), or a second submission by the same visitor (G3-8). Rows are committed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;
const EMAIL = 'rosa@example.com';
const DAY_MS = 86_400_000;
/** The pairs are sent at one moment; several, because one pair can miss the time window. */
const ROUNDS = 10;
let visitor = 0;

describe('public submissions about one person at the same moment', () => {
  let w: MergeWorkspace;
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'background_jobs',
      'form_submissions',
      'campaign_subscriptions',
      'map_peoples_tags',
      'map_households_tags',
      'event_registrations',
      'events',
      'volunteer_shifts',
      'volunteer_events',
      'web_forms',
      'tags',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  /** Counts as a new visitor each time, so the limit per internet address is not reached. */
  const visitorIp = (): string => `ip-${w.tenantId}-${visitor++}`;
  const times = () => ({ start_time: new Date(Date.now() + DAY_MS), end_time: new Date(Date.now() + 2 * DAY_MS) });
  type Page = { add: (slug: string) => Promise<void>; send: (slug: string, email?: string) => Promise<unknown> };
  const pages: Record<'form' | 'event registration' | 'volunteer sign-up', Page> = {
    form: {
      add: async (slug) => {
        const field = (key: string) => ({ key, label: key, type: 'text', on: true, required: key === 'email' });
        await db
          .insertInto('web_forms')
          .values({
            ...by(),
            campaign_id: w.campaignId,
            name: slug,
            slug,
            status: 'published',
            form_type: 'standard',
            fields: JSON.stringify([field('email'), field('first_name')]),
            target_tags: JSON.stringify([]),
          })
          .execute();
      },
      send: (slug, email = EMAIL) =>
        new WebFormsController().submitFormPublic(
          { id: w.tenantId, slug: 'x' },
          slug,
          { email, first_name: 'Rosa' },
          visitorIp(),
          { skipIpRateLimit: true },
        ),
    },
    'event registration': {
      add: async (slug) => {
        await db
          .insertInto('events')
          .values({ ...by(), ...times(), campaign_id: w.campaignId, name: slug, slug, is_published: true })
          .execute();
      },
      send: (slug, email = EMAIL) =>
        new EventsController().rsvpPublic(w.tenantId, slug, { email, first_name: 'Rosa' }, visitorIp(), {
          skipIpRateLimit: true,
        }),
    },
    'volunteer sign-up': {
      add: async (slug) => {
        await db
          .insertInto('volunteer_events')
          .values({ ...by(), ...times(), name: slug, slug })
          .execute();
      },
      send: (slug, email = EMAIL) =>
        new VolunteerEventsController().signupVolunteerPublic(
          w.tenantId,
          slug,
          { email, first_name: 'Rosa' },
          visitorIp(),
          { skipIpRateLimit: true },
        ),
    },
  };
  const each = Object.entries(pages);

  const settled = async (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'saved',
      (err: { code?: string; constraint?: string }) => `error ${err.code} ${err.constraint ?? ''}`.trim(),
    );

  /** Merges Rosa's record away. `work` starts when only the removal of the old record is left to do. */
  async function mergeWhile(work: () => Promise<unknown>): Promise<string> {
    const [kept, removed] = [await addRecord(w, 'persons'), await addRecord(w, 'persons', { email: EMAIL })];
    const remove = PersonsMergeRepo.prototype.delete;
    let result: Promise<string> = Promise.resolve('not started');
    vi.spyOn(PersonsMergeRepo.prototype, 'delete').mockImplementationOnce(async function (
      this: PersonsMergeRepo,
      ...args
    ) {
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(args[1] ?? db);
      result = settled(work());
      await vi.waitFor(async () => expect(await connectionsWaitingFor(rows[0]?.pid ?? 0)).toBeGreaterThan(0), 8000);
      return remove.apply(this, args);
    });
    await new PersonsService().mergePersons({ target_id: kept, source_id: removed }, w.auth);
    return result;
  }

  it.each(each)('a %s is saved, once, while staff merge the record of the visitor away', async (_name, page) => {
    await page.add('first');
    expect(await mergeWhile(() => page.send('first'))).toBe('saved');
    const people = await db.selectFrom('persons').select('email').where('tenant_id', '=', w.tenantId).execute();
    expect(people).toEqual([{ email: EMAIL }]);
  });

  it.each(each)('a new visitor who sends a second %s at the same moment has both saved', async (_name, page) => {
    await page.add('first');
    await page.add('second');
    const failures: string[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const email = `new-${i}@example.com`;
      const results = await Promise.all([settled(page.send('first', email)), settled(page.send('second', email))]);
      failures.push(...results.filter((result) => result !== 'saved'));
    }
    expect(failures).toEqual([]);
    const people = await db.selectFrom('persons').select('id').where('tenant_id', '=', w.tenantId).execute();
    expect(people).toHaveLength(ROUNDS);
  });
});
