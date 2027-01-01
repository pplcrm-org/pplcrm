import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import type { NewsletterWorkspace } from '../newsletters/test-utils/newsletter-workspace';
import {
  addList,
  addNewsletter,
  addSubscriber,
  newsletterRow,
  recipientsOf,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../newsletters/test-utils/newsletter-workspace';
import { NewslettersController } from '../newsletters/controller';
import { NewsletterPreflightService } from '../newsletters/preflight.service';
import { ListsController } from './controller';
import { ListsService } from './services/lists.service';

// The anti-abuse checks have their own specs. They need a verified domain.
vi.mock('../newsletters/send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

/**
 * F6:OUT-1. The server skips a rule that has no value, so a list with one holds more people than its
 * maker meant. New lists with such a rule are refused by `AddListObj` (see lists.schema.spec.ts in
 * libs/common). These tests are about lists that were stored before that.
 */
describe('a stored smart list with a rule that has no value', () => {
  const db = BaseRepository.dbInstance;
  const lists = new ListsController();
  let w: NewsletterWorkspace;

  beforeEach(async () => {
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(undefined);
    w = await seedNewsletterWorkspace();
    for (const name of ['ann', 'bob', 'cat']) await addSubscriber(w, name);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeNewsletterWorkspace(w);
  });

  /** A smart list whose rules read: first name equals …, or equals …, and so on. */
  async function smartList(name: string, conjunction: 'AND' | 'OR', ...names: string[]): Promise<string> {
    const root = {
      kind: 'group',
      id: 'root',
      conjunction,
      rules: names.map((value, i) => ({ kind: 'rule', id: `r${i}`, field: 'first_name', op: 'equals', value })),
    };
    const id = await addList(w, name);
    await db
      .updateTable('lists')
      .set({
        is_dynamic: true,
        definition: JSON.stringify({ filterModel: { tags_expression: root }, advancedFilterModel: root }),
      })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .execute();
    await lists.executeListRefresh(w.tenantId, id, w.userId);
    return id;
  }

  const send = (id: string) => new NewslettersController().sendNewsletter(w.tenantId, id, w.userId);

  it('is not mailed: a newsletter that includes it is refused, and says which list', async () => {
    const blank = await smartList('Ottawa people', 'AND', '');
    const everyone = await addList(w, 'Everyone', []);
    const id = await addNewsletter(w, { includeLists: [blank, everyone] });
    await expect(send(id)).rejects.toThrow(/“Ottawa people”/);
    expect((await newsletterRow(w, id)).status).toBe('draft');
  });

  it('keeps leaving people out when a newsletter excludes it', async () => {
    const include = await smartList('Everyone', 'OR', 'ann', 'bob', 'cat');
    const exclude = await smartList('Not these', 'OR', 'ann', '');
    const id = await addNewsletter(w, { includeLists: [include], excludeLists: [exclude] });
    expect(await recipientsOf(w, id)).toEqual(['bob', 'cat']);

    const all = await smartList('Only a blank rule', 'AND', '');
    const nobody = await addNewsletter(w, { includeLists: [include], excludeLists: [all] });
    expect(await recipientsOf(w, nobody)).toEqual([]);
  });

  it('cannot be used by what reads its members now, such as turf cutting and automations', async () => {
    const blank = await smartList('Ottawa people', 'AND', 'ann', '');
    await expect(new ListsService().getCurrentMembers(w.auth, blank)).rejects.toThrow(/“Ottawa people”/);
  });

  it('changes nothing for a list whose rules are complete', async () => {
    const ann = await smartList('Ann', 'AND', 'ann');
    expect((await new ListsService().getCurrentMembers(w.auth, ann)).count).toBe(1);
    const id = await addNewsletter(w, { includeLists: [ann] });
    await expect(send(id)).resolves.toBeDefined();
  });
});
