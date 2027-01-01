import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FORM_SUBMISSION_MAX_VALUE_LENGTH,
  PHONE_MAX_LENGTH,
  UpdatePersonsObj,
  UpdateRegistrationObj,
  UpdateVolunteerShiftObj,
  type IAuthKeyPayload,
} from '@common';
import { EventsController } from '../modules/events/controller';
import { VolunteerEventsController } from '../modules/volunteer-events/controller';
import { BaseRepository } from './base.repo';

/** What a visitor types on a public event page or volunteer page, and where it is kept. */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
// Far ahead, because sign-up closes when an event ends. Fixed, so no result depends on today.
const START = '2099-06-10T18:00:00.000Z';
const END = '2099-06-10T20:00:00.000Z';
const ADDRESS_FIELDS = ['first_name', 'last_name', 'email', 'mobile', 'street1', 'city', 'state', 'zip', 'country'];
const HOME = { street1: '12 Elm Street', city: 'Ottawa', state: 'ON', zip: 'K1A 0A1', country: 'CA' };

describe.each(['event page', 'volunteer page'] as const)('answers typed on the public %s', (page) => {
  const db = BaseRepository.dbInstance;
  const events = new EventsController();
  const shifts = new VolunteerEventsController();
  let tenant_id: string;
  let auth: IAuthKeyPayload;
  let by: { createdby_id: string; updatedby_id: string };
  let placeholder: string;
  let visitor = 0;

  beforeEach(async () => {
    tenant_id = rand();
    const user = rand();
    const campaign_id = rand();
    placeholder = rand();
    by = { createdby_id: user, updatedby_id: user };
    auth = { tenant_id, user_id: user, name: 'T U', session_id: 'sess' };
    await db
      .insertInto('tenants')
      .values({ id: tenant_id, name: 'Public answers', subscription_plan: 'grassroots' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: user,
        tenant_id,
        email: `answers-${user}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaign_id, tenant_id, admin_id: user, name: 'C', ...by })
      .execute();
    await db
      .insertInto('households')
      .values({ id: placeholder, tenant_id, campaign_id, ...by })
      .execute();
    await db
      .updateTable('tenants')
      .set({ admin_id: user, createdby_id: user, placeholder_household_id: placeholder })
      .where('id', '=', tenant_id)
      .execute();
  });

  afterEach(async () => {
    await db
      .updateTable('tenants')
      .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
      .where('id', '=', tenant_id)
      .execute();
    const tables = [
      'volunteer_shifts',
      'volunteer_events',
      'event_registrations',
      'events',
      'background_jobs',
      'user_activity',
      'map_peoples_tags',
      'tags',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ] as const;
    for (const table of tables) await db.deleteFrom(table).where('tenant_id', '=', tenant_id).execute();
    await db.deleteFrom('tenants').where('id', '=', tenant_id).execute();
  });

  const table = page === 'event page' ? 'event_registrations' : 'volunteer_shifts';

  /** The web address of a new event that asks for these fields. */
  async function addEvent(fields: string[]): Promise<string> {
    const slug = `answers-${rand()}`;
    const payload = { name: 'Town hall', slug, start_time: START, end_time: END, fields };
    if (page === 'event page') await events.addEvent({ ...payload, is_published: true }, auth);
    else await shifts.addEvent(payload, auth);
    return slug;
  }

  async function submit(slug: string, answers: Record<string, string>): Promise<void> {
    const ip = `answers-${tenant_id}-${visitor++}`;
    if (page === 'event page') await events.rsvpPublic(tenant_id, slug, answers, ip);
    else await shifts.signupVolunteerPublic(tenant_id, slug, answers, ip);
  }

  async function saved(email: string) {
    const person = await db
      .selectFrom('persons')
      .innerJoin('households', 'households.id', 'persons.household_id')
      .select(['persons.id', 'persons.mobile', 'persons.notes', 'persons.household_id'])
      .select(['street1', 'city', 'state', 'zip', 'country'])
      .where('persons.tenant_id', '=', tenant_id)
      .where('persons.email', '=', email)
      .executeTakeFirstOrThrow();
    const signup = await db
      .selectFrom(table)
      .select('notes')
      .where('tenant_id', '=', tenant_id)
      .where('person_id', '=', person.id)
      .executeTakeFirstOrThrow();
    return { ...person, household_id: String(person.household_id), signupNotes: signup.notes };
  }

  const count = async (from: 'persons' | typeof table): Promise<number> =>
    (await db.selectFrom(from).select('id').where('tenant_id', '=', tenant_id).execute()).length;

  // C5:FORMS-4
  describe('an address', () => {
    it('puts a new person in a household at that address, and the next one in the same household', async () => {
      const slug = await addEvent(ADDRESS_FIELDS);
      await submit(slug, { email: 'rosa@example.com', notes: 'Front row', ...HOME });
      await submit(slug, { email: 'raul@example.com', ...HOME, street1: ' 12 elm st. ' });
      const [rosa, raul] = [await saved('rosa@example.com'), await saved('raul@example.com')];
      expect(rosa).toMatchObject({ ...HOME, signupNotes: 'Front row' });
      expect(rosa.household_id).not.toBe(placeholder);
      expect(raul.household_id).toBe(rosa.household_id);
    });

    it('without a street gives each person a household of their own, and joins no strangers', async () => {
      const slug = await addEvent(ADDRESS_FIELDS);
      const cityOnly = { city: 'Ottawa', state: 'ON', country: 'CA' };
      await submit(slug, { email: 'one@example.com', ...cityOnly });
      await submit(slug, { email: 'two@example.com', ...cityOnly });
      const [one, two] = [await saved('one@example.com'), await saved('two@example.com')];
      expect(one).toMatchObject({ street1: null, ...cityOnly });
      expect(two).toMatchObject({ street1: null, ...cityOnly });
      expect(new Set([one.household_id, two.household_id, placeholder]).size).toBe(3);
    });

    it('stays with the sign-up of a contact you already have, and does not move them', async () => {
      const slug = await addEvent(ADDRESS_FIELDS);
      await db
        .insertInto('persons')
        .values({ tenant_id, household_id: placeholder, first_name: 'Known', email: 'known@example.com', ...by })
        .execute();
      await submit(slug, { email: 'known@example.com', notes: 'Hello', ...HOME });
      const known = await saved('known@example.com');
      expect(known.household_id).toBe(placeholder);
      expect(known.notes).toBeNull();
      expect(known.signupNotes).toBe('Hello\n\nAddress given: 12 Elm Street, Ottawa, ON, K1A 0A1, CA');
    });

    it('is cut in the sign-up notes to the length a household allows, so staff can save the notes again', async () => {
      const slug = await addEvent(ADDRESS_FIELDS);
      const email = 'wordy@example.com';
      await db
        .insertInto('persons')
        .values({ tenant_id, household_id: placeholder, first_name: 'Known', email, ...by })
        .execute();
      const long = 'x'.repeat(FORM_SUBMISSION_MAX_VALUE_LENGTH);
      await submit(slug, { email, notes: long, street1: long, city: long, state: long, zip: long, country: long });
      const { signupNotes } = await saved(email);
      expect(signupNotes).toContain(`${long}\n\nAddress given: x`);
      expect(UpdateVolunteerShiftObj.safeParse({ notes: signupNotes }).success).toBe(true);
      expect(UpdateRegistrationObj.safeParse({ notes: signupNotes }).success).toBe(true);
    });

    it('is ignored when the event does not ask for one', async () => {
      const slug = await addEvent(['first_name', 'email', 'notes']);
      await submit(slug, { email: 'extra@example.com', ...HOME });
      expect(await saved('extra@example.com')).toMatchObject({ household_id: placeholder, signupNotes: null });
    });
  });

  // X1:FE-12
  describe('a required field', () => {
    it.each([
      ['mobile', 'Mobile / phone is required.'],
      ['street1', 'Street address is required.'],
    ])('without an answer (%s) is refused, and nothing is stored', async (field, message) => {
      const slug = await addEvent(['first_name', 'email', `${field}:required`]);
      await expect(submit(slug, { email: 'none@example.com', [field]: '  ' })).rejects.toThrow(message);
      expect([await count('persons'), await count(table)]).toEqual([0, 0]);
    });

    it('with an answer is accepted, and an optional one can stay empty', async () => {
      const slug = await addEvent(['first_name', 'email:required', 'mobile:required', 'notes']);
      await submit(slug, { email: 'full@example.com', mobile: '613-555-0100' });
      expect(await saved('full@example.com')).toMatchObject({ mobile: '613-555-0100' });
    });

    it('that the page cannot show does not close the sign-up', async () => {
      const slug = await addEvent(['email:required', 'mobile', 't_shirt_size:required']);
      await submit(slug, { email: 'open@example.com' });
      expect([await count('persons'), await count(table)]).toEqual([1, 1]);
    });

    it('is accepted under the older name that the page also reads', async () => {
      const slug = await addEvent(['first_name:required', 'mobile:required', 'notes:required']);
      await submit(slug, { email: 'older@example.com', firstName: 'Old', phone: '613-555-0100', message: 'Hi' });
      expect(await saved('older@example.com')).toMatchObject({ mobile: '613-555-0100', signupNotes: 'Hi' });
    });
  });

  // C6:CORE-2: a visitor's name fills a blank one, which is a rename.
  it('puts a name that it fills in into the web address of a contact you already have', async () => {
    const slug = await addEvent(['first_name', 'email']);
    const email = 'nameless@example.com';
    const address = { public_id: '4T9K2XPM', slug: 'person-4t9k-2xpm' };
    await db
      .insertInto('persons')
      .values({ tenant_id, household_id: placeholder, email, ...address, ...by })
      .execute();
    await submit(slug, { email, first_name: 'Dee' });
    const person = await db
      .selectFrom('persons')
      .select(['first_name', 'public_id', 'slug'])
      .where('tenant_id', '=', tenant_id)
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(person).toEqual({ first_name: 'Dee', public_id: '4T9K2XPM', slug: 'dee-4t9k-2xpm' });
  });

  // C5:FORMS-5: a longer phone made every later edit of the person fail.
  it('shortens a phone that staff could not save again, and keeps the sign-up', async () => {
    const slug = await addEvent(['email', 'mobile']);
    const typed = '613-555-0100 ext 22 (after 6pm on weekdays only, and ask for Sam or Alex)';
    await submit(slug, { email: 'long@example.com', mobile: typed });
    const { mobile } = await saved('long@example.com');
    expect(typed.startsWith(String(mobile))).toBe(true);
    expect(mobile).toHaveLength(PHONE_MAX_LENGTH);
    expect(UpdatePersonsObj.safeParse({ mobile }).success).toBe(true);
  });
});
