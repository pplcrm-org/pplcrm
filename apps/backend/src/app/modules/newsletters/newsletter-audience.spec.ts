import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { runWithTenant } from '../../lib/tenant-context';
import type { NewsletterWorkspace } from '../../lib/test-utils/newsletter-workspace';
import {
  addLabel,
  addList,
  addNewsletter,
  addSubscriber,
  addToList,
  newsletterRow,
  recipientsOf,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { ListsController } from '../lists/controller';
import { TagsController } from '../tags/controller';
import { NewslettersController } from './controller';
import { NewsletterPreflightService } from './preflight.service';

// The anti-abuse gate has its own spec. It needs a verified domain, which has nothing to do with who
// a newsletter goes to.
vi.mock('./send-guards', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertTenantMaySendNewsletter: vi.fn(() => Promise.resolve()),
}));

const db = BaseRepository.dbInstance as any;

/**
 * Who a newsletter goes to, after something else changed: a tag, an issue, a list or the newsletter it
 * repeats. Nobody who was excluded may receive it. Findings of the 2026-12-22 review.
 */
describe('the audience of a newsletter', () => {
  const newsletters = new NewslettersController();
  const tags = new TagsController();
  const lists = new ListsController();
  let w: NewsletterWorkspace;
  let anna: string;
  let ben: string;

  beforeEach(async () => {
    vi.spyOn(NewsletterPreflightService.prototype, 'assertNewsletterContentSendable').mockResolvedValue(undefined);
    w = await seedNewsletterWorkspace();
    anna = await addSubscriber(w, 'anna');
    ben = await addSubscriber(w, 'ben');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeNewsletterWorkspace(w);
  });

  const labelsLeft = async (): Promise<string[]> => {
    const rows: { name: string }[] = await db
      .selectFrom('tags')
      .select('name')
      .where('tenant_id', '=', w.tenantId)
      .orderBy('name')
      .execute();
    return rows.map((row) => row.name);
  };

  // Each rule on its own, with ben as the person nothing is wrong with. The organization-wide unsubscribe
  // is in campaigns/organization-unsubscribe.spec.ts.
  describe('leaves out', () => {
    let id: string;
    beforeEach(async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      id = await addNewsletter(w, { include: ['everyone'] });
      expect(await recipientsOf(w, id)).toEqual(['anna', 'ben']);
    });
    const changePerson = (values: object): Promise<unknown> =>
      db.updateTable('persons').set(values).where('id', '=', anna).execute();
    const changeSubscription = (values: object): Promise<unknown> =>
      db.updateTable('campaign_subscriptions').set(values).where('person_id', '=', anna).execute();
    const suppress = (tenant_id: string, reason: string): Promise<unknown> =>
      db.insertInto('email_suppressions').values({ tenant_id, email: 'anna@example.com', reason }).execute();

    it.each([
      ['for everything', null],
      ['for email', ['phone', 'email']],
    ])('a person who may not be contacted %s', async (_what, do_not_contact_channels) => {
      await changePerson({ do_not_contact: true, do_not_contact_channels });
      expect(await recipientsOf(w, id)).toEqual(['ben']);
    });

    it('control: but not a person who may not be phoned', async () => {
      await changePerson({ do_not_contact: true, do_not_contact_channels: ['phone'] });
      expect(await recipientsOf(w, id)).toEqual(['anna', 'ben']);
    });

    it.each(['hard_bounce', 'spam_complaint', 'invalid'])('an address that is suppressed (%s)', async (reason) => {
      await suppress(w.tenantId, reason);
      expect(await recipientsOf(w, id)).toEqual(['ben']);
    });

    it('control: but not an address that is suppressed in another workspace', async () => {
      const other = await seedNewsletterWorkspace();
      try {
        await suppress(other.tenantId, 'hard_bounce');
        expect(await recipientsOf(w, id)).toEqual(['anna', 'ben']);
      } finally {
        await removeNewsletterWorkspace(other);
      }
    });

    it.each(['unsubscribed', 'pending'])('a person whose subscription is %s', async (status) => {
      await changeSubscription({ status });
      expect(await recipientsOf(w, id)).toEqual(['ben']);
    });

    it('a person who subscribed to another campaign only', async () => {
      await changeSubscription({ campaign_id: w.otherCampaignId });
      expect(await recipientsOf(w, id)).toEqual(['ben']);
    });

    it('everybody, when no list and no tag was chosen', async () => {
      expect(await recipientsOf(w, await addNewsletter(w, {}))).toEqual([]);
      expect(await recipientsOf(w, await addNewsletter(w, { exclude: ['nobody'] }))).toEqual([]);
    });
  });

  // Two tabs, or "Send now" at the moment the schedule fires. Both read the draft before either claims it.
  it('two sends at the same moment queue one job, so nobody is mailed twice', async () => {
    await addLabel(w, 'everyone', [anna, ben]);
    const id = await addNewsletter(w, { include: ['everyone'] });
    let waiting = 0;
    let release = (): void => undefined;
    const bothHaveRead = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(NewsletterPreflightService.prototype.assertNewsletterContentSendable).mockImplementation(async () => {
      waiting += 1;
      if (waiting === 2) release();
      await bothHaveRead;
    });

    const results = await Promise.allSettled([
      newsletters.sendNewsletter(w.tenantId, id, w.userId),
      newsletters.sendNewsletter(w.tenantId, id, w.userId),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const queued: { payload: { type: string } }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    const jobs = queued.filter((job) => job.payload.type === 'send-newsletter');
    expect(jobs).toHaveLength(1);
  });

  // D5:1, C4:MAIL-3: only tags were renamed inside newsletters, although issues can be chosen too.
  describe('after an issue or a tag is renamed or merged', () => {
    it('an excluded issue keeps excluding its people after it is renamed', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      const issue = await addLabel(w, 'pipeline', [ben], 'issue');
      const id = await addNewsletter(w, { include: ['everyone'], exclude: ['pipeline'] });

      await tags.renameTag(issue, 'Pipelines', w.auth);

      expect(await recipientsOf(w, id)).toEqual(['anna']);
    });

    it('an excluded issue keeps excluding its people after it is merged into another', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      const issue = await addLabel(w, 'pipeline', [ben], 'issue');
      const energy = await addLabel(w, 'energy', [], 'issue');
      const id = await addNewsletter(w, { include: ['everyone'], exclude: ['pipeline'] });

      await tags.mergeTags(issue, energy, w.auth);

      expect(await recipientsOf(w, id)).toEqual(['anna']);
    });

    it('control: an excluded tag keeps excluding its people after it is renamed', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      const tag = await addLabel(w, 'left', [ben]);
      const id = await addNewsletter(w, { include: ['everyone'], exclude: ['left'] });

      await tags.renameTag(tag, 'gone', w.auth);

      expect(await recipientsOf(w, id)).toEqual(['anna']);
    });

    it.each(['tag', 'issue'] as const)(
      'an excluded name that is a tag and an issue keeps excluding both after the %s is renamed',
      async (renamed) => {
        await addSubscriber(w, 'cleo').then((cleo) => addLabel(w, 'everyone', [anna, ben, cleo]));
        const ids = {
          tag: await addLabel(w, 'housing', [anna]),
          issue: await addLabel(w, 'housing', [ben], 'issue'),
        };
        const id = await addNewsletter(w, { include: ['everyone'], exclude: ['housing'] });
        expect(await recipientsOf(w, id)).toEqual(['cleo']);

        await tags.renameTag(ids[renamed], 'homes', w.auth);

        expect(await recipientsOf(w, id)).toEqual(['cleo']);
      },
    );

    it('an included issue renamed to the name of a tag does not bring in the people with the tag', async () => {
      const issue = await addLabel(w, 'housing', [anna], 'issue');
      await addLabel(w, 'homes', [ben]);
      const id = await addNewsletter(w, { include: ['housing'] });

      await tags.renameTag(issue, 'homes', w.auth);

      expect(await recipientsOf(w, id)).not.toContain('ben');
    });
  });

  // C4:MAIL-4: a newsletter stores names without a type, so it reached both groups.
  describe('when a tag and an issue have the same name', () => {
    beforeEach(async () => {
      await addLabel(w, 'housing', [anna]);
      await addLabel(w, 'housing', [ben], 'issue');
    });

    it('including the name reaches the people with the tag only', async () => {
      expect(await recipientsOf(w, await addNewsletter(w, { include: ['housing'] }))).toEqual(['anna']);
    });

    it('control: excluding the name leaves out the people of both', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      const id = await addNewsletter(w, { include: ['everyone'], exclude: ['housing'] });
      expect(await recipientsOf(w, id)).toEqual([]);
    });

    it('control: an issue whose name no tag has can be included', async () => {
      await addLabel(w, 'transit', [ben], 'issue');
      expect(await recipientsOf(w, await addNewsletter(w, { include: ['transit'] }))).toEqual(['ben']);
    });
  });

  // D5:9: the deletion left the name in the newsletter, where it matched nobody.
  describe('deleting a tag or an issue', () => {
    it.each(['tag', 'issue'] as const)(
      'is refused for an excluded %s, and the message names the newsletter',
      async (type) => {
        await addLabel(w, 'everyone', [anna, ben]);
        const excluded = await addLabel(w, 'pipeline', [ben], type);
        const id = await addNewsletter(w, {
          name: 'May update',
          status: 'scheduled',
          include: ['everyone'],
          exclude: ['pipeline'],
        });

        await expect(tags.deleteMany(w.tenantId, [excluded])).rejects.toThrow(/“pipeline”.*“May update”/);
        await expect(tags.delete(w.tenantId, excluded, w.userId)).rejects.toThrow(/“May update”/);

        expect(await recipientsOf(w, id)).toEqual(['anna']);
      },
    );

    it('is refused for an included tag when the name would then mean an issue', async () => {
      const tag = await addLabel(w, 'housing', [anna]);
      await addLabel(w, 'housing', [ben], 'issue');
      const id = await addNewsletter(w, { include: ['housing'] });

      await expect(tags.delete(w.tenantId, tag)).rejects.toThrow(/An issue has the same name/);

      expect(await recipientsOf(w, id)).toEqual(['anna']);
    });

    it('does not name a newsletter of a campaign the user may not open', async () => {
      const excluded = await addLabel(w, 'pipeline', [ben]);
      await addNewsletter(w, { name: 'Secret plan', campaignId: w.otherCampaignId, exclude: ['pipeline'] });

      const refusal = await runWithTenant(
        w.tenantId,
        () => tags.deleteMany(w.tenantId, [excluded]),
        w.campaignId,
      ).catch((err: unknown) => String(err));

      expect(refusal).toContain('a newsletter in another campaign');
      expect(refusal).not.toContain('Secret plan');
    });

    it('control: is allowed when only a sent newsletter excludes it, or an unsent one includes it', async () => {
      const excluded = await addLabel(w, 'pipeline', [ben]);
      const included = await addLabel(w, 'donor', [anna]);
      await addNewsletter(w, { status: 'sent', include: ['donor'], exclude: ['pipeline'] });
      await addNewsletter(w, { include: ['donor'] });

      await tags.deleteMany(w.tenantId, [excluded, included]);

      expect(await labelsLeft()).toEqual([]);
    });

    // Audit G7-2: the smart list is worked out again at the send, and is empty without the tag.
    describe('that a smart list looks for', () => {
      type Rule = { field: string; op: string; value: string };
      let listsMade = 0;

      /** A smart list with one rule inside a nested group, and its members as of now. */
      async function smartList(rule: Rule, memberIds: string[] = []): Promise<string> {
        const id = await addList(w, `Press ${++listsMade}`, memberIds);
        const nested = {
          kind: 'group',
          id: 'nested',
          conjunction: 'OR',
          rules: [{ kind: 'rule', id: 'r1', ...rule }],
        };
        const definition = {
          advancedFilterModel: { kind: 'group', id: 'root', conjunction: 'AND', rules: [nested] },
        };
        await db
          .updateTable('lists')
          .set({ is_dynamic: true, definition: JSON.stringify(definition) })
          .where('id', '=', id)
          .execute();
        return id;
      }

      it.each([
        ['tag', { field: 'tags', op: 'equals', value: 'journalist' }],
        ['tag', { field: 'tag', op: 'eq', value: 'Journalist' }],
        ['issue', { field: 'issues', op: 'contains', value: 'journalist' }],
        ['tag', { field: 'tags', op: 'contains', value: 'Journ' }],
        ['tag', { field: 'tags', op: 'startsWith', value: 'jour' }],
        ['tag', { field: 'tags', op: 'endsWith', value: 'list' }],
        ['tag', { field: 'tags', op: 'equals', value: 'j*nal*t' }],
      ] as const)('is refused for a %s while an unsent newsletter excludes the list (%o)', async (type, rule) => {
        const label = await addLabel(w, 'journalist', [ben], type);
        const everyone = await addList(w, 'Everyone', [anna, ben]);
        const press = await smartList(rule, [ben]);
        const id = await addNewsletter(w, {
          name: 'May update',
          status: 'scheduled',
          includeLists: [everyone],
          excludeLists: [press],
        });

        await expect(tags.deleteMany(w.tenantId, [label])).rejects.toThrow(/“journalist”.*“May update”.*smart list/);
        await expect(tags.delete(w.tenantId, label, w.userId)).rejects.toThrow(/“May update”/);

        await newsletters.refreshTargetLists(w.tenantId, await newsletterRow(w, id), w.userId);
        expect(await recipientsOf(w, id)).toEqual(['anna']);
      });

      it('is refused for a newsletter that has no tags and issues of its own', async () => {
        const label = await addLabel(w, 'journalist', [ben]);
        const press = await smartList({ field: 'tags', op: 'equals', value: 'journalist' }, [ben]);
        const id = await addNewsletter(w, { excludeLists: [press] });
        await db.updateTable('newsletters').set({ segments: null }).where('id', '=', id).execute();

        await expect(tags.deleteMany(w.tenantId, [label])).rejects.toThrow(/smart list/);
      });

      it('control: is allowed when the newsletter was sent, includes the list, or the rule is about another name', async () => {
        const label = await addLabel(w, 'journalist', [ben]);
        const press = await smartList({ field: 'tags', op: 'equals', value: 'journalist' }, [ben]);
        const issues = await smartList({ field: 'issues', op: 'equals', value: 'journalist' });
        const other = await smartList({ field: 'tags', op: 'equals', value: 'journalists' });
        const parts = [
          await smartList({ field: 'tags', op: 'equals', value: 'journal' }),
          await smartList({ field: 'tags', op: 'startsWith', value: 'list' }),
          await smartList({ field: 'tags', op: 'endsWith', value: 'jour' }),
          await smartList({ field: 'tags', op: 'contains', value: 'list*jour' }),
          await smartList({ field: 'tags', op: 'notContains', value: 'journ' }),
        ];
        await addNewsletter(w, { status: 'sent', excludeLists: [press] });
        await addNewsletter(w, { includeLists: [press], excludeLists: [issues, other, ...parts] });

        await tags.deleteMany(w.tenantId, [label]);

        expect(await labelsLeft()).toEqual([]);
      });

      // "Has one not equal to journalist" finds people with some other tag, and the deletion takes no other
      // tag away. So the same people are found afterwards, whether the newsletter includes or excludes them.
      it.each(['notEquals', 'notContains'])('control: a rule with %s finds the same people afterwards', async (op) => {
        const label = await addLabel(w, 'journalist', [anna, ben]);
        await addLabel(w, 'donor', [anna]);
        const list = await smartList({ field: 'tags', op, value: 'journalist' });
        const everyone = await addList(w, 'Everyone', [anna, ben]);
        const included = await addNewsletter(w, { includeLists: [list] });
        const excluded = await addNewsletter(w, { includeLists: [everyone], excludeLists: [list] });
        const audiences = async (): Promise<string[][]> => {
          await newsletters.refreshTargetLists(w.tenantId, await newsletterRow(w, included), w.userId);
          return [await recipientsOf(w, included), await recipientsOf(w, excluded)];
        };
        const before = await audiences();
        expect(before).toEqual([['anna'], ['ben']]);

        await tags.deleteMany(w.tenantId, [label]);

        expect(await audiences()).toEqual(before);
      });
    });
  });

  // D2:3: the deletion took the exclusion away, and a scheduled newsletter then reached the people.
  describe('deleting a list', () => {
    it('is refused while an unsent newsletter excludes it, and the message names the newsletter', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, {
        name: 'May update',
        status: 'scheduled',
        includeLists: [all],
        excludeLists: [doNotMail],
      });

      await expect(lists.delete(w.tenantId, doNotMail, w.userId)).rejects.toThrow(/“Do not mail”.*“May update”/);
      await expect(lists.deleteMany(w.tenantId, [all, doNotMail])).rejects.toThrow(/“May update”/);

      expect(await recipientsOf(w, id)).toEqual(['anna']);
    });

    // Item 317 of the browser test: the question before the deletion promised what was then refused.
    it('is announced as refused, in the same words, before the page asks', async () => {
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, { name: 'May update', excludeLists: [doNotMail] });
      const auth = { tenant_id: w.tenantId, user_id: w.userId } as IAuthKeyPayload;
      const used = async () => (await lists.getConsumers(auth, doNotMail)).delete_refusal;

      const announced = await used();
      expect(announced).toContain('“May update”');
      await expect(lists.delete(w.tenantId, doNotMail, w.userId)).rejects.toThrow(announced ?? '');

      await db
        .updateTable('newsletters')
        .set({ status: 'sent' })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', id)
        .execute();
      expect(await used()).toBeNull();
    });

    it('control: is allowed when a sent newsletter excludes it, or an unsent one includes it', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      await addNewsletter(w, { status: 'sent', includeLists: [all], excludeLists: [doNotMail] });
      await addNewsletter(w, { includeLists: [all] });

      await lists.deleteMany(w.tenantId, [all, doNotMail]);

      const left = await db.selectFrom('lists').select('id').where('tenant_id', '=', w.tenantId).execute();
      expect(left).toEqual([]);
    });
  });

  // C4:MAIL-2: the recipient query reads people lists only, so excluding a list of households did nothing.
  describe('lists of households', () => {
    let all: string;
    let elmStreet: string;

    beforeEach(async () => {
      all = await addList(w, 'All', [anna, ben]);
      elmStreet = await addList(w, 'Elm Street', [], 'households');
      await db
        .insertInto('map_lists_households')
        .values({
          tenant_id: w.tenantId,
          list_id: elmStreet,
          household_id: w.householdId,
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
    });

    const audienceOf = (include: string[], exclude: string[]) => ({
      target_lists: JSON.stringify({ include, exclude }),
      updatedby_id: w.userId,
    });

    it.each(['include', 'exclude'] as const)('are refused in a new newsletter (%s)', async (mode) => {
      const chosen = mode === 'include' ? audienceOf([elmStreet], []) : audienceOf([all], [elmStreet]);

      const created = newsletters.add({
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        name: 'May update',
        createdby_id: w.userId,
        ...chosen,
      } as never);

      await expect(created).rejects.toThrow(/“Elm Street” is a list of households/);
      const stored = await db.selectFrom('newsletters').select('id').where('tenant_id', '=', w.tenantId).execute();
      expect(stored).toEqual([]);
    });

    it('are refused in a change, which then saves nothing', async () => {
      const id = await addNewsletter(w, { includeLists: [all] });

      const saved = newsletters.update({
        tenant_id: w.tenantId,
        id,
        row: { subject: 'Changed', ...audienceOf([all], [elmStreet]) } as never,
      });

      await expect(saved).rejects.toThrow(/“Elm Street” is a list of households/);
      expect((await newsletterRow(w, id)).subject).toBe('Hello');
    });

    it('stop the send of a newsletter saved with one earlier', async () => {
      const id = await addNewsletter(w, { includeLists: [all], excludeLists: [elmStreet] });

      await expect(newsletters.sendNewsletter(w.tenantId, id, w.userId)).rejects.toThrow(
        /“Elm Street” is a list of households/,
      );
      expect((await newsletterRow(w, id)).status).toBe('draft');
    });

    it('control: people lists are accepted', async () => {
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, {});

      await newsletters.update({ tenant_id: w.tenantId, id, row: audienceOf([all], [doNotMail]) as never });

      expect(await recipientsOf(w, id)).toEqual(['anna']);
    });
  });

  // D5:1, D5:9 and D2:3, for a newsletter that lost its exclusion before renames and deletions took care
  // of it, or that was saved from a tab opened before a rename.
  describe('sending a newsletter whose exclusion no longer exists', () => {
    const send = (id: string): Promise<unknown> => newsletters.sendNewsletter(w.tenantId, id, w.userId);

    it('is refused for a tag that was renamed while a tab still held the old name', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      const left = await addLabel(w, 'left', [ben]);
      const id = await addNewsletter(w, { include: ['everyone'], exclude: ['left'] });
      await tags.renameTag(left, 'gone', w.auth);
      await newsletters.update({
        tenant_id: w.tenantId,
        id,
        row: {
          segments: JSON.stringify({ include: ['everyone'], exclude: ['left'] }),
          updatedby_id: w.userId,
        } as never,
      });

      await expect(send(id)).rejects.toThrow(/no longer exists: “left”/);
      expect((await newsletterRow(w, id)).status).toBe('draft');
    });

    it('is refused for a list that was deleted', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, { includeLists: [all], excludeLists: [doNotMail] });
      await db.deleteFrom('lists').where('tenant_id', '=', w.tenantId).where('id', '=', doNotMail).execute();

      await expect(send(id)).rejects.toThrow(/no longer exists: a deleted list/);
      expect((await newsletterRow(w, id)).status).toBe('draft');
    });

    it('control: is allowed when the tag, the issue and the list exist', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      await addLabel(w, 'left', [ben]);
      await addLabel(w, 'transit', [], 'issue');
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, {
        include: ['everyone'],
        exclude: ['left', 'transit'],
        excludeLists: [doNotMail],
      });

      await send(id);

      expect((await newsletterRow(w, id)).status).toBe('queuing');
    });
  });

  // D2:8: a resend was built from the lists as they are now, not from who got the original.
  describe('a resend to non-openers', () => {
    const received = async (newsletterId: string, names: string[]): Promise<void> => {
      for (const name of names) {
        await db
          .insertInto('newsletter_recipients')
          .values({ tenant_id: w.tenantId, newsletter_id: newsletterId, email: `${name}@example.com` })
          .execute();
      }
    };
    const event = (newsletterId: string, name: string, event_type: string) =>
      db
        .insertInto('newsletter_events')
        .values({
          tenant_id: w.tenantId,
          newsletter_id: newsletterId,
          email: `${name}@example.com`,
          event_type,
          sg_event_id: `sg-${newsletterId}-${name}-${event_type}`,
          timestamp: new Date(),
        })
        .execute();
    const resend = (id: string): Promise<{ id: string }> =>
      newsletters.resendToNonOpeners(w.tenantId, id, 'Did you see this?', w.userId);

    it('reaches nobody who did not get the original', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, {
        status: 'sent',
        deliveredCount: 1,
        includeLists: [all],
        excludeLists: [doNotMail],
      });
      await received(id, ['anna']);
      await lists.delete(w.tenantId, doNotMail, w.userId);
      await addToList(w, all, [await addSubscriber(w, 'joined-later')]);

      const copy = await resend(id);

      expect(await recipientsOf(w, copy.id)).toEqual(['anna']);
    });

    it('is allowed when a tag that the original excludes was deleted since', async () => {
      await addLabel(w, 'everyone', [anna, ben]);
      const left = await addLabel(w, 'left', [ben]);
      const id = await addNewsletter(w, {
        status: 'sent',
        deliveredCount: 1,
        include: ['everyone'],
        exclude: ['left'],
      });
      await received(id, ['anna']);
      await tags.delete(w.tenantId, left, w.userId);

      expect(await recipientsOf(w, (await resend(id)).id)).toEqual(['anna']);
    });

    it('reaches people known from delivery events only, but not those whose mail was dropped', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const id = await addNewsletter(w, { status: 'sent', deliveredCount: 2, includeLists: [all] });
      await event(id, 'anna', 'delivered');
      await event(id, 'ben', 'dropped');

      expect(await recipientsOf(w, (await resend(id)).id)).toEqual(['anna']);
    });

    it('control: leaves out the people who opened the original', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const id = await addNewsletter(w, { status: 'sent', deliveredCount: 2, includeLists: [all] });
      await received(id, ['anna', 'ben']);
      await event(id, 'ben', 'open');

      expect(await recipientsOf(w, (await resend(id)).id)).toEqual(['anna']);
    });

    it('is refused when it is no longer known who got the original', async () => {
      const all = await addList(w, 'All', [anna, ben]);
      const id = await addNewsletter(w, { status: 'sent', deliveredCount: 2, includeLists: [all] });

      await expect(resend(id)).rejects.toThrow(/no longer have the full list of who received this newsletter/);
    });

    it('says that everyone opened it when that is the reason', async () => {
      const all = await addList(w, 'All', [anna]);
      const id = await addNewsletter(w, { status: 'sent', deliveredCount: 1, includeLists: [all] });
      await received(id, ['anna']);
      await event(id, 'anna', 'open');

      await expect(resend(id)).rejects.toThrow(/Everyone who received this newsletter opened or clicked it/);
    });

    // C4:MAIL-2, for a newsletter that went out before such lists were refused.
    it('leaves out an included list of households, which reached nobody', async () => {
      const all = await addList(w, 'All', [anna]);
      const elmStreet = await addList(w, 'Elm Street', [], 'households');
      const id = await addNewsletter(w, { status: 'sent', deliveredCount: 1, includeLists: [all, elmStreet] });
      await received(id, ['anna']);

      expect(await recipientsOf(w, (await resend(id)).id)).toEqual(['anna']);
    });

    it('is refused when the original excludes a list of households, which kept nobody out', async () => {
      const all = await addList(w, 'All', [anna]);
      const elmStreet = await addList(w, 'Elm Street', [], 'households');
      const id = await addNewsletter(w, {
        status: 'sent',
        deliveredCount: 1,
        includeLists: [all],
        excludeLists: [elmStreet],
      });
      await received(id, ['anna']);

      await expect(resend(id)).rejects.toThrow(/excludes “Elm Street”, a list of households/);
    });
  });

  // C4:MAIL-1, F6:OUT-16 (plan item 53): the page sent back a parsed audience where the server expects text, and left
  // out the sender, so Duplicate failed for every newsletter with an audience.
  describe('duplicating a newsletter', () => {
    const duplicate = (id: string): Promise<{ id: string; name: string }> =>
      newsletters.duplicate(w.tenantId, id, w.userId);
    const newsletterCount = async (): Promise<number> =>
      (await db.selectFrom('newsletters').select('id').where('tenant_id', '=', w.tenantId).execute()).length;

    it('keeps the audience, the exclusions and the sender, and starts as an unsent draft', async () => {
      const cleo = await addSubscriber(w, 'cleo');
      const dina = await addSubscriber(w, 'dina');
      const all = await addList(w, 'All', [anna, ben]);
      const doNotMail = await addList(w, 'Do not mail', [ben]);
      await addLabel(w, 'member', [cleo, dina]);
      await addLabel(w, 'left', [dina]);
      const id = await addNewsletter(w, {
        campaignId: w.campaignId,
        status: 'sent',
        sendDate: new Date('2026-05-01T12:00:00Z'),
        deliveredCount: 2,
        includeLists: [all],
        excludeLists: [doNotMail],
        include: ['member'],
        exclude: ['left'],
      });
      await db
        .updateTable('newsletters')
        .set({ from_name: 'Anna for Ward 7', from_email: 'anna@ward7.example', preview_text: 'Inside: dates' })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', id)
        .execute();

      const copy = await duplicate(id);

      expect(copy.name).toBe('Spring news (copy)');
      expect(await newsletterRow(w, copy.id)).toMatchObject({
        name: 'Spring news (copy)',
        status: 'draft',
        send_date: null,
        delivered_count: 0,
        campaign_id: w.campaignId,
        subject: 'Hello',
        preview_text: 'Inside: dates',
        html_content: '<p>Hello</p>',
        from_name: 'Anna for Ward 7',
        from_email: 'anna@ward7.example',
        target_lists: { include: [all], exclude: [doNotMail] },
        segments: { include: ['member'], exclude: ['left'] },
      });
      expect(await recipientsOf(w, copy.id)).toEqual(['anna', 'cleo']);
    });

    it('keeps the campaign of the newsletter', async () => {
      const id = await addNewsletter(w, { campaignId: w.otherCampaignId });

      expect((await newsletterRow(w, (await duplicate(id)).id)).campaign_id).toBe(w.otherCampaignId);
    });

    it.each(['tag', 'list'] as const)('is refused when a %s it excludes was deleted since', async (kind) => {
      await addLabel(w, 'everyone', [anna, ben]);
      const tag = await addLabel(w, 'left', [ben]);
      const list = await addList(w, 'Do not mail', [ben]);
      const id = await addNewsletter(w, {
        status: 'sent',
        include: ['everyone'],
        exclude: ['left'],
        excludeLists: [list],
      });
      if (kind === 'tag') await tags.delete(w.tenantId, tag, w.userId);
      else await lists.delete(w.tenantId, list, w.userId);

      await expect(duplicate(id)).rejects.toThrow(
        kind === 'tag'
          ? /cannot be duplicated.*no longer exists: “left”/
          : /cannot be duplicated.*no longer exists: a deleted list/,
      );
      expect(await newsletterCount()).toBe(1);
    });

    it('is refused when it excludes a list of households, which kept nobody out', async () => {
      const all = await addList(w, 'All', [anna]);
      const elmStreet = await addList(w, 'Elm Street', [], 'households');
      const id = await addNewsletter(w, { status: 'sent', includeLists: [all], excludeLists: [elmStreet] });

      await expect(duplicate(id)).rejects.toThrow(/excludes “Elm Street”, a list of households/);
      expect(await newsletterCount()).toBe(1);
    });

    it('leaves out an included list that was deleted or holds households: neither reaches anybody', async () => {
      const all = await addList(w, 'All', [anna]);
      const old = await addList(w, 'Old', [ben]);
      const elmStreet = await addList(w, 'Elm Street', [], 'households');
      const id = await addNewsletter(w, { status: 'sent', includeLists: [all, old, elmStreet] });
      await lists.delete(w.tenantId, old, w.userId);

      const copy = await duplicate(id);

      expect((await newsletterRow(w, copy.id)).target_lists).toEqual({ include: [all], exclude: [] });
      expect(await recipientsOf(w, copy.id)).toEqual(['anna']);
    });

    // The people who opened the original are left out of a resend. A copy would no longer leave them out.
    it('is refused for a resend to people who did not open the original', async () => {
      const original = await addNewsletter(w, { status: 'sent' });
      const id = await addNewsletter(w, { name: 'Spring news (resend)', status: 'sent', resendOf: original });

      await expect(duplicate(id)).rejects.toThrow(/duplicate the original newsletter/i);
      expect(await newsletterCount()).toBe(2);
    });

    it('is refused for a newsletter of another workspace', async () => {
      const other = await seedNewsletterWorkspace();
      try {
        const id = await addNewsletter(other, {});
        await expect(duplicate(id)).rejects.toThrow('We couldn’t find that newsletter. It may have been deleted.');
      } finally {
        await removeNewsletterWorkspace(other);
      }
    });
  });

  // D2:14: without the original, the resend no longer knows who opened it.
  describe('deleting a newsletter that has a resend', () => {
    let original: string;
    let all: string;

    beforeEach(async () => {
      all = await addList(w, 'All', [anna, ben]);
      original = await addNewsletter(w, { status: 'sent', deliveredCount: 2, includeLists: [all] });
    });

    it('is refused while the resend is not sent, and the message names the resend', async () => {
      await addNewsletter(w, { name: 'May update (resend)', resendOf: original, includeLists: [all] });

      await expect(newsletters.delete(w.tenantId, original, w.userId)).rejects.toThrow(/“May update \(resend\)”/);
      await expect(newsletters.deleteMany(w.tenantId, [original])).rejects.toThrow(/“May update \(resend\)”/);

      expect(await newsletterRow(w, original)).toBeDefined();
    });

    it('control: is allowed together with the resend', async () => {
      const copy = await addNewsletter(w, { resendOf: original, includeLists: [all] });

      expect(await newsletters.deleteMany(w.tenantId, [original, copy])).toBe(true);
      expect(await newsletterRow(w, original)).toBeUndefined();
    });

    it('control: is allowed after the resend was sent', async () => {
      await addNewsletter(w, { status: 'sent', resendOf: original, includeLists: [all] });

      await newsletters.delete(w.tenantId, original, w.userId);

      expect(await newsletterRow(w, original)).toBeUndefined();
    });
  });
});
