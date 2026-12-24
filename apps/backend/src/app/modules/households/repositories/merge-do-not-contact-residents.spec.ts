import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import type { MergeWorkspace } from '../../../lib/test-utils/merge-workspace';
import { addRecord, removeMergeWorkspace, seedMergeWorkspace } from '../../../lib/test-utils/merge-workspace';
import { NewslettersRepo } from '../../newsletters/repositories/newsletters.repo';
import { HouseholdRepo } from './households.repo';

/**
 * "Do not contact" on a household covers everyone who lives there, and emails are decided by person.
 * The merge marks the people who come from the unmarked record (audit G7-1).
 */
describe('merge of a do-not-contact household with its duplicate', () => {
  // Untyped on purpose, like the fixtures in merge-workspace.ts.
  const db = BaseRepository.dbInstance as any;
  let w: MergeWorkspace;
  let marked: string;
  let unmarked: string;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    marked = await addRecord(w, 'households', {
      street1: 'Maple St',
      do_not_contact: true,
      do_not_contact_at: new Date('2026-12-01'),
      do_not_contact_by: 'Vera',
    });
    unmarked = await addRecord(w, 'households', { street1: 'Maple Street' });
    // The door result marks everybody who lived in the household it was recorded for.
    await addRecord(w, 'persons', {
      household_id: marked,
      first_name: 'Marked',
      email: `marked-${marked}@example.com`,
      do_not_contact: true,
    });
    await addRecord(w, 'persons', {
      household_id: unmarked,
      first_name: 'Other',
      email: `other-${marked}@example.com`,
    });
    const people = await db.selectFrom('persons').select(['id', 'email']).where('tenant_id', '=', w.tenantId).execute();
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    const tag = await db
      .insertInto('tags')
      .values({ tenant_id: w.tenantId, name: 'supporter', type: 'tag', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const person of people) {
      await db
        .insertInto('map_peoples_tags')
        .values({ tenant_id: w.tenantId, person_id: person.id, tag_id: tag.id, ...by })
        .execute();
      await db
        .insertInto('campaign_subscriptions')
        .values({
          tenant_id: w.tenantId,
          campaign_id: w.campaignId,
          person_id: person.id,
          email: person.email,
          status: 'subscribed',
          consent_source: 'import',
          consent_at: new Date(),
          ...by,
        })
        .execute();
    }
  });

  afterEach(async () => {
    for (const table of ['campaign_subscriptions', 'map_peoples_tags', 'tags']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  const merge = (target_id: string, source_id: string) =>
    new HouseholdRepo().mergeHouseholds({ tenant_id: w.tenantId, user_id: w.userId, target_id, source_id });

  const household = (id: string) =>
    db.selectFrom('households').select('do_not_contact').where('id', '=', id).executeTakeFirstOrThrow();

  /** First names of the people a newsletter to the tag "supporter" would be mailed to. */
  async function mailed(): Promise<string[]> {
    const rows = await new NewslettersRepo()
      .buildRecipientQuery(w.tenantId, {
        campaign_id: w.campaignId,
        include_list_ids: [],
        exclude_list_ids: [],
        include_tags: ['supporter'],
        exclude_tags: [],
        resend_of_id: null,
      })
      .select('persons.first_name')
      .execute();
    return rows.map((row: { first_name: string | null }) => String(row.first_name));
  }

  /** Everybody in the household, with their own mark. */
  const marks = async (household_id: string): Promise<Record<string, [boolean, string[] | null]>> => {
    const rows: { first_name: string; do_not_contact: boolean; do_not_contact_channels: string[] | null }[] = await db
      .selectFrom('persons')
      .select(['first_name', 'do_not_contact', 'do_not_contact_channels'])
      .where('household_id', '=', household_id)
      .orderBy('first_name')
      .execute();
    return Object.fromEntries(rows.map((r) => [r.first_name, [r.do_not_contact, r.do_not_contact_channels]]));
  };

  it('control: before the merge only the person of the unmarked household is mailed', async () => {
    expect(await mailed()).toEqual(['Other']);
  });

  it('control: the kept household has the mark after the merge', async () => {
    await merge(unmarked, marked);
    expect(await household(unmarked)).toEqual({ do_not_contact: true });
  });

  it('mails nobody when the marked household is merged into the unmarked one', async () => {
    await merge(unmarked, marked);
    expect(await mailed()).toEqual([]);
  });

  it('mails nobody when the unmarked household is merged into the marked one', async () => {
    await merge(marked, unmarked);
    expect(await mailed()).toEqual([]);
  });

  it.each([
    ['marked', 'unmarked'],
    ['unmarked', 'marked'],
  ])('leaves a person unmarked whose own mark staff removed, when the %s record is kept', async (kept) => {
    await addRecord(w, 'persons', { household_id: marked, first_name: 'Cleared' });
    const [target, source] = kept === 'marked' ? [marked, unmarked] : [unmarked, marked];

    await merge(target, source);

    expect(await marks(target)).toEqual({ Cleared: [false, null], Marked: [true, null], Other: [true, null] });
  });

  it('extends a refusal of email only to every channel, as an answer at the door does', async () => {
    await addRecord(w, 'persons', {
      household_id: unmarked,
      first_name: 'Email',
      do_not_contact: true,
      do_not_contact_channels: ['email'],
    });

    await merge(marked, unmarked);

    expect((await marks(marked))['Email']).toEqual([true, null]);
  });

  it('control: changes nobody when both records are marked, or neither is', async () => {
    const second = await addRecord(w, 'households', { street1: 'Maple', do_not_contact: true });
    await addRecord(w, 'persons', { household_id: second, first_name: 'Cleared' });
    await merge(marked, second);
    expect(await marks(marked)).toEqual({ Cleared: [false, null], Marked: [true, null] });

    const third = await addRecord(w, 'households', { street1: 'Maple' });
    await merge(third, unmarked);
    expect(await marks(third)).toEqual({ Other: [false, null] });
  });
});
