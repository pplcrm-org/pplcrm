import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import type { NewsletterWorkspace } from '../../lib/test-utils/newsletter-workspace';
import {
  addList,
  addNewsletter,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { ListsController } from '../lists/controller';
import { NewslettersController } from './controller';
import {
  duplicateExcludesHouseholdsMessage,
  duplicateLostExclusionsMessage,
  lostExclusionsMessage,
  notPeopleListsMessage,
  unfinishedListsMessage,
} from './target-lists';

/** A message on screen shows three lines. On a phone (390 pixels) that is about this many characters. */
const READABLE_ON_A_PHONE = 125;
const LONG_NAME = 'Everyone who asked us never to write to them again since 2019';
const OTHER = 'Another name that is much longer than most names are';

const UNFINISHED = {
  advancedFilterModel: {
    kind: 'group',
    id: 'all',
    conjunction: 'AND',
    rules: [{ kind: 'rule', id: '1', field: 'first_name', op: 'contains', value: '' }],
  },
};

const readable = (message: string): string => message.slice(0, READABLE_ON_A_PHONE);
const refusalOf = (action: Promise<unknown>): Promise<string> =>
  action.then(
    () => 'not refused',
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );

// Item 316 of the browser test: the messages ended before they said what to do.
describe('what to do about a refused newsletter is readable on a phone', () => {
  it.each([
    ['a lost exclusion', lostExclusionsMessage([LONG_NAME, OTHER], 2), 'choose again who to exclude.'],
    ['a copy with a lost exclusion', duplicateLostExclusionsMessage([LONG_NAME, OTHER], 2), 'choose who to exclude.'],
    ['a copy that excludes households', duplicateExcludesHouseholdsMessage([LONG_NAME, OTHER]), 'a list of people.'],
    ['one list of households', notPeopleListsMessage([LONG_NAME]), 'Remove it from the audience'],
    ['two lists of households', notPeopleListsMessage([LONG_NAME, OTHER]), 'Remove them from the audience'],
    ['one unfinished list', unfinishedListsMessage([LONG_NAME]), 'Make a new list with complete rules'],
    ['two unfinished lists', unfinishedListsMessage([LONG_NAME, OTHER]), 'Make new lists with complete rules'],
  ])('for %s', (_what, message, advice) => {
    expect(readable(message)).toContain(advice);
  });

  describe('when a smart list has a rule without a value', () => {
    let w: NewsletterWorkspace;

    beforeEach(async () => {
      w = await seedNewsletterWorkspace();
    });

    afterEach(async () => {
      await removeNewsletterWorkspace(w);
    });

    it('and an outing, an import or an automation reads it', async () => {
      const list = await addList(w, LONG_NAME);
      await BaseRepository.dbInstance
        .updateTable('lists')
        // Refreshed just now: reading a stale smart list starts a refresh that nothing here waits for,
        // and its activity row could arrive while the workspace is being removed.
        .set({ is_dynamic: true, definition: JSON.stringify(UNFINISHED), last_refreshed_at: new Date() })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', list)
        .execute();
      const auth = { tenant_id: w.tenantId, user_id: w.userId } as IAuthKeyPayload;

      const message = await refusalOf(new ListsController().getCurrentMembers(auth, list));

      expect(readable(message)).toContain('Make a new list with complete rules');
    });
  });

  describe('when a deletion is refused', () => {
    let w: NewsletterWorkspace;

    beforeEach(async () => {
      w = await seedNewsletterWorkspace();
    });

    afterEach(async () => {
      await removeNewsletterWorkspace(w);
    });

    it.each([1, 3])('of a list that %i newsletters exclude', async (count) => {
      const list = await addList(w, LONG_NAME);
      for (let i = 0; i < count; i++) await addNewsletter(w, { name: `${i} ${OTHER}`, excludeLists: [list] });

      const message = await refusalOf(new ListsController().delete(w.tenantId, list, w.userId));

      expect(readable(message)).toMatch(
        /^To delete “Everyone who.*change who gets newsletter “\d Another.*until .* sent\./,
      );
      if (count > 1) expect(message).toContain('and 2 more');
    });

    it('of a newsletter whose resend is not sent', async () => {
      const original = await addNewsletter(w, { status: 'sent' });
      await addNewsletter(w, { name: LONG_NAME, resendOf: original });

      const message = await refusalOf(new NewslettersController().delete(w.tenantId, original, w.userId));

      expect(readable(message)).toMatch(/Send or delete its resend “Everyone who.*” first/);
    });
  });
});
