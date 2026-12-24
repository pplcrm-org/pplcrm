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
    const NOTHING_TO_CONFIRM = 'This link no longer matches a subscription. Please sign up again.';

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
    const signupsAnnounced = async (): Promise<number> => {
      const rows: { payload: { type?: string; person_id?: string } }[] = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', w.tenantId)
        .execute();
      return rows.filter((row) => String(row.payload.type).includes('subscri')).length;
    };

    it('subscribes the person, and says so again when it is opened twice', async () => {
      const id = await pendingPerson('pat@example.com');
      expect(await open(linkFor(id, 'pat@example.com'))).toBe('confirmed');
      expect(await status(id)).toEqual(['subscribed']);
      const announced = await signupsAnnounced();
      expect(await open(linkFor(id, 'pat@example.com'))).toBe('confirmed');
      expect(await signupsAnnounced()).toBe(announced);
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
