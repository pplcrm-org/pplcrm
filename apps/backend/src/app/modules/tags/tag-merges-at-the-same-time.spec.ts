import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { TagsController } from './controller';

/**
 * Two tag merges that share a tag, on separate connections. Neither may move people to a tag that the
 * other one deletes (G3-1).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;
/** One pair of merges can miss the time window, so several pairs are tried. */
const ROUNDS = 10;

describe('two merges that share a tag, at the same moment', () => {
  const tags = new TagsController();
  let w: MergeWorkspace;
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });
  afterEach(async () => {
    for (const table of ['map_peoples_tags', 'web_forms', 'tags']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  async function addTag(name: string, personIds: string[]): Promise<string> {
    const { id } = await db
      .insertInto('tags')
      .values({ ...by(), name })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const person_id of personIds) {
      await db
        .insertInto('map_peoples_tags')
        .values({ ...by(), person_id, tag_id: id })
        .execute();
    }
    return String(id);
  }
  const tagsOf = async (person: string): Promise<string[]> => {
    const rows: { name: string }[] = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select('tags.name')
      .where('map_peoples_tags.tenant_id', '=', w.tenantId)
      .where('map_peoples_tags.person_id', '=', person)
      .execute();
    return rows.map((row) => row.name);
  };

  it('one merge after the other keeps the tag of the person', async () => {
    const ann = await addRecord(w, 'persons');
    const [a, b, c] = [await addTag('a', [ann]), await addTag('b', []), await addTag('c', [])];
    await tags.mergeTags(a, b, w.auth);
    await tags.mergeTags(b, c, w.auth);
    expect(await tagsOf(ann)).toEqual(['c']);
  });

  it('two opposite merges: one is saved, the other is told that a tag is gone', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const ann = await addRecord(w, 'persons');
      const [a, b] = [await addTag(`left-${i}`, [ann]), await addTag(`right-${i}`, [ann])];
      const results = await Promise.allSettled([tags.mergeTags(a, b, w.auth), tags.mergeTags(b, a, w.auth)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((r) => r.status === 'rejected');
      expect(refused?.reason).toMatchObject({ message: expect.stringContaining('no longer exists') });
      expect(await tagsOf(ann)).toHaveLength(1);
    }
  });

  it('A into B and B into C: the people and the forms of A end with C, or the merge of A is refused', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const ann = await addRecord(w, 'persons');
      const [a, b, c] = [await addTag(`a-${i}`, [ann]), await addTag(`b-${i}`, []), await addTag(`c-${i}`, [])];
      await db
        .insertInto('web_forms')
        .values({
          ...by(),
          campaign_id: w.campaignId,
          name: `Join ${i}`,
          slug: `join-${i}`,
          target_tags: JSON.stringify([`a-${i}`]),
        })
        .execute();
      const [first, second] = await Promise.allSettled([tags.mergeTags(a, b, w.auth), tags.mergeTags(b, c, w.auth)]);
      expect(second.status).toBe('fulfilled');
      const end = first.status === 'fulfilled' ? [`c-${i}`] : [`a-${i}`];
      expect(await tagsOf(ann)).toEqual(end);
      const form = await db
        .selectFrom('web_forms')
        .select('target_tags')
        .where('tenant_id', '=', w.tenantId)
        .where('slug', '=', `join-${i}`)
        .executeTakeFirstOrThrow();
      expect(form.target_tags).toEqual(end);
    }
  });
});
