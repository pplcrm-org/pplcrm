import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sql } from 'kysely';

import { BaseRepository } from '../../lib/base.repo';
import { torontoYear } from '../donations/donation-time';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { PersonsRepo } from '../persons/repositories/persons.repo';

/**
 * End-to-end proof of the activity-history rule fields (engagement-stats.ts) against real
 * Postgres: the numeric operators compile, the pstats/hstats laterals correlate to the right
 * rows, campaign scoping holds, and NULL reads as "never happened". This is the spec that
 * catches a broken lateral or a silently-dropped rule — the frontend parity spec only proves
 * the field NAMES line up.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n: number): Date => new Date(Date.now() - n * DAY_MS);

interface Seed {
  tenantId: string;
  userId: string;
  campaignA: string;
  campaignB: string;
  household1: string;
  household2: string;
  personActive: string;
  personQuiet: string;
}

async function seed(db: typeof BaseRepository.dbInstance): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignA = rand();
  const campaignB = rand();
  const household1 = rand();
  const household2 = rand();
  const personActive = rand();
  const personQuiet = rand();

  await db.insertInto('tenants').values({ id: tenantId, name: 'Rule Fields Test' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `t-${userId}@example.com`,
      password: 'x',
      first_name: 'Rule',
      last_name: 'Tester',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  for (const id of [campaignA, campaignB]) {
    await db
      .insertInto('campaigns')
      .values({
        id,
        tenant_id: tenantId,
        admin_id: userId,
        name: `C-${id}`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }
  for (const [id, num] of [
    [household1, '1'],
    [household2, '2'],
  ] as const) {
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignA,
        street_num: num,
        street1: 'Elm St',
        city: 'Testville',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }
  for (const [id, householdId, first, email] of [
    [personActive, household1, 'Avery', `active-${personActive}@example.com`],
    [personQuiet, household2, 'Quinn', `quiet-${personQuiet}@example.com`],
  ] as const) {
    await db
      .insertInto('persons')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignA,
        household_id: householdId,
        first_name: first,
        last_name: 'Person',
        email,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  // Donations for the active person in campaign A: $150.00 today, so that it is in this year on
  // every day of the year, and an old gift 400 days ago — so last-donation recency and this-year total diverge.
  await db
    .insertInto('donations')
    .values([
      {
        tenant_id: tenantId,
        campaign_id: campaignA,
        person_id: personActive,
        amount: 15000,
        status: 'succeeded',
        created_at: daysAgo(0),
      },
      {
        tenant_id: tenantId,
        campaign_id: campaignA,
        person_id: personActive,
        amount: 5000,
        status: 'succeeded',
        created_at: daysAgo(400),
      },
    ])
    .execute();
  await db
    .insertInto('donation_pledges')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignA,
      person_id: personActive,
      monthly_amount: 2500,
      status: 'active',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // A knock on household 1's door three days ago, on a campaign-A turf.
  const turfId = rand();
  await db
    .insertInto('turfs')
    .values({
      id: turfId,
      tenant_id: tenantId,
      campaign_id: campaignA,
      name: 'Turf 1',
      status: 'active',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('turf_knocks')
    .values({
      tenant_id: tenantId,
      turf_id: turfId,
      household_id: household1,
      outcome: 'conversation',
      source: 'companion',
      knocked_at: daysAgo(3),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // A newsletter open ten days ago, keyed by the active person's email.
  const newsletterId = rand();
  await db
    .insertInto('newsletters')
    .values({
      id: newsletterId,
      tenant_id: tenantId,
      campaign_id: campaignA,
      name: 'Test letter',
      status: 'sent',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('person_newsletter_engagements')
    .values({
      tenant_id: tenantId,
      newsletter_id: newsletterId,
      email: `active-${personActive}@example.com`,
      open_count: 2,
      click_count: 0,
      has_unsubscribed: false,
      hard_bounced: false,
      soft_bounced: false,
      first_opened_at: daysAgo(30),
      last_opened_at: daysAgo(10),
    })
    .execute();

  // An event registration 20 days ago (campaign A event).
  const eventId = rand();
  await db
    .insertInto('events')
    .values({
      id: eventId,
      tenant_id: tenantId,
      campaign_id: campaignA,
      name: 'Rally',
      slug: `rally-${eventId}`,
      start_time: daysAgo(15),
      // events_end_after_start_check is a STRICT '>', so the same instant twice is rejected.
      end_time: new Date(daysAgo(15).getTime() + 60 * 60 * 1000),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('event_registrations')
    .values({
      tenant_id: tenantId,
      event_id: eventId,
      person_id: personActive,
      status: 'attended',
      created_at: daysAgo(20),
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // A volunteer shift that started seven days ago, attended.
  const shiftEventId = rand();
  await db
    .insertInto('volunteer_events')
    .values({
      id: shiftEventId,
      tenant_id: tenantId,
      name: 'Phone bank',
      slug: `phone-bank-${shiftEventId}`,
      start_time: daysAgo(7),
      end_time: daysAgo(7),
      is_private: false,
      send_reminder: false,
      send_signup_confirmation: false,
      send_volunteer_alert: false,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('volunteer_shifts')
    .values({
      tenant_id: tenantId,
      event_id: shiftEventId,
      person_id: personActive,
      status: 'attended',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  return { tenantId, userId, campaignA, campaignB, household1, household2, personActive, personQuiet };
}

async function cleanup(db: typeof BaseRepository.dbInstance, tenantId: string): Promise<void> {
  await db.deleteFrom('canvass_shifts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('person_connections').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('form_submissions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('web_forms').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('volunteer_shifts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('volunteer_events').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('event_registrations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('events').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('person_newsletter_engagements').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_knocks').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

function ruleModel(field: string, op: string, value: string) {
  return {
    kind: 'group' as const,
    id: 'root',
    conjunction: 'AND' as const,
    rules: [{ kind: 'rule' as const, id: 'r1', field, op, value }],
  };
}

describe('activity-history rule fields (engagement-stats laterals + numeric operators)', () => {
  const personsRepo = new PersonsRepo();
  const householdsRepo = new HouseholdRepo();
  const db = BaseRepository.dbInstance;
  let s: Seed;

  beforeEach(async () => {
    s = await seed(db);
  });

  afterEach(async () => {
    await cleanup(db, s.tenantId);
  });

  async function matchingPersonIds(field: string, op: string, value: string, campaignId?: string): Promise<string[]> {
    const res = await personsRepo.getAllWithAddress({
      tenant_id: s.tenantId,
      options: { campaignId: campaignId ?? s.campaignA, advancedFilterModel: ruleModel(field, op, value) },
    });
    return res.rows.map((r) => String(r['id'])).sort();
  }

  it('last_donation_days: "is at most 30" matches the recent donor only; "is not set" matches the never-donor', async () => {
    expect(await matchingPersonIds('last_donation_days', 'lte', '30')).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_donation_days', 'gt', '30')).toEqual([]);
    expect(await matchingPersonIds('last_donation_days', 'isEmpty', '')).toEqual([s.personQuiet]);
  });

  it('donation_total_year sums only this calendar year, in dollars', async () => {
    // $150 today counts; the $50 gift 400 days ago does not.
    expect(await matchingPersonIds('donation_total_year', 'gte', '100')).toEqual([s.personActive]);
    expect(await matchingPersonIds('donation_total_year', 'gte', '151')).toEqual([]);
  });

  // S2:MONEY-6, D3:money-8, M1:FIN-10. The hosted database runs in UTC; a developer's own may not.
  it.each(['UTC', 'America/Toronto', 'Pacific/Auckland'])(
    'donation_total_year is the year in Toronto, as on receipts, when the database runs in %s',
    async (zone) => {
      const year = torontoYear(new Date());
      const gift = (amount: number, created_at: string) => ({
        tenant_id: s.tenantId,
        campaign_id: s.campaignA,
        person_id: s.personQuiet,
        amount,
        status: 'succeeded',
        created_at: new Date(created_at),
      });
      await db
        .insertInto('donations')
        .values([
          gift(100, `${year}-01-01T04:59:59Z`), // 23:59:59 on 31 December of last year in Toronto
          gift(2000, `${year}-01-01T05:00:00Z`), // midnight on 1 January in Toronto
          gift(40_000, `${year + 1}-01-01T02:00:00Z`), // 21:00 on 31 December of this year
          gift(800_000, `${year + 1}-01-01T05:00:00Z`),
        ])
        .execute();

      const page = await db.transaction().execute(async (trx) => {
        await sql`select set_config('TimeZone', ${zone}, true)`.execute(trx);
        return new PersonsRepo().getAllWithAddress(
          { tenant_id: s.tenantId, options: { campaignId: s.campaignA } },
          trx,
        );
      });
      const row = page.rows.find((r) => String(r['id']) === s.personQuiet);
      expect(Number(row?.['donation_total_year'])).toBe(420);
    },
  );

  // M1:FIN-05
  it('donation_total_year leaves out gifts in another currency than the workspace one', async () => {
    const gift = (amount: number, currency: string) => ({
      tenant_id: s.tenantId,
      campaign_id: s.campaignA,
      person_id: s.personQuiet,
      amount,
      currency,
      status: 'succeeded',
    });
    await db
      .insertInto('donations')
      .values([gift(5_000, 'CAD'), gift(20_000, 'EUR')])
      .execute();
    expect(await matchingPersonIds('donation_total_year', 'lte', '50')).toEqual([s.personQuiet]);
    await db
      .insertInto('settings')
      .values({ tenant_id: s.tenantId, key: 'organization.currency', value: JSON.stringify('EUR') })
      .execute();
    expect(await matchingPersonIds('donation_total_year', 'gte', '200')).toEqual([s.personQuiet]);
  });

  it('has_active_pledge answers yes/no through the boolean cast', async () => {
    expect(await matchingPersonIds('has_active_pledge', 'eq', 'true')).toEqual([s.personActive]);
    expect(await matchingPersonIds('has_active_pledge', 'eq', 'false')).toEqual([s.personQuiet]);
  });

  it('last_knock_days reads the household door through the campaign turf', async () => {
    expect(await matchingPersonIds('last_knock_days', 'lte', '10')).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_knock_days', 'isEmpty', '')).toEqual([s.personQuiet]);
  });

  it('last_attended_days and last_no_show_days read the date of the event, in its campaign only', async () => {
    expect(await matchingPersonIds('last_attended_days', 'equals', '15')).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_attended_days', 'isNotEmpty', '', s.campaignB)).toEqual([]);
    expect(await matchingPersonIds('last_no_show_days', 'isNotEmpty', '')).toEqual([]);

    await db
      .updateTable('event_registrations')
      .set({ status: 'no_show' })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    expect(await matchingPersonIds('last_attended_days', 'isNotEmpty', '')).toEqual([]);
    expect(await matchingPersonIds('last_no_show_days', 'lte', '20')).toEqual([s.personActive]);
  });

  it('last_shift_days counts a canvassing outing as volunteering', async () => {
    expect(await matchingPersonIds('last_shift_days', 'isEmpty', '')).toEqual([s.personQuiet]);
    const turf = await db
      .selectFrom('turfs')
      .select('id')
      .where('tenant_id', '=', s.tenantId)
      .executeTakeFirstOrThrow();
    await db
      .insertInto('canvass_shifts')
      .values({
        tenant_id: s.tenantId,
        turf_id: turf.id,
        campaign_id: s.campaignA,
        volunteer_person_id: s.personQuiet,
        canvasser_name: 'Quinn',
        started_at: daysAgo(2),
        last_activity_at: daysAgo(2),
        ended_at: daysAgo(2),
      })
      .execute();
    expect(await matchingPersonIds('last_shift_days', 'lte', '3')).toEqual([s.personQuiet]);
  });

  it('referral_count counts each referred person once, from either side of the connection', async () => {
    expect(await matchingPersonIds('referral_count', 'equals', '0')).toEqual([s.personActive, s.personQuiet].sort());
    const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
    await db
      .insertInto('person_connections')
      .values([
        { ...by, from_person_id: s.personQuiet, to_person_id: s.personActive, relation_type: 'referred_by' },
        { ...by, from_person_id: s.personActive, to_person_id: s.personQuiet, relation_type: 'referred_to' },
      ])
      .execute();
    expect(await matchingPersonIds('referral_count', 'equals', '1')).toEqual([s.personActive]);
    expect(await matchingPersonIds('referral_count', 'gte', '2')).toEqual([]);
  });

  it('survey_issues finds what was said at the door and on a survey form, in that campaign only', async () => {
    await db
      .updateTable('turf_knocks')
      .set({ person_id: s.personActive, issues: ['Housing', 'Transit'] })
      .where('tenant_id', '=', s.tenantId)
      .execute();
    const formId = randomUUID();
    const by = { tenant_id: s.tenantId, createdby_id: s.userId, updatedby_id: s.userId };
    await db
      .insertInto('web_forms')
      .values({ ...by, id: formId, campaign_id: s.campaignA, name: 'Survey', slug: `survey-${formId}` })
      .execute();
    await db
      .insertInto('form_submissions')
      .values({
        tenant_id: s.tenantId,
        form_id: formId,
        person_id: s.personQuiet,
        answers: JSON.stringify({ issues: 'Child care, Transit' }),
      })
      .execute();

    expect(await matchingPersonIds('survey_issues', 'contains', 'transit')).toEqual(
      [s.personActive, s.personQuiet].sort(),
    );
    expect(await matchingPersonIds('survey_issues', 'equals', 'Housing')).toEqual([s.personActive]);
    expect(await matchingPersonIds('survey_issues', 'equals', 'Child care')).toEqual([s.personQuiet]);
    expect(await matchingPersonIds('survey_issues', 'isEmpty', '')).toEqual([]);
    // What people told one campaign stays with it.
    expect(await matchingPersonIds('survey_issues', 'isNotEmpty', '', s.campaignB)).toEqual([]);
  });

  // field2-4: an undone result is not a visit for a smart list either.
  it('last_knock_days ignores a result that was undone', async () => {
    const knock = await db
      .updateTable('turf_knocks')
      .set({ outcome: 'no_answer' })
      .where('tenant_id', '=', s.tenantId)
      .returning(['turf_id', 'household_id', 'knocked_at', 'createdby_id'])
      .executeTakeFirstOrThrow();
    expect(await matchingPersonIds('last_knock_days', 'lte', '10')).toEqual([s.personActive]);

    await db
      .insertInto('turf_knocks')
      .values({
        tenant_id: s.tenantId,
        turf_id: knock.turf_id,
        household_id: knock.household_id,
        outcome: 'cleared',
        source: 'companion',
        knocked_at: knock.knocked_at,
        createdby_id: knock.createdby_id,
        updatedby_id: knock.createdby_id,
      })
      .execute();
    expect(await matchingPersonIds('last_knock_days', 'lte', '10')).toEqual([]);
    const households = await householdsRepo.getAllWithPeopleCount({
      tenant_id: s.tenantId,
      options: { campaignId: s.campaignA, advancedFilterModel: ruleModel('last_knock_days', 'lte', '10') },
    });
    expect(households.rows).toEqual([]);
  });

  it('last_newsletter_open_days keys on the person email', async () => {
    expect(await matchingPersonIds('last_newsletter_open_days', 'lte', '30')).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_newsletter_open_days', 'gt', '30')).toEqual([]);
  });

  it('last_event_days counts non-cancelled registrations on this campaign', async () => {
    expect(await matchingPersonIds('last_event_days', 'lte', '30')).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_event_days', 'lte', '10')).toEqual([]);
  });

  it('last_shift_days measures the shift date, not the signup', async () => {
    expect(await matchingPersonIds('last_shift_days', 'lte', '10')).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_shift_days', 'lte', '3')).toEqual([]);
  });

  it('campaign scoping: another campaign sees no donations, knocks or events', async () => {
    expect(await matchingPersonIds('last_donation_days', 'lte', '3650', s.campaignB)).toEqual([]);
    expect(await matchingPersonIds('last_knock_days', 'lte', '3650', s.campaignB)).toEqual([]);
    expect(await matchingPersonIds('last_event_days', 'lte', '3650', s.campaignB)).toEqual([]);
    // Newsletter opens and shifts are deliberately workspace-wide.
    expect(await matchingPersonIds('last_newsletter_open_days', 'lte', '3650', s.campaignB)).toEqual([s.personActive]);
    expect(await matchingPersonIds('last_shift_days', 'lte', '3650', s.campaignB)).toEqual([s.personActive]);
  });

  it.each(['lte', 'equals'])('a value that is not a number is refused as a wrong input (%s)', async (op) => {
    // It used to be left out, so that the list held everybody.
    await expect(matchingPersonIds('last_donation_days', op, 'abc')).rejects.toMatchObject({
      status: 400,
      message:
        'A rule that compares with a number has a value that is not a number. Open the rules and enter a number.',
    });
  });

  it('control: a number typed with spaces around it is read as that number', async () => {
    expect(await matchingPersonIds('last_donation_days', 'lte', ' 3650 ')).toEqual([s.personActive]);
  });

  it('household lists get knock recency too', async () => {
    const res = await householdsRepo.getAllWithPeopleCount({
      tenant_id: s.tenantId,
      options: { campaignId: s.campaignA, advancedFilterModel: ruleModel('last_knock_days', 'lte', '10') },
    });
    expect(res.rows.map((r) => String(r['id']))).toEqual([s.household1]);
    const never = await householdsRepo.getAllWithPeopleCount({
      tenant_id: s.tenantId,
      options: { campaignId: s.campaignA, advancedFilterModel: ruleModel('last_knock_days', 'isEmpty', '') },
    });
    expect(never.rows.map((r) => String(r['id']))).toEqual([s.household2]);
  });

  it('the preview rows carry the stat columns the rules filter on (select parity)', async () => {
    const res = await personsRepo.getAllWithAddress({
      tenant_id: s.tenantId,
      options: { campaignId: s.campaignA, advancedFilterModel: ruleModel('last_donation_days', 'lte', '30') },
    });
    const row = res.rows.find((r) => String(r['id']) === s.personActive);
    expect(row).toBeDefined();
    // Without Number(), which turns a missing value (null) into 0 too.
    expect(row?.['last_donation_days']).toBe(0);
    expect(Number(row?.['donation_total_year'])).toBe(150);
    expect(row?.['has_active_pledge']).toBe(true);
    expect(Number(row?.['last_knock_days'])).toBe(3);
  });

  it('a page without a rule carries the same rows as a page whose rule reads the statistics', async () => {
    // Without such a rule the statistics come from a second query for the people on the page.
    const page = async (advancedFilterModel?: ReturnType<typeof ruleModel>) =>
      (
        await personsRepo.getAllWithAddress({
          tenant_id: s.tenantId,
          options: { campaignId: s.campaignA, advancedFilterModel },
        })
      ).rows;
    const plain = await page();
    const active = await page(ruleModel('has_active_pledge', 'eq', 'true'));
    const quiet = await page(ruleModel('has_active_pledge', 'eq', 'false'));
    expect(active).toHaveLength(1);
    expect(quiet).toHaveLength(1);
    expect(plain).toHaveLength(2);
    expect(plain).toEqual(expect.arrayContaining([...active, ...quiet]));
    expect(active[0]).toMatchObject({ last_event_days: expect.any(Number), last_shift_days: expect.any(Number) });
  });
});
