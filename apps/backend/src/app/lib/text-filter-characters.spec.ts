import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAllOptions, type getAllOptionsType } from '../../../../../libs/common/src';
import { ListsRepo } from '../modules/lists/repositories/lists.repo';
import { PersonsRepo } from '../modules/persons/repositories/persons.repo';
import { TagsRepo } from '../modules/tags/repositories/tags.repo';
import type { NewsletterWorkspace } from '../modules/newsletters/test-utils/newsletter-workspace';
import {
  addLabel,
  addList,
  addSubscriber,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../modules/newsletters/test-utils/newsletter-workspace';

/**
 * S5:SUSPECTED-2. `_`, `%` and `\` have a meaning in a SQL LIKE pattern. Typed into a search box, a column
 * filter or a list rule they must stand for themselves. Only `*` stands for any text.
 */
describe('characters typed into a text filter', () => {
  const NAMES = ['a_b', 'axb', '50% off', '500 off', 'c\\d', 'cd', 'ends\\'];
  const persons = new PersonsRepo();
  let w: NewsletterWorkspace;

  beforeAll(async () => {
    w = await seedNewsletterWorkspace();
    for (const name of NAMES) await addSubscriber(w, name);
  });
  afterAll(() => removeNewsletterWorkspace(w));

  type Options = NonNullable<Parameters<PersonsRepo['getAllWithAddress']>[0]['options']> &
    Pick<NonNullable<getAllOptionsType>, 'advancedFilterModel'>;
  async function names(options: Options): Promise<unknown[]> {
    const { rows } = await persons.getAllWithAddress({ tenant_id: w.tenantId, options });
    return rows.map((row) => row['first_name']).sort();
  }
  const rule = (op: string, value: string): Options => {
    const rules = [{ kind: 'rule', id: 'r', field: 'first_name', op, value }];
    const group = { kind: 'group', id: 'root', conjunction: 'AND', rules };
    return { advancedFilterModel: getAllOptions.parse({ advancedFilterModel: group })?.advancedFilterModel };
  };

  // The "name" column is computed from two others, and takes the other of the two filter functions.
  const filters: [string, (op: string, value: string) => Options][] = [
    ['a column filter', (op, value) => ({ filterModel: { first_name: { op, value } } })],
    ['a filter on a computed column', (op, value) => ({ filterModel: { name: { op, value } } })],
    ['a list rule', rule],
  ];

  describe.each(filters)('%s', (_name, filter) => {
    it.each([
      ['contains', '_', ['a_b']],
      ['equals', 'A_B', ['a_b']],
      ['startsWith', 'a_', ['a_b']],
      ['endsWith', '_b', ['a_b']],
      ['notEquals', 'a_b', ['50% off', '500 off', 'axb', 'c\\d', 'cd', 'ends\\']],
      ['notContains', '_', ['50% off', '500 off', 'axb', 'c\\d', 'cd', 'ends\\']],
      ['contains', '50%', ['50% off']],
      ['equals', '%', []],
      ['contains', '\\', ['c\\d', 'ends\\']],
      ['equals', 'c\\d', ['c\\d']],
      ['equals', 'ends\\', ['ends\\']],
    ])('%s %s', async (op, value, expected) => {
      expect(await names(filter(op, value))).toEqual(expected);
    });

    it.each([
      ['equals', 'a*b', ['a_b', 'axb']],
      ['contains', '5*off', ['50% off', '500 off']],
      ['equals', '*_*', ['a_b']],
      ['equals', '*\\*', ['c\\d', 'ends\\']],
    ])('keeps * as any text: %s %s', async (op, value, expected) => {
      expect(await names(filter(op, value))).toEqual(expected);
    });
  });

  it('the search box', async () => {
    expect(await names({ searchStr: 'a_b' })).toEqual(['a_b']);
    expect(await names({ searchStr: '50%' })).toEqual(['50% off']);
    expect(await names({ searchStr: 'c\\d' })).toEqual(['c\\d']);
    expect(await names({ searchStr: 'a*b' })).toEqual(expect.arrayContaining(['a_b', 'axb']));
  });

  it('the tag suggestions', async () => {
    for (const name of ['door_1', 'doorx1']) await addLabel(w, name);
    const find = async (name: string): Promise<unknown[]> =>
      (await new TagsRepo().findByNameAndType({ tenant_id: w.tenantId, name, type: 'tag' })).map((tag) => tag.name);
    expect(await find('door_')).toEqual(['door_1']);
    const byColumn = await new TagsRepo().find({ tenant_id: w.tenantId, key: 'door_', column: 'name' });
    expect(byColumn).toMatchObject([{ name: 'door_1' }]);
  });

  it('the name filter of the lists page', async () => {
    for (const name of ['Ward_4', 'Ward 4']) await addList(w, name);
    const { rows } = await new ListsRepo().getAllWithCounts({
      tenant_id: w.tenantId,
      options: { filterModel: { name: { value: 'd_4' } } },
    });
    expect(rows.map((list) => list.name)).toEqual(['Ward_4']);
  });
});
