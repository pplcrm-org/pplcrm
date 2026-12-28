import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { trpcRouter } from '../modules/trpc';
import { BaseRepository } from './base.repo';
import { signUploadHandle } from './signed-download';
import { StorageService } from './storage.service';
import {
  addCampaign,
  createCampaignWorkspace,
  deleteWorkspace,
  fillCampaign,
  type CampaignRecords,
  type CampaignWorkspace,
} from './test-utils/campaign-workspace';

/**
 * An id that is not a number is refused as a wrong input. These procedures used to hand it to the
 * database, which answered with a failure of its own, so the caller got a server error.
 */
const db = BaseRepository.dbInstance;
let w: CampaignWorkspace;
let x: CampaignRecords;
let periodId: string;

type Api = ReturnType<typeof trpcRouter.createCaller>;
const api = (): Api =>
  trpcRouter.createCaller({
    auth: { tenant_id: w.tenantId, user_id: w.admin.id, session_id: w.admin.session },
  } as any);

const codeOf = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => 'OK',
    (err: { code?: unknown }) => err.code,
  );

const ADDRESS = { country: 'CA', state: 'ON' };
/** A well-formed id that names no record. */
const NOBODY = '999999999999';

/** Each procedure, called with the id under test. The other fields are valid. */
const CALLS: Readonly<Record<string, (id: string) => Promise<unknown>>> = {
  'events.checkSlugUnique': (id) => api().events.checkSlugUnique({ slug: 'a-slug', excludeId: id }),
  'volunteer.checkSlugUnique': (id) => api().volunteer.checkSlugUnique({ slug: 'a-slug', excludeId: id }),
  'exports.delete': (id) => api().exports.delete({ id }),
  'auth.adminTriggerPasswordReset': (id) => api().auth.adminTriggerPasswordReset({ id }),
  'auth.deactivateUser': (id) => api().auth.deactivateUser({ id }),
  'auth.reactivateUser': (id) => api().auth.reactivateUser({ id }),
  'auth.resendInvite': (id) => api().auth.resendInvite({ id }),
  'auth.deletePasskey': (id) => api().auth.deletePasskey({ id }),
  'auth.updatePasskeyName': (id) => api().auth.updatePasskeyName({ id, friendlyName: 'Laptop' }),
  'households.countDistinctWards': (id) => api().households.countDistinctWards({ campaignId: id }),
  'households.seatStatus': (id) => api().households.seatStatus({ householdId: w.shared.household, campaignId: id }),
  'donations.checkEligibility': (id) =>
    api().donations.checkEligibility({ personId: id, amountCents: 1000, address: ADDRESS }),
  'donations.createCheckout': (id) =>
    api().donations.createCheckout({ personId: id, amountCents: 1000, address: ADDRESS }),
  'donations.createRecurringCheckout': (id) =>
    api().donations.createRecurringCheckout({ personId: id, monthlyAmountCents: 1000, address: ADDRESS }),
  'donations.getPersonPledges': (id) => api().donations.getPersonPledges(id),
  'donations.cancelPledge': (id) => api().donations.cancelPledge({ pledgeId: id }),
  'donations.createDonationPeriod': (id) =>
    api().donations.createDonationPeriod({
      name: `Period ${id}`,
      start_date: '2031-01-01',
      limit_amount: 500,
      campaign_id: id,
    }),
  'donations.updateDonationPeriod': (id) => api().donations.updateDonationPeriod({ id, name: 'Renamed' }),
  'donations.deleteDonationPeriod': (id) => api().donations.deleteDonationPeriod({ id }),
  'files.getAll': (id) => api().files.getAll({ entityType: 'newsletter', entityId: id }),
  'files.registerFile': (id) =>
    api().files.registerFile({
      filename: 'a.txt',
      uploadHandle: signUploadHandle(`uploads/${w.tenantId}/1_a.txt`, w.tenantId),
      sha256Hex: 'a'.repeat(64),
      entityType: 'newsletter',
      entityId: id,
    }),
  'tags.getAdminList': (id) => api().tags.getAdminList({ type: 'tag', campaignId: id }),
  // The options that every list page sends.
  'persons.getAll for a list': (id) => api().persons.getAll({ listId: id }),
  'persons.getAll for a campaign': (id) => api().persons.getAll({ campaignId: id }),
  'activity.getFeed for a user': (id) => api().activity.getFeed({ userId: id }),
};

const READ_A_CAMPAIGN: readonly string[] = [
  'households.countDistinctWards',
  'households.seatStatus',
  'donations.createDonationPeriod',
  'tags.getAdminList',
  'persons.getAll for a campaign',
];

/** The id of a real record where the procedure needs one; the others get an id that names nothing. */
function validId(name: string): string {
  if (READ_A_CAMPAIGN.includes(name)) return x.campaign;
  return name === 'donations.updateDonationPeriod' ? periodId : NOBODY;
}

describe('an id that is not a number', () => {
  beforeAll(async () => {
    w = await createCampaignWorkspace();
    x = await fillCampaign(w, await addCampaign(w));
    const period = await db
      .selectFrom('donation_periods')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    periodId = String(period.id);
    // The size of an uploaded file is read from storage, which specs cannot reach.
    vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValue(0);
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await deleteWorkspace(w.tenantId);
  }, 60_000);

  it.each(Object.entries(CALLS))('is refused as a wrong input by %s', async (_name, call) => {
    for (const id of ['abc', '12abc', '1.5', '99999999999999999999']) {
      expect(await codeOf(call(id))).toBe('BAD_REQUEST');
    }
  });

  it.each(Object.entries(CALLS))('control: %s still takes an id that is a number', async (name, call) => {
    const code = await codeOf(call(validId(name)));
    expect(['BAD_REQUEST', 'INTERNAL_SERVER_ERROR']).not.toContain(code);
  });

  it('control: an event is not counted against its own address, with or without an id to leave out', async () => {
    const event = await db
      .selectFrom('events')
      .select('slug')
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', x.event)
      .executeTakeFirstOrThrow();
    const check = (excludeId?: string | null) => api().events.checkSlugUnique({ slug: event.slug, excludeId });
    expect(await check(x.event)).toEqual({ unique: true });
    for (const none of [undefined, null, '']) expect(await check(none)).toEqual({ unique: false });
  });

  it('control: an export is deleted by its id', async () => {
    const row = await db
      .insertInto('data_exports')
      .values({ tenant_id: w.tenantId, user_id: w.admin.id, entity: 'persons', file_name: 'x.csv', status: 'failed' })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect(await api().exports.delete({ id: String(row.id) })).toEqual({ success: true });
    const left = await db
      .selectFrom('data_exports')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', row.id)
      .execute();
    expect(left).toEqual([]);
  });
});
