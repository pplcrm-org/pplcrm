import { createSigner } from 'fast-jwt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../../env';
import { BaseRepository } from '../../../lib/base.repo';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import {
  addForm,
  field,
  outcomeOf,
  randomId,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  waitUntilBlocked,
  type FormWorkspace,
} from '../test-utils/public-form-workspace';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';
import { onDomainEvent } from '../../../lib/domain-events';
import { runWithTenant } from '../../../lib/tenant-context';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { PersonsService } from '../../persons/services/persons.service';
import { WebFormsController } from '../controller';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const ELM = { street1: '12 Elm Street', city: 'Riverton', state: 'AB', zip: 'T1T 1T1', country: 'Canada' };
const ADDRESS_FIELDS = ['email', 'first_name', 'mobile', 'street1', 'city', 'state', 'zip', 'country'].map((key) =>
  field(key),
);
const RACE_WAIT_MS = 500;

describe('public form submissions', () => {
  let w: FormWorkspace;
  let by: { tenant_id: string; createdby_id: string; updatedby_id: string };

  beforeEach(async () => {
    w = await seedFormWorkspace();
    by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeFormWorkspace(w);
  });

  const person = (email: string) =>
    db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', w.tenantId)
      .where('email', '=', email)
      .executeTakeFirst();
  const householdOf = async (email: string): Promise<string> => String((await person(email))?.household_id);
  const count = async (table: string): Promise<number> =>
    (await db.selectFrom(table).select('tenant_id').where('tenant_id', '=', w.tenantId).execute()).length;

  /** Households other than the one of people without an address. */
  const realHouseholds = () =>
    db
      .selectFrom('households')
      .select(['id', 'street1', 'city', 'zip'])
      .where('tenant_id', '=', w.tenantId)
      .where('id', '!=', w.placeholderId)
      .orderBy('id')
      .execute();

  describe('household of a new person', () => {
    const addHousehold = async (campaign_id: string): Promise<string> => {
      const row = await db
        .insertInto('households')
        .values({
          ...by,
          campaign_id,
          ...ELM,
          address_fp_street: fingerprintStreet(ELM),
          address_fp_full: fingerprintFull(ELM),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };

    it('is the household at the address that was added in the campaign of the form', async () => {
      const household = await addHousehold(w.electionId);
      await addForm(w, 'join', { campaign_id: w.electionId, fields: ADDRESS_FIELDS });
      await submitForm(w, 'join', { email: 'new@example.com', ...ELM });
      expect(await householdOf('new@example.com')).toBe(household);
    });

    // S8:OPS-1, X1:FE-07. Households belong to the workspace, not to a campaign.
    it('is the household at the address that was added in another campaign, the oldest when there are two', async () => {
      const household = await addHousehold(w.officeId);
      await addHousehold(w.electionId);
      await addForm(w, 'join', { campaign_id: w.electionId, fields: ADDRESS_FIELDS });
      await submitForm(w, 'join', { email: 'new@example.com', ...ELM });
      expect(await householdOf('new@example.com')).toBe(household);
    });

    // D4:3, S8:OPS-2, X1:FE-06. A town or a postal code is not an address two people share.
    it.each([
      ['town', { city: 'Toronto' }],
      ['postal code', { zip: 'M4C 1B5' }],
    ])('is not shared by two people who gave only the same %s, and keeps what they gave', async (_part, answers) => {
      await addForm(w, 'signs', {
        fields: [...ADDRESS_FIELDS, field('yard_sign', { type: 'checkbox' })],
      });
      await submitForm(w, 'signs', { email: 'one@example.com', ...answers, yard_sign: 'yes' });
      await submitForm(w, 'signs', { email: 'two@example.com', ...answers, yard_sign: 'yes' });
      expect(await householdOf('one@example.com')).not.toBe(await householdOf('two@example.com'));
      expect(await realHouseholds()).toEqual([expect.objectContaining(answers), expect.objectContaining(answers)]);
      // The second person's yard-sign request used to be dropped as a repeat of the first one's.
      expect(await count('delivery_requests')).toBe(2);
    });

    it('is the shared household of people without an address when none was given', async () => {
      await addForm(w, 'join', { fields: ADDRESS_FIELDS });
      await submitForm(w, 'join', { email: 'new@example.com', city: '  ' });
      expect(await householdOf('new@example.com')).toBe(w.placeholderId);
      expect(await realHouseholds()).toEqual([]);
    });
  });

  // C5:FORMS-5. Staff save a person or a household whole, so a text over the limit blocks every later edit.
  it('stores texts of a length that the staff forms accept, and the full answers on the response', async () => {
    await addForm(w, 'join', { fields: ADDRESS_FIELDS });
    const mobile = '613-555-0100 ext 22 (after 6pm, ask for Sam or for his sister)';
    const answers = { email: 'long@example.com', first_name: 'N'.repeat(150), mobile, ...ELM, zip: '9'.repeat(40) };
    await submitForm(w, 'join', answers);
    const stored = await person('long@example.com');
    expect(stored).toMatchObject({ mobile: mobile.slice(0, 50).trim(), first_name: 'N'.repeat(100) });
    expect(await realHouseholds()).toEqual([expect.objectContaining({ zip: '9'.repeat(20) })]);
    const response = await db
      .selectFrom('form_submissions')
      .select('answers')
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    expect(response.answers).toMatchObject(answers);
  });

  // C5:FORMS-5. An emoji is two characters long. Half of one is not valid text, and the database refuses the
  // job that carries the name and the phone number, which would lose the whole submission.
  it('is saved when a name and a phone number are cut in the middle of an emoji', async () => {
    await addForm(w, 'join', { fields: ADDRESS_FIELDS });
    const answers = {
      email: 'emoji@example.com',
      first_name: `${'N'.repeat(99)}😀`,
      mobile: `${'4'.repeat(49)}😀`,
      city: `${'C'.repeat(99)}😀`,
    };
    expect(await outcomeOf(submitForm(w, 'join', answers))).toBe('saved');
    expect(await person('emoji@example.com')).toMatchObject({ first_name: 'N'.repeat(99), mobile: '4'.repeat(49) });
    expect(await realHouseholds()).toEqual([expect.objectContaining({ city: 'C'.repeat(99) })]);
  });

  // X1:FE-13. The spellings a form accepts and the ones its required check reads were two lists.
  it.each([
    ['mobile', 'phone'],
    ['notes', 'message'],
  ])('accepts a required "%s" sent under its other name "%s"', async (key, alias) => {
    await addForm(w, 'join', { fields: [field('email'), field(key, { required: true })] });
    expect(await outcomeOf(submitForm(w, 'join', { email: 'a@example.com', [alias]: '4165550100' }))).toBe('saved');
    expect(await person('a@example.com')).toMatchObject({ [key]: '4165550100' });
    expect(await outcomeOf(submitForm(w, 'join', { email: 'b@example.com', [alias]: ' ' }))).toBe(
      `${key} is required.`,
    );
  });

  /** What the automations are told from now on, in order. */
  const hearAnnouncements = (): string[] => {
    const heard: string[] = [];
    const { tenantId } = w;
    // They stay registered until this file ends, and hear only this workspace.
    onDomainEvent('web_form.submitted', (e) => {
      if (e.tenantId === tenantId) heard.push(`${e.personId} sent form ${e.formId}`);
      return Promise.resolve();
    });
    onDomainEvent('person.subscription_changed', (e) => {
      if (e.tenantId === tenantId) heard.push(`${e.personId} ${e.status}`);
      return Promise.resolve();
    });
    onDomainEvent('person.joined_list', (e) => {
      if (e.tenantId === tenantId) heard.push(`${e.personId} joined list ${e.listId}`);
      return Promise.resolve();
    });
    return heard;
  };

  describe('what one submission changes', () => {
    const addList = async (name: string): Promise<string> => {
      const row = await db
        .insertInto('lists')
        .values({ ...by, campaign_id: w.officeId, name, object: 'people', is_dynamic: false })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const setTarget = (web_form_id: string, list_id: string) =>
      db
        .insertInto('map_web_forms_lists')
        .values({ ...by, web_form_id, list_id })
        .execute();
    const addSetting = (key: string, value: unknown) =>
      db
        .insertInto('settings')
        .values({ ...by, key, value: JSON.stringify(value) })
        .execute();
    const statusOf = async (email: string): Promise<string[]> => {
      const { id } = await person(email);
      const rows = await db
        .selectFrom('campaign_subscriptions')
        .select('status')
        .where('tenant_id', '=', w.tenantId)
        .where('person_id', '=', id)
        .execute();
      return rows.map((row: { status: string }) => row.status);
    };

    it('puts the visitor in the lists of that form, and in none of another form', async () => {
      const [volunteers, donors] = [await addList('Volunteers'), await addList('Donors')];
      await setTarget(await addForm(w, 'volunteer'), volunteers);
      await setTarget(await addForm(w, 'pledge'), donors);
      await submitForm(w, 'volunteer', { email: 'new@example.com' });
      const members = await db
        .selectFrom('map_lists_persons')
        .select(['list_id', 'person_id'])
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(members).toEqual([{ list_id: volunteers, person_id: (await person('new@example.com')).id }]);
    });

    it('announces the submission, the subscription and the joined list to the automations', async () => {
      const heard = hearAnnouncements();
      const volunteers = await addList('Volunteers');
      const formId = await addForm(w, 'volunteer');
      await setTarget(formId, volunteers);
      await submitForm(w, 'volunteer', { email: 'new@example.com' });
      const { id } = await person('new@example.com');
      expect([...heard].sort()).toEqual([
        `${id} joined list ${volunteers}`,
        `${id} sent form ${formId}`,
        `${id} subscribed`,
      ]);
      // The second time only the submission is new.
      heard.length = 0;
      await submitForm(w, 'volunteer', { email: 'new@example.com' });
      expect(heard).toEqual([`${id} sent form ${formId}`]);
    });

    it.each([
      ['off', 'subscribed'],
      ['on', 'pending'],
    ])('with double opt-in %s the visitor is %s, whatever the other settings are', async (optIn, status) => {
      const other = optIn === 'off';
      await addSetting('communications.another_switch', other);
      await addSetting('communications.double_opt_in', !other);
      await addSetting('zz.another_switch', other);
      await addForm(w, 'join');
      await submitForm(w, 'join', { email: 'new@example.com' });
      expect(await statusOf('new@example.com')).toEqual([status]);
    });

    it('gives the visitor the tag, not the issue that has the same name', async () => {
      const [issue] = await db
        .insertInto('tags')
        .values({ ...by, name: 'housing', type: 'issue' })
        .returning('id')
        .execute();
      await addForm(w, 'join', { target_tags: JSON.stringify(['Housing']) });
      await submitForm(w, 'join', { email: 'new@example.com' });
      const given = await db
        .selectFrom('map_peoples_tags')
        .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
        .select(['tags.id', 'tags.name', 'tags.type'])
        .where('map_peoples_tags.tenant_id', '=', w.tenantId)
        .orderBy('tags.name')
        .execute();
      expect(given.map((tag: { name: string; type: string }) => [tag.name, tag.type])).toEqual([
        ['housing', 'tag'],
        ['source: join', 'tag'],
      ]);
      expect(given.map((tag: { id: string }) => tag.id)).not.toContain(issue.id);
    });

    it('uses the tag, the settings, the contact and the household of its own workspace only', async () => {
      const older = await seedFormWorkspace();
      try {
        const olderRow = { tenant_id: older.tenantId, createdby_id: older.userId, updatedby_id: older.userId };
        await db
          .insertInto('settings')
          .values({ ...olderRow, key: 'communications.double_opt_in', value: JSON.stringify(true) })
          .execute();
        await addForm(older, 'join', { target_tags: JSON.stringify(['housing']) });
        await submitForm(older, 'join', { email: 'both@example.com', first_name: 'Elsewhere' });

        await addForm(w, 'join', { target_tags: JSON.stringify(['housing']) });
        await submitForm(w, 'join', { email: 'both@example.com' });
        expect(await person('both@example.com')).toMatchObject({ first_name: null, household_id: w.placeholderId });
        expect(await statusOf('both@example.com')).toEqual(['subscribed']);
        const tags = await db
          .selectFrom('map_peoples_tags')
          .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
          .select(['tags.name', 'tags.tenant_id'])
          .where('map_peoples_tags.tenant_id', '=', w.tenantId)
          .orderBy('tags.name')
          .execute();
        expect(tags).toEqual([
          { name: 'housing', tenant_id: w.tenantId },
          { name: 'source: join', tenant_id: w.tenantId },
        ]);
      } finally {
        await removeFormWorkspace(older);
      }
    });
  });

  it('refuses the 31st submission in an hour from one internet address, also after a restart', async () => {
    // Half past the hour, so that the hour does not end during the test.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date().setMinutes(30) });
    try {
      await addForm(w, 'join');
      const from = (address: string, email: string) =>
        outcomeOf(
          new WebFormsController().submitFormPublic({ id: w.tenantId, slug: w.slug }, 'join', { email }, address),
        );
      const busy = `busy-${w.tenantId}`;
      expect(await from(busy, 'first@example.com')).toBe('saved');
      // The count is a row in the database. 30 is the most that are accepted in an hour.
      const setCount = (hits: number) =>
        db
          .updateTable('rate_limits')
          .set({ count: hits })
          .where('key', 'like', `%${w.tenantId}:${busy}`)
          .executeTakeFirstOrThrow();
      expect(Number((await setCount(29)).numUpdatedRows)).toBe(1);
      expect(await from(busy, 'thirtieth@example.com')).toBe('saved');
      expect(await from(busy, 'late@example.com')).toBe('Rate limit exceeded. Please try again later.');
      expect(await person('late@example.com')).toBeUndefined();
      expect(await from(`calm-${w.tenantId}`, 'other@example.com')).toBe('saved');
    } finally {
      vi.useRealTimers();
      await db.deleteFrom('rate_limits').where('key', 'like', `%${w.tenantId}:%`).execute();
    }
  });

  describe('the responses that staff see', () => {
    const PAGE = 25;
    /** Stores this many responses to a form, the first one the newest. */
    const addResponses = async (formId: string, amount: number): Promise<void> => {
      const visitorRow = await db
        .insertInto('persons')
        .values({ ...by, campaign_id: w.officeId, household_id: w.placeholderId, email: `${formId}@example.com` })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('form_submissions')
        .values(
          Array.from({ length: amount }, (_unused, i) => ({
            tenant_id: w.tenantId,
            form_id: formId,
            person_id: visitorRow.id,
            answers: JSON.stringify({ nr: i }),
            created_at: new Date(Date.UTC(2026, 0, 31) - i * 60_000),
          })),
        )
        .execute();
    };
    const numbers = (page: { items: { answers: Record<string, unknown> }[] }) =>
      page.items.map((item) => item.answers['nr']);

    it('are counted per form', async () => {
      await addResponses(await addForm(w, 'busy'), 3);
      await addResponses(await addForm(w, 'quiet'), 1);
      await addForm(w, 'silent');
      const forms = await new WebFormsController().listForms(w.tenantId);
      const counts = forms.map((form) => [form['slug'], Number(form['submission_count'])]);
      expect(Object.fromEntries(counts)).toEqual({ busy: 3, quiet: 1, silent: 0 });
    });

    it('come one page at a time, each response once', async () => {
      const formId = await addForm(w, 'busy');
      await addResponses(formId, PAGE + 2);
      await addResponses(await addForm(w, 'quiet'), 1);
      const first = await new WebFormsController().getFormSubmissions(formId, w.tenantId);
      expect({ total: first.total, nextCursor: first.nextCursor }).toEqual({ total: PAGE + 2, nextCursor: PAGE });
      const second = await new WebFormsController().getFormSubmissions(formId, w.tenantId, PAGE);
      expect(second.nextCursor).toBeNull();
      expect([...numbers(first), ...numbers(second)]).toEqual(Array.from({ length: PAGE + 2 }, (_unused, i) => i));
    });

    it('are shown to staff of the campaign of the form, and to no staff limited to another campaign', async () => {
      const formId = await addForm(w, 'election', { campaign_id: w.electionId });
      await addResponses(formId, 2);
      const forms = new WebFormsController();
      const asStaffOf = <T>(campaignId: string, read: () => Promise<T>) => runWithTenant(w.tenantId, read, campaignId);
      const page = () => forms.getFormSubmissions(formId, w.tenantId);
      const total = () => forms.getSubmissionsCount(formId, w.tenantId);

      expect(numbers(await asStaffOf(w.electionId, page))).toEqual([0, 1]);
      expect(Number(await asStaffOf(w.electionId, total))).toBe(2);
      await expect(asStaffOf(w.officeId, page)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(asStaffOf(w.officeId, total)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('fill exactly one page without announcing a second, empty one', async () => {
      const formId = await addForm(w, 'busy');
      await addResponses(formId, PAGE);
      const page = await new WebFormsController().getFormSubmissions(formId, w.tenantId);
      expect(page.items).toHaveLength(PAGE);
      expect(page.nextCursor).toBeNull();
    });
  });

  describe('two submissions at the same moment', () => {
    // S8:OPS-6, X1:H1
    it('are both saved when each is the first to need the tag of the form', async () => {
      await addForm(w, 'join');
      let second: Promise<string> = Promise.resolve('not started');
      // Stands for the first submission at the moment it has written the "source:" tag.
      await db.transaction().execute(async (trx: typeof db) => {
        await trx
          .insertInto('tags')
          .values({ ...by, name: 'source: join', type: 'tag', deletable: true })
          .execute();
        second = outcomeOf(submitForm(w, 'join', { email: 'two@example.com' }));
        await waitUntilBlocked('insert into "tags"');
      });
      expect(await second).toBe('saved');
      expect(await count('tags')).toBe(1);
      expect(await count('map_peoples_tags')).toBe(1);
    });

    // DB:LEAD-1, X1:H1. A new visitor who double-clicks Submit.
    it('are both saved to one person when they come from the same new visitor', async () => {
      await addForm(w, 'join', { fields: ADDRESS_FIELDS });
      let second: Promise<string> = Promise.resolve('not started');
      // Stands for the first submission at the moment it has written the person.
      await db.transaction().execute(async (trx: typeof db) => {
        await trx
          .insertInto('persons')
          .values({ ...by, campaign_id: w.officeId, household_id: w.placeholderId, email: 'dbl@example.com' })
          .execute();
        second = outcomeOf(submitForm(w, 'join', { email: 'dbl@example.com', first_name: 'Dee', zip: 'K1A 0B1' }));
        await waitUntilBlocked('insert into "persons"');
      });
      expect(await second).toBe('saved');
      expect(await count('persons')).toBe(1);
      expect(await count('form_submissions')).toBe(1);
      // The one that came second links to the person: it fills a blank name and moves nobody.
      expect(await person('dbl@example.com')).toMatchObject({ first_name: 'Dee', household_id: w.placeholderId });
      expect(await realHouseholds()).toEqual([]);
    });

    // DB:LEAD-2
    it('put two new people at one new address in one household', async () => {
      await addForm(w, 'join', { fields: ADDRESS_FIELDS });
      // Both must be about to create the household before either does; a lock shows as the wait running out.
      const original = HouseholdRepo.prototype.addMany;
      let arrived = 0;
      let open: () => void = () => undefined;
      const both = new Promise<void>((resolve) => (open = resolve));
      vi.spyOn(HouseholdRepo.prototype, 'addMany').mockImplementation(async function (this: HouseholdRepo, ...args) {
        arrived += 1;
        if (arrived === 2) open();
        await Promise.race([both, new Promise((resolve) => setTimeout(resolve, RACE_WAIT_MS))]);
        return original.apply(this, args);
      });
      const outcomes = await Promise.all(
        ['x1@example.com', 'x2@example.com'].map((email) => outcomeOf(submitForm(w, 'join', { email, ...ELM }))),
      );
      expect(outcomes).toEqual(['saved', 'saved']);
      expect(await realHouseholds()).toHaveLength(1);
      expect(await householdOf('x1@example.com')).toBe(await householdOf('x2@example.com'));
    });
  });

  describe('the link that confirms a subscription', () => {
    const status = async (person_id: string): Promise<string[]> => {
      const rows: { status: string }[] = await db
        .selectFrom('campaign_subscriptions')
        .select('status')
        .where('tenant_id', '=', w.tenantId)
        .where('person_id', '=', person_id)
        .execute();
      return rows.map((row) => row.status);
    };
    const linkFor = (person_id: string, email: string): string =>
      createSigner({ algorithm: 'HS256', key: process.env['SHARED_SECRET'] || env.sharedSecret, expiresIn: '7d' })({
        tenant_id: w.tenantId,
        person_id,
        email,
        purpose: 'confirm-subscription',
      });
    const open = (link: string): Promise<string> =>
      new WebFormsController().confirmSubscription(link).then(
        ({ success }) => (success ? 'confirmed' : 'not confirmed'),
        (err: Error) => err.message,
      );
    const NOTHING_TO_CONFIRM = 'This link no longer matches a subscription. Sign up again.';

    /** Someone who signed up through a form of a workspace with double opt-in. */
    const pendingPerson = async (email: string): Promise<string> => {
      await db
        .insertInto('settings')
        .values({ ...by, key: 'communications.double_opt_in', value: JSON.stringify(true) })
        .execute();
      await addForm(w, 'join', { fields: ADDRESS_FIELDS });
      await submitForm(w, 'join', { email });
      const id = String((await person(email))?.id);
      expect(await status(id)).toEqual(['pending']);
      return id;
    };
    const keptPerson = async (email: string | null): Promise<string> => {
      const id = randomId();
      await db
        .insertInto('persons')
        .values({ ...by, id, campaign_id: w.officeId, household_id: w.placeholderId, first_name: 'Kept', email })
        .execute();
      return id;
    };
    const merge = (source_id: string, target_id: string) =>
      new PersonsService().mergePersons(
        { target_id, source_id },
        { tenant_id: w.tenantId, user_id: w.userId, session_id: 'spec', name: 'Sam Staff' },
      );
    it('subscribes the person and announces them once, and says so again when it is opened twice', async () => {
      const heard = hearAnnouncements();
      const id = await pendingPerson('pat@example.com');
      expect(heard).toEqual([expect.stringMatching(`^${id} sent form `)]);
      heard.length = 0;
      expect(await open(linkFor(id, 'pat@example.com'))).toBe('confirmed');
      expect(await status(id)).toEqual(['subscribed']);
      expect(await open(linkFor(id, 'pat@example.com'))).toBe('confirmed');
      expect(heard).toEqual([`${id} subscribed`]);
    });

    it('finds the contact of its own workspace when another one has the same address', async () => {
      const other = await seedFormWorkspace();
      try {
        await addForm(other, 'join');
        await submitForm(other, 'join', { email: 'pat@example.com' });
        const id = await pendingPerson('pat@example.com');
        expect(await open(linkFor(id, 'pat@example.com'))).toBe('confirmed');
        expect(await status(id)).toEqual(['subscribed']);
      } finally {
        await removeFormWorkspace(other);
      }
    });

    // S8:OPS-5, X1:FE-08
    it('subscribes the person who has the address now, after staff merged the contact', async () => {
      const source = await pendingPerson('pat@example.com');
      const target = await keptPerson(null);
      await merge(source, target);
      expect(await status(target)).toEqual(['pending']);
      expect(await open(linkFor(source, 'pat@example.com'))).toBe('confirmed');
      expect(await status(target)).toEqual(['subscribed']);
      expect(await open(linkFor(source, 'pat@example.com'))).toBe('confirmed');
    });

    it('subscribes nobody when the contact kept another address: that address was not confirmed', async () => {
      const source = await pendingPerson('pat@example.com');
      const target = await keptPerson('other@example.com');
      await merge(source, target);
      expect(await open(linkFor(source, 'pat@example.com'))).toBe(NOTHING_TO_CONFIRM);
      expect(await status(target)).toEqual(['pending']);
    });

    it('does not tell someone who unsubscribed since that they are subscribed', async () => {
      const id = await pendingPerson('pat@example.com');
      await db
        .updateTable('campaign_subscriptions')
        .set({ status: 'unsubscribed', unsubscribed_at: new Date() })
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(await open(linkFor(id, 'pat@example.com'))).toBe(NOTHING_TO_CONFIRM);
      expect(await status(id)).toEqual(['unsubscribed']);
    });
  });

  // Owner decision 2026-12-24: anybody can type somebody else's address into a form.
  describe('somebody who unsubscribed and is entered in a signup form again', () => {
    const PAT = 'pat@example.com';
    const optOuts = new EmailOptOutsRepo();
    let patId: string;

    /** Pat signs up in the office and the election campaign, without double opt-in, and then unsubscribes. */
    beforeEach(async () => {
      await addForm(w, 'join');
      await addForm(w, 'race', { campaign_id: w.electionId });
      await submitForm(w, 'join', { email: PAT });
      await submitForm(w, 'race', { email: PAT });
      patId = String((await person(PAT))?.id);
      expect(await statuses()).toEqual({ office: 'subscribed', election: 'subscribed' });
      await unsubscribe();
    });

    const unsubscribe = () =>
      optOuts
        .transaction()
        .execute((trx) =>
          optOuts.record({ tenant_id: w.tenantId, person_id: patId, email: PAT, newsletter_id: null }, trx),
        );
    const statuses = async (): Promise<Record<string, string>> => {
      const rows: { campaign_id: string; status: string }[] = await db
        .selectFrom('campaign_subscriptions')
        .select(['campaign_id', 'status'])
        .where('tenant_id', '=', w.tenantId)
        .execute();
      const of = (id: string): string => rows.find((row) => String(row.campaign_id) === id)?.status ?? 'none';
      return { office: of(w.officeId), election: of(w.electionId) };
    };
    const isOptedOut = async (): Promise<boolean> =>
      (await optOuts.findActive({ tenant_id: w.tenantId, person_id: patId, email: PAT })) !== undefined;
    /** The links in the confirmation emails that are waiting to be sent, oldest first. */
    const links = async (): Promise<string[]> => {
      const jobs: { payload: { type: string; email: string; confirmUrl: string } }[] = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', w.tenantId)
        .orderBy('id')
        .execute();
      const emails = jobs.map((job) => job.payload).filter((p) => p.type === 'send-subscription-confirmation');
      expect(emails.every((p) => p.email === PAT)).toBe(true);
      return emails.map((p) => p.confirmUrl.split('token=')[1] ?? '');
    };
    const open = (link: string | undefined): Promise<string> =>
      outcomeOf(new WebFormsController().confirmSubscription(link ?? ''));

    it('is not subscribed by the form alone; they get the email with the link, also without double opt-in', async () => {
      await submitForm(w, 'race', { email: PAT });
      expect(await statuses()).toEqual({ office: 'unsubscribed', election: 'unsubscribed' });
      expect(await isOptedOut()).toBe(true);
      expect(await links()).toHaveLength(1);
    });

    it('is subscribed by the link, only in the campaign of that form, and stays so when it is opened twice', async () => {
      await submitForm(w, 'race', { email: PAT });
      const [link] = await links();
      expect(await open(link)).toBe('saved');
      expect(await statuses()).toEqual({ office: 'unsubscribed', election: 'subscribed' });
      expect(await isOptedOut()).toBe(false);
      expect(await open(link)).toBe('saved');
      expect(await statuses()).toEqual({ office: 'unsubscribed', election: 'subscribed' });
    });

    it('is not subscribed by a link that was made before they unsubscribed', async () => {
      await submitForm(w, 'race', { email: PAT });
      const [older] = await links();
      await unsubscribe(); // Already unsubscribed: this changes nothing, and the link stays good.
      expect(await open(older)).toBe('saved');
      await unsubscribe();
      expect(await open(older)).toMatch(/^You unsubscribed after this link was sent/);
      expect(await statuses()).toEqual({ office: 'unsubscribed', election: 'unsubscribed' });
      expect(await isOptedOut()).toBe(true);
    });

    it('gets at most three of those emails a day', async () => {
      // Every submission with an address counts, so also the two of the setup.
      await db.deleteFrom('rate_limits').where('key', 'like', `%:${w.tenantId}%`).execute();
      for (let i = 0; i < 5; i++) await submitForm(w, 'join', { email: PAT });
      expect(await links()).toHaveLength(3);
      expect(await isOptedOut()).toBe(true);
    });

    it('is not given away by the answer of the form', async () => {
      const known = await submitForm(w, 'join', { email: PAT });
      const stranger = await submitForm(w, 'join', { email: 'stranger@example.com' });
      const withoutId = (answer: object): object => JSON.parse(JSON.stringify(answer).replace(/"\d+"/g, '"id"'));
      expect(withoutId(known)).toEqual(withoutId(stranger));
    });
  });
});
