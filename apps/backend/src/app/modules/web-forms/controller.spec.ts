import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import { WebFormsController, WORKSPACE_DAILY_SUBMISSION_LIMIT } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { handleSendWebformNotifications } from '../../jobs/handlers/notifications.handlers';
import { sql } from 'kysely';
import { FORM_SUBMISSION_MAX_FIELDS, FORM_SUBMISSION_MAX_VALUE_LENGTH } from '../../../../../../libs/common/src';

async function createTestSeed(db: any) {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();

  // 1. Tenant (slug is the public subdomain identity — globally unique).
  // Grassroots because forms are gated on it (GATED_FEATURES.forms) and submitFormPublic
  // enforces that on the public submit path too, not just on authoring.
  const tenantSlug = `test-${tenantId}`;
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Test Tenant',
      slug: tenantSlug,
      subscription_plan: 'grassroots',
    })
    .execute();

  // 2. User
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // 3. Campaign
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Test Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // 4. Household
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // Update tenant admin, creator, and placeholder household
  await db
    .updateTable('tenants')
    .set({
      admin_id: userId,
      createdby_id: userId,
      placeholder_household_id: householdId,
    })
    .where('id', '=', tenantId)
    .execute();

  return { tenantId, tenantSlug, userId, campaignId, householdId };
}

async function cleanTenant(db: any, tenantId: string) {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  // The durable submit limiter keys its Postgres buckets on tenant + client IP, and those rows
  // outlive the test unless they are cleared here.
  await db.deleteFrom('rate_limits').where('key', 'like', `web-form-submit:${tenantId}:%`).execute();
  await db.deleteFrom('rate_limits').where('key', '=', `web-form-day:${tenantId}`).execute();
  await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_lists_persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('lists').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('web_forms').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('WebFormsController Integration', () => {
  const controller = new WebFormsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let tenantSlug: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;

  const tenant = () => ({ id: tenantId, slug: tenantSlug });

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    tenantSlug = seed.tenantSlug;
    userId = seed.userId;
    campaignId = seed.campaignId;
    householdId = seed.householdId;
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  /**
   * A person or a tag that comes from a public form used to start automations only. Zapier is now
   * told too (operator decision, 2026-12-19), and its job is queued in the submission's own
   * transaction with the stored person, not just an id.
   */
  it('tells Zapier about the person and the tag a public form submission creates', async () => {
    await db
      .insertInto('zapier_subscriptions')
      .values([
        { tenant_id: tenantId, event_type: 'person_created', webhook_url: 'https://example.invalid/created' },
        { tenant_id: tenantId, event_type: 'person_tag_added', webhook_url: 'https://example.invalid/tagged' },
      ])
      .execute();

    try {
      await db
        .insertInto('web_forms')
        .values({
          id: randomUUID(),
          tenant_id: tenantId,
          campaign_id: campaignId,
          name: 'Zapier Form',
          slug: 'zapier-form',
          target_tags: JSON.stringify(['from-form']),
          status: 'published',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();

      await controller.submitFormPublic(
        tenant(),
        'zapier-form',
        { email: 'zap-visitor@example.com', first_name: 'Zed' },
        '127.0.0.21',
      );

      const person = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('email', '=', 'zap-visitor@example.com')
        .executeTakeFirstOrThrow();

      const jobs = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenantId)
        .where(sql`payload->>'type'`, '=', 'zapier_trigger')
        .execute();
      const payloads = jobs.map((job: { payload: unknown }) =>
        typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload,
      );

      const created = payloads.find((p: { event_type: string }) => p.event_type === 'person_created');
      expect(created?.data).toMatchObject({
        id: String(person.id),
        email: 'zap-visitor@example.com',
        first_name: 'Zed',
      });

      // The form also gives a tag that names its source; the jobs come back in no fixed order.
      const tagged = payloads.find(
        (p: { event_type: string; data: { tag_name?: string } }) =>
          p.event_type === 'person_tag_added' && p.data.tag_name === 'from-form',
      );
      expect(tagged?.data).toEqual({ person_id: String(person.id), tag_name: 'from-form', tag_type: 'tag' });
    } finally {
      await db.deleteFrom('zapier_subscriptions').where('tenant_id', '=', tenantId).execute();
    }
  });

  it('should successfully submit form and create a new contact with tags and lists', async () => {
    // 1. Create a List
    const listId = String(Math.floor(Math.random() * 100000000) + 10000000);
    await db
      .insertInto('lists')
      .values({
        id: listId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Newsletter Subscribers',
        object: 'people',
        is_dynamic: false,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 2. Create a Web Form definition
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Newsletter Form',
        slug: 'newsletter-form',
        description: 'Public newsletter signup form',
        redirect_url: 'https://example.com/thankyou',
        target_tags: JSON.stringify(['newsletter', 'public-form']),
        target_lists: JSON.stringify([listId]),
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // List targeting is read from map_web_forms_lists (the controller write
    // paths keep it in sync; this spec inserts the form row directly).
    await db
      .insertInto('map_web_forms_lists')
      .values({
        tenant_id: tenantId,
        web_form_id: formId,
        list_id: listId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 3. Submit the form
    const payload = {
      email: 'visitor@example.com',
      first_name: 'John',
      last_name: 'Doe',
      mobile: '555-0199',
      notes: 'I would like to receive updates.',
    };

    const res = await controller.submitFormPublic(tenant(), 'newsletter-form', payload, '127.0.0.1');
    expect(res.redirect_url).toBe('https://example.com/thankyou');

    // Verify background job was queued
    const job = await db
      .selectFrom('background_jobs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where(sql`payload->>'type'`, '=', 'send-webform-notifications')
      .where(sql`payload->>'formId'`, '=', formId)
      .executeTakeFirst();
    expect(job).toBeDefined();
    expect(['pending', 'completed', 'processed']).toContain(job.status);

    // 4. Verify Contact Creation
    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'visitor@example.com')
      .executeTakeFirst();

    expect(person).toBeDefined();
    expect(person.first_name).toBe('John');
    expect(person.last_name).toBe('Doe');
    expect(person.mobile).toBe('555-0199');
    expect(person.notes).toBe('I would like to receive updates.');
    expect(person.household_id).toBe(householdId);

    // 5. Verify Tag Mapping
    const personTags = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select('tags.name')
      .where('map_peoples_tags.tenant_id', '=', tenantId)
      .where('map_peoples_tags.person_id', '=', person.id)
      .execute();

    const tagNames = personTags.map((t: any) => t.name);
    expect(tagNames).toContain('newsletter');
    expect(tagNames).toContain('public-form');
    expect(tagNames).toContain('source: newsletter form');

    // 6. Verify List Mapping
    const personLists = await db
      .selectFrom('map_lists_persons')
      .select('list_id')
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', person.id)
      .execute();

    const assignedLists = personLists.map((l: any) => l.list_id);
    expect(assignedLists).toContain(listId);
  });

  it('refuses a submission once the workspace has had its daily number, except with its API key', async () => {
    await db
      .insertInto('web_forms')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Busy form',
        slug: 'busy-form',
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const day = 24 * 60 * 60 * 1000;
    const today = Math.floor(Date.now() / day) * day;
    // Tomorrow too, in case the test runs across midnight.
    await db
      .insertInto('rate_limits')
      .values(
        [today, today + day].map((start) => ({
          key: `web-form-day:${tenantId}`,
          window_start: new Date(start),
          count: WORKSPACE_DAILY_SUBMISSION_LIMIT,
        })),
      )
      .execute();
    const people = () =>
      db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('email', '=', 'late@example.com')
        .execute();
    const submit = (opts?: { skipIpRateLimit: boolean }) =>
      controller.submitFormPublic(tenant(), 'busy-form', { email: 'late@example.com' }, '127.0.0.1', opts);

    await expect(submit()).rejects.toThrow(/limit for form submissions today/);
    expect(await people()).toHaveLength(0);
    await submit({ skipIpRateLimit: true });
    expect(await people()).toHaveLength(1);
  });

  it('fills only blank name/mobile fields when the email already exists, and never the notes', async () => {
    // 1. Pre-insert an existing person with minimal details
    const existingPersonId = String(Math.floor(Math.random() * 100000000) + 10000000);
    await db
      .insertInto('persons')
      .values({
        id: existingPersonId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        email: 'dup@example.com',
        first_name: 'Existing',
        notes: 'Original notes',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 2. Create Web Form definition
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Newsletter Form',
        slug: 'newsletter-merge-form',
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 3. Submit form with new details
    const payload = {
      email: 'dup@example.com',
      last_name: 'Submitter',
      mobile: '12345678',
      notes: 'New form signup.',
    };

    await controller.submitFormPublic(tenant(), 'newsletter-merge-form', payload, '127.0.0.1');

    // 4. Verify Person fields are merged non-destructively
    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', existingPersonId)
      .executeTakeFirst();

    expect(person.first_name).toBe('Existing'); // Already set — never overwritten
    expect(person.last_name).toBe('Submitter'); // Was blank — filled in
    expect(person.mobile).toBe('12345678'); // Was blank — filled in

    // The submitted message is NOT appended to the contact's notes. An anonymous submitter must
    // not get append access to a text column on someone else's record, and the message is already
    // kept on the submission row (asserted next), so appending it only duplicated it.
    expect(person.notes).toBe('Original notes');

    const submission = await db
      .selectFrom('form_submissions')
      .select('answers')
      .where('tenant_id', '=', tenantId)
      .where('form_id', '=', formId)
      .executeTakeFirst();
    expect(submission.answers.notes).toBe('New form signup.');
  });

  // C6:CORE-2: a visitor's name fills a blank one, which is a rename.
  it('puts a name that it fills in into the web address of the existing person', async () => {
    const by = { createdby_id: userId, updatedby_id: userId };
    const email = 'nameless@example.com';
    await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        email,
        public_id: '4T9K2XPM',
        slug: 'person-4t9k-2xpm',
        ...by,
      })
      .execute();
    await db
      .insertInto('web_forms')
      .values({
        id: randomUUID(),
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Name form',
        slug: 'name-fill-form',
        status: 'published',
        ...by,
      })
      .execute();
    await controller.submitFormPublic(tenant(), 'name-fill-form', { email, first_name: 'Dee' }, '192.0.2.77');

    const person = await db
      .selectFrom('persons')
      .select(['first_name', 'public_id', 'slug'])
      .where('tenant_id', '=', tenantId)
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(person).toEqual({ first_name: 'Dee', public_id: '4T9K2XPM', slug: 'dee-4t9k-2xpm' });
  });

  // --------------------------------------------------------------------------------------------
  // A public form submission is unauthenticated. Matching an existing contact by email links the
  // response to them; it is not permission to rewrite their record.
  // --------------------------------------------------------------------------------------------

  it('never moves an existing contact to an address the submitter typed', async () => {
    const existingPersonId = String(Math.floor(Math.random() * 100000000) + 10000000);
    await db
      .insertInto('persons')
      .values({
        id: existingPersonId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        email: 'known.supporter@example.com',
        first_name: 'Known',
        last_name: 'Supporter',
        mobile: '555-0100',
        notes: 'Long-standing volunteer.',
        createdby_id: userId,
        // Left null so an unnecessary no-op UPDATE is detectable: the submit path stamps
        // updatedby_id on every write it makes.
        updatedby_id: null,
      })
      .execute();

    // A "request" form that legitimately renders address inputs — so the address is not being
    // rejected because the field is undefined; it is being rejected because the person exists.
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Yard Sign Request',
        slug: 'address-repoint-test',
        status: 'published',
        fields: JSON.stringify([
          { key: 'full_name', label: 'Full name', type: 'text', on: true, required: false },
          { key: 'email', label: 'Email', type: 'text', on: true, required: true },
          { key: 'street1', label: 'Street address', type: 'text', on: true, required: false },
          { key: 'city', label: 'City', type: 'text', on: true, required: false },
          { key: 'zip', label: 'ZIP code', type: 'text', on: true, required: false },
          { key: 'notes', label: 'Notes', type: 'area', on: true, required: false },
        ]),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    await controller.submitFormPublic(
      tenant(),
      'address-repoint-test',
      {
        email: 'known.supporter@example.com',
        full_name: 'Impostor Name',
        street1: '1 Attacker Way',
        city: 'Nowhere',
        zip: 'X0X0X0',
        notes: 'Injected note.',
      },
      '127.0.0.10',
    );

    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', existingPersonId)
      .executeTakeFirst();

    expect(person.household_id).toBe(householdId); // Not re-pointed
    expect(person.first_name).toBe('Known'); // Not overwritten
    expect(person.last_name).toBe('Supporter');
    expect(person.mobile).toBe('555-0100');
    expect(person.notes).toBe('Long-standing volunteer.'); // Not appended to
    // Nothing needed filling, so no UPDATE ran at all. This is what the change guard decides; the
    // old guard counted map keys instead of real changes.
    expect(person.updatedby_id).toBeNull();

    // No household was created for the submitted address either.
    const strangerHousehold = await db
      .selectFrom('households')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('street1', '=', '1 Attacker Way')
      .executeTakeFirst();
    expect(strangerHousehold).toBeUndefined();

    // The answers are still captured in full on the response, which is where staff read them.
    const submission = await db
      .selectFrom('form_submissions')
      .select('answers')
      .where('tenant_id', '=', tenantId)
      .where('form_id', '=', formId)
      .executeTakeFirst();
    expect(submission.answers.street1).toBe('1 Attacker Way');
    expect(submission.answers.notes).toBe('Injected note.');
  });

  it('writes a single blank field on an existing contact', async () => {
    const existingPersonId = String(Math.floor(Math.random() * 100000000) + 10000000);
    await db
      .insertInto('persons')
      .values({
        id: existingPersonId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        email: 'half.known@example.com',
        first_name: 'Half',
        mobile: '555-0111',
        createdby_id: userId,
        updatedby_id: null,
      })
      .execute();

    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Single Blank Form',
        slug: 'single-blank-fill-test',
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    await controller.submitFormPublic(
      tenant(),
      'single-blank-fill-test',
      { email: 'half.known@example.com', last_name: 'Known', mobile: '555-9999' },
      '127.0.0.11',
    );

    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', existingPersonId)
      .executeTakeFirst();

    // Exactly one field was blank, and it was filled. A guard that counts map keys rather than
    // real changes silently skips this write.
    expect(person.last_name).toBe('Known');
    expect(person.mobile).toBe('555-0111'); // Already set — not overwritten
    expect(person.updatedby_id).toBe(userId);
  });

  it('drops answers to fields the form does not define', async () => {
    // A signup form with nothing but a name and an email. Anyone can POST to the public endpoint,
    // so the address and message below are keys this form never renders.
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Name And Email Only',
        slug: 'undefined-fields-test',
        status: 'published',
        fields: JSON.stringify([
          { key: 'full_name', label: 'Full name', type: 'text', on: true, required: false },
          { key: 'email', label: 'Email', type: 'text', on: true, required: true },
        ]),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    await controller.submitFormPublic(
      tenant(),
      'undefined-fields-test',
      {
        email: 'brand.new@example.com',
        full_name: 'Brand New',
        street1: '99 Unrendered Street',
        city: 'Ghost Town',
        zip: 'Z9Z9Z9',
        mobile: '555-0222',
        notes: 'Never asked for.',
      },
      '127.0.0.12',
    );

    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'brand.new@example.com')
      .executeTakeFirst();

    expect(person.first_name).toBe('Brand');
    expect(person.last_name).toBe('New');
    expect(person.mobile).toBeNull();
    expect(person.notes).toBeNull();
    // Still on the tenant placeholder household — no address was accepted, so none was created.
    expect(person.household_id).toBe(householdId);

    const ghostHousehold = await db
      .selectFrom('households')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('street1', '=', '99 Unrendered Street')
      .executeTakeFirst();
    expect(ghostHousehold).toBeUndefined();

    // The stored answers snapshot is filtered too, so undefined keys are not persisted anywhere.
    const submission = await db
      .selectFrom('form_submissions')
      .select('answers')
      .where('tenant_id', '=', tenantId)
      .where('form_id', '=', formId)
      .executeTakeFirst();
    expect(Object.keys(submission.answers).sort()).toEqual(['email', 'full_name']);
  });

  it('still creates a brand-new person with their own household when the form asks for an address', async () => {
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Sign Request',
        slug: 'new-person-household-test',
        status: 'published',
        fields: JSON.stringify([
          { key: 'full_name', label: 'Full name', type: 'text', on: true, required: false },
          { key: 'email', label: 'Email', type: 'text', on: true, required: true },
          { key: 'street1', label: 'Street address', type: 'text', on: true, required: false },
          { key: 'city', label: 'City', type: 'text', on: true, required: false },
          { key: 'zip', label: 'ZIP code', type: 'text', on: true, required: false },
        ]),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    await controller.submitFormPublic(
      tenant(),
      'new-person-household-test',
      {
        email: 'new.neighbour@example.com',
        full_name: 'New Neighbour',
        street1: '42 Real Street',
        city: 'Springfield',
        zip: 'A1A1A1',
      },
      '127.0.0.13',
    );

    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'new.neighbour@example.com')
      .executeTakeFirst();

    expect(person).toBeDefined();
    expect(person.first_name).toBe('New');
    expect(person.last_name).toBe('Neighbour');
    expect(person.household_id).not.toBe(householdId);

    const household = await db
      .selectFrom('households')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', person.household_id)
      .executeTakeFirst();
    expect(household.street1).toBe('42 Real Street');
    expect(household.city).toBe('Springfield');
    expect(household.zip).toBe('A1A1A1');
  });

  it('rejects a payload with too many fields or an over-long answer', async () => {
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Oversize Test Form',
        slug: 'oversize-payload-test',
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const tooManyFields: Record<string, string> = { email: 'flood@example.com' };
    for (let i = 0; i < FORM_SUBMISSION_MAX_FIELDS + 5; i++) tooManyFields[`k${i}`] = 'x';

    await expect(
      controller.submitFormPublic(tenant(), 'oversize-payload-test', tooManyFields, '127.0.0.14'),
    ).rejects.toThrow(/more than/i);

    await expect(
      controller.submitFormPublic(
        tenant(),
        'oversize-payload-test',
        { email: 'flood@example.com', notes: 'z'.repeat(FORM_SUBMISSION_MAX_VALUE_LENGTH + 1) },
        '127.0.0.15',
      ),
    ).rejects.toThrow(/characters or fewer/i);

    // Neither attempt created anything.
    const person = await db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'flood@example.com')
      .executeTakeFirst();
    expect(person).toBeUndefined();
  });

  it('should block submissions if honeypot field is filled', async () => {
    // Create Web Form
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Newsletter Form',
        slug: 'newsletter-honeypot-form',
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // Submit with honeypot field _hp filled
    const payload = {
      email: 'bot@example.com',
      _hp: 'im-a-bot-123',
    };

    const res = await controller.submitFormPublic(tenant(), 'newsletter-honeypot-form', payload, '127.0.0.1');
    expect(res.redirect_url).toBeNull();

    // Verify no person was created
    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'bot@example.com')
      .executeTakeFirst();

    expect(person).toBeUndefined();
  });

  it('should NOT tag donor on donation form submits — donor is derived from donations (§15)', async () => {
    // 1. Create a Web Form definition of type donation
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Donation Form Test',
        slug: 'donation-form-test',
        status: 'published',
        form_type: 'donation',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 2. Submit the donation form
    const payload = {
      email: 'donor@example.com',
      first_name: 'Jane',
      last_name: 'Doe',
      amount: '50.00',
      country: 'CA',
      state: 'ON',
      street1: '123 Main St',
      city: 'Toronto',
      zip: 'M5V 2T6',
    };

    try {
      await controller.submitFormPublic(tenant(), 'donation-form-test', payload, '127.0.0.1');
    } catch (_err) {
      // Mock Stripe key redirect or exception is fine
    }

    // 3. Verify Contact Creation, Household Address, and Tag Mapping
    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'donor@example.com')
      .executeTakeFirstOrThrow();

    expect(person.household_id).not.toBeNull();

    const hh = await db
      .selectFrom('households')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', person.household_id as any)
      .executeTakeFirstOrThrow();

    expect(hh.street1).toBe('123 Main St');
    expect(hh.city).toBe('Toronto');
    expect(hh.zip).toBe('M5V 2T6');

    const personTags = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select('tags.name')
      .where('map_peoples_tags.tenant_id', '=', tenantId)
      .where('map_peoples_tags.person_id', '=', person.id)
      .execute();

    const tagNames = personTags.map((t: any) => t.name);
    // "Donor" retired as a tag (§15): it is derived from the donations table.
    expect(tagNames).not.toContain('donor');
    expect(tagNames).toContain('source: donation form test');
  });

  it('should validate user-configured required fields on standard form submission', async () => {
    // 1. Create a web form with a required field 'mobile:required'
    const formId = crypto.randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        form_type: 'standard',
        name: 'Required Fields Test',
        slug: 'required-fields-test',
        fields: JSON.stringify(['first_name', 'mobile:required']),
        status: 'published',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // 2. Submit the form without the required mobile field
    const payloadWithoutMobile = {
      email: 'missing-mobile@example.com',
      first_name: 'Jane',
    };

    await expect(
      controller.submitFormPublic(tenant(), 'required-fields-test', payloadWithoutMobile, '127.0.0.2'),
    ).rejects.toThrow('Phone number is required.');

    // 3. Submit the form with the required mobile field
    const payloadWithMobile = {
      email: 'has-mobile@example.com',
      first_name: 'Jane',
      mobile: '555-0000',
    };

    const res = await controller.submitFormPublic(tenant(), 'required-fields-test', payloadWithMobile, '127.0.0.3');
    expect(res).toBeDefined();

    // 4. Verify Contact Creation
    const person = await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'has-mobile@example.com')
      .executeTakeFirstOrThrow();

    expect(person.mobile).toBe('555-0000');
  });
});

describe('WebFormsController lifecycle', () => {
  const controller = new WebFormsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let tenantSlug: string;
  let userId: string;
  let campaignId: string;

  const auth = () => ({ tenant_id: tenantId, user_id: userId, session_id: 'test-session', name: 'Test User' });
  const tenant = () => ({ id: tenantId, slug: tenantSlug });

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    tenantSlug = seed.tenantSlug;
    userId = seed.userId;
    campaignId = seed.campaignId;
  });

  afterEach(async () => {
    await db.deleteFrom('form_submissions').where('tenant_id', '=', tenantId).execute();
    await cleanTenant(db, tenantId);
  });

  it('previews the fields of a survey with the issues the draft is then created with', async () => {
    await db
      .updateTable('campaigns')
      .set({ canvass_issues: ['Transit', 'Housing'] })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .execute();
    const issuesOf = (fields: unknown): unknown =>
      (fields as { key: string; options?: string[] }[]).find((f) => f.key === 'issues')?.options;

    const preview = await controller.templateFields({ type: 'survey', campaign_id: campaignId }, auth() as any);
    expect(issuesOf(preview)).toEqual(['Transit', 'Housing']);

    const form = await controller.createForm(
      { name: 'Doorstep survey', type: 'survey', campaign_id: campaignId },
      auth() as any,
    );
    expect(issuesOf(form.fields)).toEqual(['Transit', 'Housing']);
    // The preview makes no draft.
    expect(await controller.listForms(tenantId)).toHaveLength(1);
  });

  it('creates a draft from a template with normalized fields, a slug, and template copy', async () => {
    const form = await controller.createForm({ name: 'June phone bank signup', type: 'signup' }, auth() as any);

    expect(form.status).toBe('draft');
    expect(form.type).toBe('signup');
    expect(form.slug).toBe('june-phone-bank-signup');
    expect(form.submit_label).toBe('Sign me up');

    const fields = form.fields as Array<{ key: string; on: boolean; required: boolean }>;
    const email = fields.find((f) => f.key === 'email');
    expect(email).toMatchObject({ on: true, required: true });
    // Standard optional catalog fields are merged in, off by default.
    expect(fields.find((f) => f.key === 'street1')).toMatchObject({ on: false });
  });

  it('gives duplicate names distinct slugs within a tenant', async () => {
    const first = await controller.createForm({ name: 'Volunteer signup', type: 'signup' }, auth() as any);
    const second = await controller.createForm({ name: 'Volunteer signup', type: 'signup' }, auth() as any);
    expect(first.slug).toBe('volunteer-signup');
    expect(second.slug).toBe('volunteer-signup-2');
  });

  it('keeps the email field on+required even when a live update tries to disable it', async () => {
    const form = await controller.createForm({ name: 'Contact form', type: 'signup' }, auth() as any);
    const tampered = (form.fields as Array<Record<string, unknown>>).map((f) =>
      f['key'] === 'email' ? { ...f, on: false, required: false } : f,
    );
    const updated = await controller.updateFormLive(form.id, { fields: tampered as any }, auth() as any);
    const email = (updated.fields as Array<{ key: string; on: boolean; required: boolean }>).find(
      (f) => f.key === 'email',
    );
    expect(email).toMatchObject({ on: true, required: true });
  });

  // accounts-public-1: the switch was stored in a column that nothing read, so no alert was ever sent.
  it('"Notify the team" decides whether staff are emailed about a response', async () => {
    const form = await controller.createForm({ name: 'Alert form', type: 'signup' }, auth() as any);
    const staffAlerts = async (): Promise<number> => {
      await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
      await handleSendWebformNotifications(
        { type: 'send-webform-notifications', formId: String(form.id), tenantId, email: 'pat@example.com' },
        db,
      );
      const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
      return jobs.filter((job: { payload: { audience?: string } }) => job.payload.audience === 'staff').length;
    };

    expect(await staffAlerts()).toBe(0);
    await controller.updateFormLive(form.id, { notify_team_on: true }, auth() as any);
    expect(await staffAlerts()).toBe(1);
    // An edit that does not mention the switch leaves it as it is.
    await controller.updateFormLive(form.id, { name: 'Renamed' }, auth() as any);
    expect(await staffAlerts()).toBe(1);
    await controller.updateFormLive(form.id, { notify_team_on: false }, auth() as any);
    expect(await staffAlerts()).toBe(0);
  });

  it('walks publish → unpublish → archive → restore, and restore lands in draft', async () => {
    const form = await controller.createForm({ name: 'Lifecycle form', type: 'signup' }, auth() as any);
    expect((await controller.publishForm(form.id, auth() as any)).status).toBe('published');
    expect((await controller.unpublishForm(form.id, auth() as any)).status).toBe('draft');
    const archived = await controller.archiveForm(form.id, auth() as any);
    expect(archived.status).toBe('archived');
    expect(archived.archived_at).not.toBeNull();
    expect((await controller.restoreForm(form.id, auth() as any)).status).toBe('draft');
  });

  it('refuses to delete a published form and allows deleting a zero-response draft', async () => {
    const published = await controller.createForm({ name: 'Keep me', type: 'signup' }, auth() as any);
    await controller.publishForm(published.id, auth() as any);
    await expect(controller.deleteForm(published.id, auth() as any)).rejects.toThrow(/draft with no responses/i);

    const draft = await controller.createForm({ name: 'Throwaway', type: 'signup' }, auth() as any);
    await expect(controller.deleteForm(draft.id, auth() as any)).resolves.toBeDefined();
    const gone = await db
      .selectFrom('web_forms')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', draft.id)
      .executeTakeFirst();
    expect(gone).toBeUndefined();
  });

  it('records a submission (splitting full_name) and surfaces it in getFormSubmissions', async () => {
    const form = await controller.createForm({ name: 'Signup live', type: 'signup' }, auth() as any);
    await controller.publishForm(form.id, auth() as any);

    await controller.submitFormPublic(
      tenant(),
      form.slug,
      { email: 'responder@example.com', full_name: 'Rey Poll', availability: 'Event day' },
      '127.0.0.9',
    );

    const res = await controller.getFormSubmissions(form.id, tenantId);
    expect(res.total).toBe(1);
    expect(res.items[0]?.person_name).toBe('Rey Poll');
    expect(res.items[0]?.answers['availability']).toBe('Event day');

    const person = await db
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'responder@example.com')
      .executeTakeFirstOrThrow();
    expect(person.first_name).toBe('Rey');
    expect(person.last_name).toBe('Poll');
  });

  it('serves a published form by slug and shows unpublished ones as closed', async () => {
    const form = await controller.createForm({ name: 'Public slug demo', type: 'signup' }, auth() as any);

    const asDraft = await controller.getPublicFormBySlug(form.slug!, tenantId);
    expect(asDraft.status).toBe('closed');

    await controller.publishForm(form.id, auth() as any);
    const asPublished = await controller.getPublicFormBySlug(form.slug!, tenantId);
    expect(asPublished.status).toBe('open');
    if (asPublished.status === 'open') {
      expect(asPublished.form.fields.every((f) => f.on)).toBe(true);
      expect(asPublished.form.fields.some((f) => f.key === 'email')).toBe(true);
    }

    await expect(controller.getPublicFormBySlug('no-such-slug-xyz', tenantId)).rejects.toThrow();
  });

  it('resolves the same slug to the right tenant (no cross-tenant misrouting)', async () => {
    const seedB = await createTestSeed(db);
    const authB = { tenant_id: seedB.tenantId, user_id: seedB.userId, session_id: 'session-b', name: 'B' };
    try {
      const a = await controller.createForm({ name: 'Volunteer signup', type: 'signup' }, auth() as any);
      const b = await controller.createForm({ name: 'Volunteer signup', type: 'signup' }, authB as any);
      expect(a.slug).toBe('volunteer-signup');
      expect(b.slug).toBe('volunteer-signup'); // same slug in a different tenant is allowed

      await controller.publishForm(a.id, auth() as any);
      await controller.publishForm(b.id, authB as any);

      const ra = await controller.getPublicFormBySlug('volunteer-signup', tenantId);
      const rb = await controller.getPublicFormBySlug('volunteer-signup', seedB.tenantId);
      expect(ra.status).toBe('open');
      expect(rb.status).toBe('open');
      if (ra.status === 'open' && rb.status === 'open') {
        expect(ra.form.id).toBe(a.id);
        expect(rb.form.id).toBe(b.id);
        expect(ra.form.id).not.toBe(rb.form.id);
      }
    } finally {
      await db.deleteFrom('form_submissions').where('tenant_id', '=', seedB.tenantId).execute();
      await cleanTenant(db, seedB.tenantId);
    }
  });

  it('includes donation forms in listForms (unified list) but still 404s them on the public /f/:slug lookup', async () => {
    await controller.createForm({ name: 'Signup A', type: 'signup' }, auth() as any);
    await db
      .insertInto('web_forms')
      .values({
        id: randomUUID(),
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Donation page',
        slug: 'donation-page',
        status: 'published',
        form_type: 'donation',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // Donation forms are surfaced in the unified Forms list; the frontend routes clicks on them to
    // the /donation-pages (Stripe) editor, keying off form_type, which must survive to the client.
    const forms = await controller.listForms(tenantId);
    expect(forms.some((f: any) => f.name === 'Signup A')).toBe(true);
    const donationRow = forms.find((f: any) => f.name === 'Donation page');
    expect(donationRow).toBeDefined();
    expect((donationRow as any).form_type).toBe('donation');

    // Donation forms have slugs like every form, but only resolve on the /d/ donation page —
    // the /f/ SPA page (no amount field) must 404 them.
    await expect(controller.getPublicFormBySlug('donation-page', tenantId)).rejects.toThrow();
    const donation = await controller.getDonationFormPublic(tenantId, 'donation-page');
    expect(donation?.name).toBe('Donation page');
  });

  it('refuses public submissions once the tenant drops to the Free plan', async () => {
    const form = await controller.createForm({ name: 'Downgrade guard', type: 'signup' }, auth() as any);
    await controller.publishForm(form.id, auth() as any);

    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', tenantId).execute();

    // Gating only the authoring router left every already-embedded form quietly accepting
    // submissions after a downgrade — the tRPC gate stopped you editing the form, not using it.
    await expect(
      controller.submitFormPublic(
        tenant(),
        form.slug,
        { email: 'late@example.com', full_name: 'Too Late' },
        '127.0.0.55',
      ),
    ).rejects.toThrow(/This form is closed/);

    const submissions = await db
      .selectFrom('form_submissions')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('form_id', '=', form.id)
      .execute();
    expect(submissions).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------
// A form's post-submit redirect address.
//
// The stored value ends up in a browser's address bar: the public form page assigns it to
// `window.location.href` and the public REST route puts it in a Location header. Anyone who can
// edit a form in a workspace can set it, so `http:`/`https:` is the whole boundary.
//
// Two halves, tested separately:
//   * WRITE — addForm / updateForm / updateFormLive refuse a bad value loudly (BAD_REQUEST).
//   * READ  — every path that hands a stored value back drops a bad one quietly. This is the half
//     that matters most: rows written before the check existed are never re-validated, so these
//     tests write straight into `web_forms`, bypassing the controller, the way such a row exists.
// ------------------------------------------------------------------------------------------------

describe('WebFormsController redirect URL safety', () => {
  const controller = new WebFormsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let tenantSlug: string;
  let userId: string;
  let campaignId: string;

  const auth = () => ({ tenant_id: tenantId, user_id: userId, session_id: 'test-session', name: 'Test User' });
  const tenant = () => ({ id: tenantId, slug: tenantSlug });

  const UNSAFE = 'javascript:alert(document.domain)';
  const SAFE = 'https://example.org/thanks';

  /** A published form row written straight to the table — no controller, so no validation ran. */
  async function seedFormRow(slug: string, redirectUrl: string | null): Promise<string> {
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: `Legacy ${slug}`,
        slug,
        status: 'published',
        form_type: 'standard',
        redirect_url: redirectUrl,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return formId;
  }

  const storedRedirect = async (id: string): Promise<string | null> => {
    const row = await db
      .selectFrom('web_forms')
      .select('redirect_url')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return row.redirect_url;
  };

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    tenantSlug = seed.tenantSlug;
    userId = seed.userId;
    campaignId = seed.campaignId;
  });

  afterEach(async () => {
    await db.deleteFrom('form_submissions').where('tenant_id', '=', tenantId).execute();
    await cleanTenant(db, tenantId);
  });

  // -- WRITE ------------------------------------------------------------------------------------

  describe('write path', () => {
    it('addForm refuses a javascript: redirect with BAD_REQUEST and stores nothing', async () => {
      await expect(
        controller.addForm({ name: 'Bad redirect form', redirect_url: UNSAFE } as any, auth() as any),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      const rows = await db
        .selectFrom('web_forms')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('name', '=', 'Bad redirect form')
        .execute();
      expect(rows).toHaveLength(0);
    });

    it('addForm stores an ordinary https redirect', async () => {
      const created = await controller.addForm(
        { name: 'Good redirect form', redirect_url: `  ${SAFE}  ` } as any,
        auth() as any,
      );
      expect(await storedRedirect(String((created as any).id))).toBe(SAFE);
    });

    it('updateForm refuses a javascript: redirect and leaves the stored value alone', async () => {
      const formId = await seedFormRow('update-guard', SAFE);

      await expect(controller.updateForm(formId, { redirect_url: UNSAFE } as any, auth() as any)).rejects.toMatchObject(
        { code: 'BAD_REQUEST' },
      );

      expect(await storedRedirect(formId)).toBe(SAFE);
    });

    it('updateForm stores an ordinary https redirect', async () => {
      const formId = await seedFormRow('update-accept', null);
      await controller.updateForm(formId, { redirect_url: 'http://example.org/done' } as any, auth() as any);
      expect(await storedRedirect(formId)).toBe('http://example.org/done');
    });

    it('the live-edit patch refuses a javascript: redirect and leaves the stored value alone', async () => {
      const formId = await seedFormRow('live-guard', SAFE);

      await expect(
        controller.updateFormLive(formId, { redirect_url: UNSAFE } as any, auth() as any),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(await storedRedirect(formId)).toBe(SAFE);
    });

    it('the live-edit patch stores an ordinary https redirect', async () => {
      const formId = await seedFormRow('live-accept', null);
      await controller.updateFormLive(formId, { redirect_url: SAFE } as any, auth() as any);
      expect(await storedRedirect(formId)).toBe(SAFE);
    });

    it('still accepts clearing the redirect (empty string and null both mean "no redirect")', async () => {
      const formId = await seedFormRow('clear-redirect', SAFE);
      await controller.updateFormLive(formId, { redirect_url: '' } as any, auth() as any);
      expect(await storedRedirect(formId)).toBeNull();

      await controller.updateForm(formId, { redirect_url: null } as any, auth() as any);
      expect(await storedRedirect(formId)).toBeNull();
    });
  });

  // -- READ -------------------------------------------------------------------------------------

  describe('read path (a row that predates the check)', () => {
    it('drops it from the public form config', async () => {
      await seedFormRow('legacy-config', UNSAFE);

      const res = await controller.getPublicFormBySlug('legacy-config', tenantId);
      expect(res.status).toBe('open');
      if (res.status === 'open') expect(res.form.redirect_url).toBeNull();

      // The poisoned value really is in the column — the null above is the guard, not an empty row.
      const row = await db
        .selectFrom('web_forms')
        .select('redirect_url')
        .where('tenant_id', '=', tenantId)
        .where('slug', '=', 'legacy-config')
        .executeTakeFirstOrThrow();
      expect(row.redirect_url).toBe(UNSAFE);
    });

    it('drops it from a normal submission response', async () => {
      await seedFormRow('legacy-submit', UNSAFE);

      const res = await controller.submitFormPublic(
        tenant(),
        'legacy-submit',
        { email: 'visitor@example.com', full_name: 'Vi Sitor' },
        '127.0.1.1',
      );
      expect(res.redirect_url).toBeNull();
    });

    it('drops it from the honeypot early return', async () => {
      await seedFormRow('legacy-honeypot', UNSAFE);

      const res = await controller.submitFormPublic(
        tenant(),
        'legacy-honeypot',
        { email: 'bot@example.com', _hp: 'i-am-a-bot' },
        '127.0.1.2',
      );
      expect(res.redirect_url).toBeNull();

      // Honeypot still swallows the submission entirely.
      const person = await db
        .selectFrom('persons')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('email', '=', 'bot@example.com')
        .executeTakeFirst();
      expect(person).toBeUndefined();
    });

    it('still returns a legitimate stored redirect on all three read paths', async () => {
      await seedFormRow('legit-config', SAFE);
      await seedFormRow('legit-submit', SAFE);
      await seedFormRow('legit-honeypot', SAFE);

      const config = await controller.getPublicFormBySlug('legit-config', tenantId);
      if (config.status === 'open') expect(config.form.redirect_url).toBe(SAFE);

      const submitted = await controller.submitFormPublic(
        tenant(),
        'legit-submit',
        { email: 'happy@example.com', full_name: 'Hap Py' },
        '127.0.1.3',
      );
      expect(submitted.redirect_url).toBe(SAFE);

      const trapped = await controller.submitFormPublic(
        tenant(),
        'legit-honeypot',
        { email: 'bot2@example.com', _hp: 'bot' },
        '127.0.1.4',
      );
      expect(trapped.redirect_url).toBe(SAFE);
    });
  });
});

describe('WebFormsController — yard-sign intake', () => {
  const controller = new WebFormsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let tenantSlug: string;
  let userId: string;
  let campaignId: string;

  const tenant = () => ({ id: tenantId, slug: tenantSlug });

  const YARD_SIGN_FIELDS = [
    { key: 'full_name', label: 'Full name', type: 'text', on: true, required: false },
    { key: 'email', label: 'Email', type: 'text', on: true, required: true },
    { key: 'street1', label: 'Street address', type: 'text', on: true, required: false },
    { key: 'city', label: 'City', type: 'text', on: true, required: false },
    { key: 'zip', label: 'ZIP code', type: 'text', on: true, required: false },
    { key: 'yard_sign', label: 'I’d like a yard sign', type: 'checkbox', on: true, required: false },
  ];

  async function seedYardSignForm(slug: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Sign request form',
        slug,
        status: 'published',
        fields: JSON.stringify(YARD_SIGN_FIELDS),
        createdby_id: userId,
        updatedby_id: userId,
        ...overrides,
      })
      .execute();
    return formId;
  }

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    tenantSlug = seed.tenantSlug;
    userId = seed.userId;
    campaignId = seed.campaignId;
    // Deliveries is a Movement-plan feature; the Grassroots-plan skip is asserted separately.
    await db
      .updateTable('tenants')
      .set({ subscription_plan: 'movement', campaign_addon_status: 'active' })
      .where('id', '=', tenantId)
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('delivery_requests').where('tenant_id', '=', tenantId).execute();
    await cleanTenant(db, tenantId);
  });

  it('a checked box from a new person with an address creates a NEW-status request for their household', async () => {
    const formId = await seedYardSignForm('sign-intake-new-person');
    await controller.submitFormPublic(
      tenant(),
      'sign-intake-new-person',
      {
        email: 'wants.sign@example.com',
        full_name: 'Willa Signer',
        street1: '12 Maple St',
        city: 'Testville',
        zip: 'K1A0A1',
        yard_sign: 'yes',
      },
      '127.0.0.30',
    );

    const person = await db
      .selectFrom('persons')
      .select(['id', 'household_id'])
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'wants.sign@example.com')
      .executeTakeFirstOrThrow();
    const request = await db
      .selectFrom('delivery_requests')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    expect(request).toBeDefined();
    expect(String(request.household_id)).toBe(String(person.household_id));
    expect(String(request.person_id)).toBe(String(person.id));
    expect(request.status).toBe('new');
    expect(request.source).toBe('web_form');
    expect(String(request.web_form_id)).toBe(formId);
  });

  it('an unchecked box creates nothing', async () => {
    await seedYardSignForm('sign-intake-unchecked');
    await controller.submitFormPublic(
      tenant(),
      'sign-intake-unchecked',
      { email: 'no.sign@example.com', full_name: 'Nora Nosign', street1: '9 Oak St', city: 'T', zip: 'K1A0A2' },
      '127.0.0.31',
    );
    const requests = await db
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(requests).toHaveLength(0);
  });

  it('a person with no real household creates nothing — there is no door to deliver to', async () => {
    await seedYardSignForm('sign-intake-no-address');
    await controller.submitFormPublic(
      tenant(),
      'sign-intake-no-address',
      { email: 'floating@example.com', full_name: 'Flo Ating', yard_sign: 'yes' },
      '127.0.0.32',
    );
    const requests = await db
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(requests).toHaveLength(0);
  });

  it('a household with an open request is not duplicated — the submission still succeeds', async () => {
    await seedYardSignForm('sign-intake-dup-a');
    await seedYardSignForm('sign-intake-dup-b');
    const payload = {
      email: 'repeat.requester@example.com',
      full_name: 'Ray Peat',
      street1: '4 Elm St',
      city: 'Testville',
      zip: 'K1A0A3',
      yard_sign: 'yes',
    };
    await controller.submitFormPublic(tenant(), 'sign-intake-dup-a', payload, '127.0.0.33');
    await controller.submitFormPublic(tenant(), 'sign-intake-dup-b', payload, '127.0.0.34');
    const requests = await db
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(requests).toHaveLength(1);
  });

  it('on a plan without deliveries the answer is stored but no request is created', async () => {
    await db
      .updateTable('tenants')
      .set({ subscription_plan: 'grassroots', campaign_addon_status: null })
      .where('id', '=', tenantId)
      .execute();
    await seedYardSignForm('sign-intake-plan-gate');
    await controller.submitFormPublic(
      tenant(),
      'sign-intake-plan-gate',
      {
        email: 'gated@example.com',
        full_name: 'Gale Ted',
        street1: '7 Pine St',
        city: 'Testville',
        zip: 'K1A0A4',
        yard_sign: 'yes',
      },
      '127.0.0.35',
    );
    const requests = await db
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(requests).toHaveLength(0);
    const submission = await db
      .selectFrom('form_submissions')
      .select(['answers'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    const answers = typeof submission.answers === 'string' ? JSON.parse(submission.answers) : submission.answers;
    expect(answers['yard_sign']).toBe('yes');
  });

  it('a stray yard_sign key on a form whose field is OFF creates nothing', async () => {
    const fieldsOff = YARD_SIGN_FIELDS.map((f) => (f.key === 'yard_sign' ? { ...f, on: false } : f));
    const formId = randomUUID();
    await db
      .insertInto('web_forms')
      .values({
        id: formId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Off form',
        slug: 'sign-intake-field-off',
        status: 'published',
        fields: JSON.stringify(fieldsOff),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await controller.submitFormPublic(
      tenant(),
      'sign-intake-field-off',
      {
        email: 'stray@example.com',
        full_name: 'Stray Key',
        street1: '2 Birch St',
        city: 'Testville',
        zip: 'K1A0A5',
        yard_sign: 'yes',
      },
      '127.0.0.36',
    );
    const requests = await db
      .selectFrom('delivery_requests')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(requests).toHaveLength(0);
  });
});
