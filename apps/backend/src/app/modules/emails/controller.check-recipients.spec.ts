import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EmailsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

// Integration tests for the inbox's pre-send do-not-contact check (emails.checkRecipients).
// An address is reported when a person with it (primary or secondary email) is do-not-contact
// for email, or when the address has a spam-complaint / manual suppression. Hard bounces and
// invalid-address suppressions are deliverability, not consent, and are not reported.
describe('EmailsController.checkRecipients (integration)', () => {
  const controller = new EmailsController();
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let otherTenantId: string;
  let userId: string;
  let householdId: string;

  async function seedTenant(id: string, uid: string): Promise<string> {
    await db.insertInto('tenants').values({ id, name: 'Test Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: uid,
        tenant_id: id,
        email: `user-${uid}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: uid,
        updatedby_id: uid,
      })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ tenant_id: id, createdby_id: uid, updatedby_id: uid })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(household.id);
  }

  async function addPerson(
    tenant: string,
    household: string,
    uid: string,
    values: {
      email?: string;
      email2?: string;
      first_name?: string;
      last_name?: string;
      do_not_contact: boolean;
      do_not_contact_channels?: string[] | null;
    },
  ): Promise<void> {
    await db
      .insertInto('persons')
      .values({
        tenant_id: tenant,
        household_id: household,
        first_name: 'P',
        last_name: 'Q',
        createdby_id: uid,
        updatedby_id: uid,
        ...values,
      })
      .execute();
  }

  beforeEach(async () => {
    tenantId = rand();
    otherTenantId = rand();
    userId = rand();
    householdId = await seedTenant(tenantId, userId);
  });

  afterEach(async () => {
    for (const t of [tenantId, otherTenantId]) {
      await db.deleteFrom('email_suppressions').where('tenant_id', '=', t).execute();
      await db.deleteFrom('persons').where('tenant_id', '=', t).execute();
      await db.deleteFrom('households').where('tenant_id', '=', t).execute();
      await db.deleteFrom('authusers').where('tenant_id', '=', t).execute();
      await db.deleteFrom('tenants').where('id', '=', t).execute();
    }
  });

  it('suggests people of this workspace whose name or address begins with the text', async () => {
    const add = (first_name: string, last_name: string, email?: string) =>
      addPerson(tenantId, householdId, userId, { first_name, last_name, email, do_not_contact: false });
    await add('Ada', 'Lovelace', 'countess@example.com');
    await add('Mary', 'Adams', 'mary@example.com');
    await add('Zoe', 'Quill', 'adele@example.com');
    await add('Adam', 'Noaddress');
    await add('Brad', 'Shadow', 'brad@example.com');
    const otherUser = rand();
    const otherHousehold = await seedTenant(otherTenantId, otherUser);
    await addPerson(otherTenantId, otherHousehold, otherUser, {
      first_name: 'Ada',
      email: 'theirs@example.com',
      do_not_contact: false,
    });

    expect(await controller.suggestRecipients(tenantId, 'AD')).toEqual([
      { name: 'Ada Lovelace', email: 'countess@example.com' },
      { name: 'Mary Adams', email: 'mary@example.com' },
      { name: 'Zoe Quill', email: 'adele@example.com' },
    ]);
    expect(await controller.suggestRecipients(tenantId, 'ada lo')).toHaveLength(1);
    // A typed % is a character, not "anything".
    expect(await controller.suggestRecipients(tenantId, '%%')).toEqual([]);
  });

  it('reports people marked do-not-contact for all channels or for email, by primary or secondary address', async () => {
    await addPerson(tenantId, householdId, userId, { email: 'All@Example.com', do_not_contact: true });
    await addPerson(tenantId, householdId, userId, {
      email: 'emailonly@example.com',
      do_not_contact: true,
      do_not_contact_channels: ['email', 'sms'],
    });
    await addPerson(tenantId, householdId, userId, {
      email: 'primary@example.com',
      email2: 'Second@example.com',
      do_not_contact: true,
    });

    const result = await controller.checkRecipients(tenantId, [
      'all@example.com',
      'EMAILONLY@example.com',
      'second@example.com',
      'all@example.com',
    ]);

    expect(result.doNotContact.sort()).toEqual(['all@example.com', 'emailonly@example.com', 'second@example.com']);
  });

  it('does not report people who are contactable or do-not-contact only on other channels', async () => {
    await addPerson(tenantId, householdId, userId, { email: 'ok@example.com', do_not_contact: false });
    await addPerson(tenantId, householdId, userId, {
      email: 'phoneonly@example.com',
      do_not_contact: true,
      do_not_contact_channels: ['phone', 'sms'],
    });

    const result = await controller.checkRecipients(tenantId, [
      'ok@example.com',
      'phoneonly@example.com',
      'stranger@example.com',
    ]);

    expect(result.doNotContact).toEqual([]);
  });

  it('reports spam-complaint and manual suppressions but not bounces or invalid addresses', async () => {
    await db
      .insertInto('email_suppressions')
      .values([
        { tenant_id: tenantId, email: 'complained@example.com', reason: 'spam_complaint' },
        { tenant_id: tenantId, email: 'manual@example.com', reason: 'manual' },
        { tenant_id: tenantId, email: 'bounced@example.com', reason: 'hard_bounce' },
        { tenant_id: tenantId, email: 'invalid@example.com', reason: 'invalid' },
      ])
      .execute();

    const result = await controller.checkRecipients(tenantId, [
      'Complained@example.com',
      'manual@example.com',
      'bounced@example.com',
      'invalid@example.com',
    ]);

    expect(result.doNotContact.sort()).toEqual(['complained@example.com', 'manual@example.com']);
  });

  it("ignores another tenant's do-not-contact people and suppressions", async () => {
    const otherUser = rand();
    const otherHousehold = await seedTenant(otherTenantId, otherUser);
    await addPerson(otherTenantId, otherHousehold, otherUser, { email: 'theirs@example.com', do_not_contact: true });
    await db
      .insertInto('email_suppressions')
      .values({ tenant_id: otherTenantId, email: 'complaint@example.com', reason: 'spam_complaint' })
      .execute();

    const result = await controller.checkRecipients(tenantId, ['theirs@example.com', 'complaint@example.com']);

    expect(result.doNotContact).toEqual([]);
  });

  it('returns nothing for an empty list without querying', async () => {
    expect(await controller.checkRecipients(tenantId, [])).toEqual({ doNotContact: [] });
  });
});
