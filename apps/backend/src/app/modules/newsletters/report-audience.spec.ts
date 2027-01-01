import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addList,
  addNewsletter,
  addSubscriber,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
  type NewsletterWorkspace,
} from '../../lib/test-utils/newsletter-workspace';
import { NewslettersController } from './controller';

/** What the report of a sent newsletter says about the lists it went to, and the list of people who clicked. */
describe('the report of a newsletter', () => {
  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const newsletters = new NewslettersController();
  let w: NewsletterWorkspace;
  let other: NewsletterWorkspace;
  let amal: string;
  let bo: string;
  let chen: string;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    other = await seedNewsletterWorkspace();
    amal = await addSubscriber(w, 'amal');
    bo = await addSubscriber(w, 'bo');
    chen = await addSubscriber(w, 'chen');
  });
  afterEach(async () => {
    await removeNewsletterWorkspace(w);
    await removeNewsletterWorkspace(other);
  });

  const addEvent = (newsletter_id: string, name: string, event_type: string, workspace = w): Promise<unknown> =>
    db
      .insertInto('newsletter_events')
      .values({
        tenant_id: workspace.tenantId,
        newsletter_id,
        email: `${name}@example.com`,
        event_type,
        sg_event_id: `${newsletter_id}-${name}-${event_type}`,
        timestamp: new Date(),
      })
      .execute();
  const suppress = (workspace: NewsletterWorkspace, name: string): Promise<unknown> =>
    db
      .insertInto('email_suppressions')
      .values({ tenant_id: workspace.tenantId, email: `${name}@example.com`, reason: 'hard_bounce' })
      .execute();

  it('shows each list with its members, those who are on two lists, and those who are suppressed', async () => {
    const north = await addList(w, 'North', [amal, bo]);
    const south = await addList(w, 'South', [bo, chen]);
    const donors = await addList(w, 'Donors', [amal]);
    await addList(w, 'Not used', [amal, bo, chen]);
    await suppress(w, 'chen');
    await suppress(other, 'amal');
    const id = await addNewsletter(w, { status: 'sent', includeLists: [north, south], excludeLists: [donors] });

    const { audience } = await newsletters.getReport(w.tenantId, id);

    expect([...audience.lists].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { id: donors, name: 'Donors', mode: 'exclude', members: 1 },
      { id: north, name: 'North', mode: 'include', members: 2 },
      { id: south, name: 'South', mode: 'include', members: 2 },
    ]);
    expect([audience.overlap_removed, audience.suppressed_skipped]).toEqual([1, 1]);
  });

  describe('making a list of the people who clicked', () => {
    const membersOf = async (listId: string): Promise<string[]> => {
      const rows: { person_id: string }[] = await db
        .selectFrom('map_lists_persons')
        .select('person_id')
        .where('list_id', '=', listId)
        .execute();
      return rows.map((r) => String(r.person_id)).sort();
    };

    it('takes everyone who clicked this newsletter, also from its older totals, and nobody else', async () => {
      const id = await addNewsletter(w, { status: 'sent', name: 'June' });
      const may = await addNewsletter(w, { status: 'sent', name: 'May' });
      await addEvent(id, 'amal', 'click');
      await addEvent(id, 'bo', 'open');
      await addEvent(may, 'bo', 'click');
      // The events of an old newsletter are deleted, and only the totals of each person stay.
      await db
        .insertInto('person_newsletter_engagements')
        .values([
          { tenant_id: w.tenantId, newsletter_id: id, email: 'chen@example.com', click_count: 2 },
          { tenant_id: w.tenantId, newsletter_id: id, email: 'bo@example.com', open_count: 1, click_count: 0 },
        ])
        .execute();

      const list = await newsletters.createClickersList(w.auth, id);

      expect(list).toMatchObject({ name: 'Clicked · June', members: 2 });
      expect(await membersOf(list.id)).toEqual([amal, chen].sort());
    });

    it('of one link takes only those who clicked that link', async () => {
      const id = await addNewsletter(w, { status: 'sent', name: 'June' });
      const [volunteer, donate] = ['https://example.com/volunteer', 'https://example.com/donate'];
      await addEvent(id, 'amal', 'click');
      await db.updateTable('newsletter_events').set({ url: volunteer }).where('newsletter_id', '=', id).execute();
      await addEvent(id, 'chen', 'click');
      await db
        .updateTable('newsletter_events')
        .set({ url: donate })
        .where('newsletter_id', '=', id)
        .where('url', 'is', null)
        .execute();

      const list = await newsletters.createClickersList(w.auth, id, volunteer);
      expect(await membersOf(list.id)).toEqual([amal]);
      await expect(newsletters.createClickersList(w.auth, id, 'https://example.com/other')).rejects.toThrow(
        'no longer know who clicked this link',
      );
    });

    it('a second list for the same newsletter gets another name', async () => {
      const id = await addNewsletter(w, { status: 'sent', name: 'June' });
      await addEvent(id, 'amal', 'click');
      await newsletters.createClickersList(w.auth, id);
      expect(await newsletters.createClickersList(w.auth, id)).toMatchObject({ name: 'Clicked · June (2)' });
    });

    it('is refused when nobody clicked, when no clicker is a contact, and for a newsletter of another workspace', async () => {
      const id = await addNewsletter(w, { status: 'sent' });
      await expect(newsletters.createClickersList(w.auth, id)).rejects.toThrow('No one has clicked');

      await addEvent(id, 'stranger', 'click');
      await expect(newsletters.createClickersList(w.auth, id)).rejects.toThrow('None of the clickers');

      await expect(newsletters.createClickersList(other.auth, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });
});
