import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgMode } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { seedStarterForms, seedStarterTags } from '../auth/onboarding-seed';
import { DonationReceiptsController } from '../donations/receipts/controller';
import { ensureSystemLists } from '../lists/system-lists';
import { DEMO_DATASETS } from './demo-datasets';
import { deleteDemoData, seedDemoData } from './demo-seed';

/**
 * Signup fills in the office of the workspace's own campaign when the user gave none. That campaign
 * stays when the demo data is removed, and a tax receipt prints the name of its seat.
 */

useExclusiveDbLock(DB_TEST_LOCKS.RECEIPT_COUNTERS);

const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('the sample office on the workspace campaign, after the demo data is removed', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let placeholderId: string;

  /** The rows that signup writes for one new workspace, with step 2 answered "charity". */
  beforeEach(async () => {
    [tenantId, userId, campaignId, placeholderId] = [rand(), rand(), rand(), rand()];
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Sample Office Charity' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `sample-office-${userId}@example.com`,
        password: 'x',
        first_name: 'Owner',
        last_name: 'One',
        role: 'owner',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        ...audit,
        id: campaignId,
        admin_id: userId,
        name: 'Sample Office Office',
        kind: 'office',
        status: 'active',
      })
      .execute();
    await db
      .insertInto('households')
      .values({ ...audit, id: placeholderId, campaign_id: campaignId, is_placeholder: true })
      .execute();
    await db
      .updateTable('tenants')
      .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: placeholderId })
      .where('id', '=', tenantId)
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db
      .updateTable('tenants')
      .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
      .where('id', '=', tenantId)
      .execute();
    for (const table of [
      'background_jobs',
      'donation_receipt_items',
      'donation_receipts',
      'files',
      'receipt_counters',
      'receipt_statement_runs',
      'donations',
      'settings',
      'web_forms',
      'lists',
      'persons',
      'households',
      'tags',
      'campaigns',
      'user_activity',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function readOffice(): Promise<Record<string, unknown>> {
    return db
      .selectFrom('campaigns')
      .select(['jurisdiction', 'office_region', 'office_locality', 'seat_type', 'seat_name', 'office_title'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .executeTakeFirstOrThrow();
  }

  /** `edit` holds what the user changed on the campaign page before the removal. */
  async function seedAndRemoveDemo(mode: OrgMode, edit?: Record<string, string>): Promise<void> {
    const dataset = DEMO_DATASETS[mode];
    if (!dataset) throw new Error(`no dataset for ${mode}`);
    const ids = { tenant_id: tenantId, user_id: userId };
    const manifest = await db.transaction().execute(async (trx: any) => {
      await seedStarterTags({ ...ids, mode }, trx);
      const forms = await seedStarterForms({ ...ids, campaign_id: campaignId, mode }, trx);
      await ensureSystemLists({ ...ids, campaign_id: campaignId }, trx);
      return seedDemoData(
        { ...ids, campaign_id: campaignId, placeholder_household_id: placeholderId, forms, dataset },
        trx,
      );
    });
    if (edit) {
      await db
        .updateTable('campaigns')
        .set(edit)
        .where('tenant_id', '=', tenantId)
        .where('id', '=', campaignId)
        .execute();
    }
    await db
      .transaction()
      .execute((trx: any) => deleteDemoData({ ...ids, manifest, placeholder_household_id: placeholderId }, trx));
  }

  it('signs out every volunteer phone and ends a code that was asked for', async () => {
    const personId = rand();
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('persons')
      .values({ ...audit, id: personId, campaign_id: campaignId, household_id: placeholderId, first_name: 'Real' })
      .execute();
    const { id: volunteerId } = await db
      .insertInto('companion_volunteers')
      .values({
        ...audit,
        person_id: personId,
        status: 'approved',
        verify_code_hash: 'x',
        verify_code_expires_at: new Date(Date.now() + 60_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: tenantId,
        volunteer_id: volunteerId,
        token_hash: `demo-${volunteerId}`,
        expires_at: new Date(Date.now() + 60_000),
      })
      .execute();

    await seedAndRemoveDemo('nonprofit');

    const session = await db
      .selectFrom('companion_sessions')
      .select('revoked_at')
      .where('tenant_id', '=', tenantId)
      .where('volunteer_id', '=', volunteerId)
      .executeTakeFirstOrThrow();
    expect(session.revoked_at).not.toBeNull();
    const volunteer = await db
      .selectFrom('companion_volunteers')
      .select(['status', 'verify_code_hash'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', volunteerId)
      .executeTakeFirstOrThrow();
    expect(volunteer).toEqual({ status: 'approved', verify_code_hash: null });
  });

  async function issueReceiptForRealGift(): Promise<Record<string, unknown>> {
    const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('settings')
      .values(
        Object.entries({
          'receipts.regime': 'cra_charity',
          'receipts.mode': 'per_gift',
          'receipts.org_legal_name': 'Sample Office Charity',
          'receipts.org_address': '1 Test Way, Toronto, ON',
          'receipts.registration_number': '123456789 RR 0001',
          'receipts.place_of_issue': 'Toronto',
          'receipts.signatory_name': 'Pat Signer',
          'receipts.number_prefix': 'T',
        }).map(([key, value]) => ({ ...audit, key, value: JSON.stringify(value) })),
      )
      .execute();
    const person = await db
      .insertInto('persons')
      .values({
        ...audit,
        campaign_id: campaignId,
        household_id: placeholderId,
        first_name: 'Dana',
        last_name: 'Donor',
        email: 'dana@example.com',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const gift = await db
      .insertInto('donations')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: person.id,
        amount: 10000,
        status: 'succeeded',
        method: 'cash',
        first_name: 'Dana',
        last_name: 'Donor',
        email: 'dana@example.com',
        street: '12 Maple Ave',
        city: 'Toronto',
        state: 'ON',
        zip: 'M5V 1A1',
        country: 'Canada',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const receipt = await new DonationReceiptsController().issueReceipt(
      { tenant_id: tenantId, user_id: userId } as never,
      String(gift.id),
      {},
    );
    const row = await db
      .selectFrom('donation_receipts')
      .select('issuer_snapshot')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', receipt.id)
      .executeTakeFirstOrThrow();
    return row.issuer_snapshot;
  }

  it('a charity that never had demo data issues a tax receipt with no electoral district', async () => {
    const snapshot = await issueReceiptForRealGift();
    expect(snapshot['org_legal_name']).toBe('Sample Office Charity');
    expect(snapshot['electoral_district']).toBeUndefined();
  });

  it('the tax receipt of a charity does not name the sample electoral district', async () => {
    await seedAndRemoveDemo('nonprofit');
    const snapshot = await issueReceiptForRealGift();
    expect(snapshot['org_legal_name']).toBe('Sample Office Charity');
    expect(snapshot['electoral_district']).toBeUndefined();
  });

  it('an unchanged sample office is taken back', async () => {
    await seedAndRemoveDemo('nonprofit');
    expect(await readOffice()).toEqual({
      jurisdiction: 'other',
      office_region: null,
      office_locality: null,
      seat_type: 'district',
      seat_name: null,
      office_title: null,
    });
  });

  it('a user who named their own ward keeps the city, the province and the title around it', async () => {
    await seedAndRemoveDemo('office', { seat_name: 'Kitchissippi' });
    expect(await readOffice()).toEqual({
      jurisdiction: 'ca_municipal',
      office_region: 'ON',
      office_locality: 'Ottawa',
      seat_type: 'district',
      seat_name: 'Kitchissippi',
      office_title: 'Councillor',
    });
  });

  it('the sample ward name goes also when the user changed another part of the office', async () => {
    await seedAndRemoveDemo('office', { office_locality: 'Toronto' });
    expect(await readOffice()).toMatchObject({
      jurisdiction: 'ca_municipal',
      office_locality: 'Toronto',
      seat_name: null,
    });
  });

  it('an office the user declared at signup is kept, also when it equals the sample', async () => {
    const declared = {
      jurisdiction: 'ca_municipal',
      office_region: 'ON',
      office_locality: 'Ottawa',
      seat_type: 'district',
      seat_name: 'Somerset',
      office_title: 'Councillor',
    };
    await db.updateTable('campaigns').set(declared).where('id', '=', campaignId).execute();
    await seedAndRemoveDemo('office');
    expect(await readOffice()).toEqual(declared);
  });
});
