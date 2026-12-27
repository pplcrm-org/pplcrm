import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The scan queues its own next run, which is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import { BaseRepository } from '../../lib/base.repo';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  completeEnrollments,
  enrolledIn,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { ListsController } from '../../modules/lists/controller';
import { WorkflowsController } from '../../modules/workflows/controller';
import { handleDetectDateArrivals } from './workflows.handlers';

/**
 * The hourly "Campaign date arrives" scan against the real database, where the driver returns a `date`
 * column as a Date object. The unit tests in workflows.handlers.spec.ts hand it text.
 */
describe('handleDetectDateArrivals on real rows', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const TODAY = '2026-06-15';
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const onlyFirstName = (value: string) => ({
    kind: 'group',
    conjunction: 'AND',
    rules: [{ kind: 'rule', field: 'first_name', op: 'is', value }],
  });
  let w: AutomationWorkspace;
  let listId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    listId = randomId();
    await db
      .insertInto('lists')
      .values({
        id: listId,
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        name: 'Everyone',
        object: 'people',
        is_dynamic: false,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await removeWorkspace(w);
  });

  async function addToList(firstName: string, count = 1): Promise<string[]> {
    const ids = await addPeople(w, firstName, count);
    const INSERT_SIZE = 5000;
    for (let i = 0; i < ids.length; i += INSERT_SIZE) {
      await db
        .insertInto('map_lists_persons')
        .values(
          ids.slice(i, i + INSERT_SIZE).map((person_id) => ({
            tenant_id: w.tenantId,
            list_id: listId,
            person_id,
            createdby_id: w.userId,
            updatedby_id: w.userId,
          })),
        )
        .execute();
    }
    return ids;
  }

  const addCountdown = (days_before: number, conditions?: object): Promise<string> =>
    addAutomation(w, {
      trigger_type: 'date_arrives',
      trigger_event_id: JSON.stringify({ days_before, campaign_id: w.campaignId, list_id: listId }),
      conditions,
    });

  const setEndDate = (enddate: string): Promise<unknown> =>
    db.updateTable('campaigns').set({ enddate }).where('id', '=', w.campaignId).execute();

  /** The scan as it runs `daysLater` days after TODAY. Only the JS clock moves. */
  const scanOn = (daysLater: number): Promise<void> =>
    scanAt(new Date(`${TODAY}T12:00:00Z`).getTime() + daysLater * DAY_MS);

  async function scanAt(instant: number): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(instant);
    await handleDetectDateArrivals(db);
    vi.useRealTimers();
  }

  // E1:EV-01, C2:ADMIN-8, P3:JOBS-1
  it('enrolls everyone on the list on the day the chosen number of days before the end date', async () => {
    const people = [...(await addToList('Alice')), ...(await addToList('Bob'))];
    const countdown = await addCountdown(14);
    await setEndDate('2026-06-29');

    await scanOn(-1);
    expect(await enrolledIn(w, countdown)).toEqual([]);

    await scanOn(0);
    expect((await enrolledIn(w, countdown)).sort()).toEqual(people.sort());
  });

  it('goes on with the next automation when one cannot be scanned', async () => {
    const [alice] = await addToList('Alice');
    const automations = [await addCountdown(14), await addCountdown(14)];
    await setEndDate('2026-06-29');
    const readList = ListsController.prototype.getCurrentMembers;
    let failed = false;
    vi.spyOn(ListsController.prototype, 'getCurrentMembers').mockImplementation(function (
      this: ListsController,
      auth,
      list,
    ) {
      if (!failed && auth.tenant_id === w.tenantId) {
        failed = true;
        return Promise.reject(new Error('The list cannot be read'));
      }
      return readList.call(this, auth, list);
    });

    await scanOn(0);

    const enrolled = [...(await enrolledIn(w, automations[0] ?? '')), ...(await enrolledIn(w, automations[1] ?? ''))];
    expect(enrolled).toEqual([alice]);
  });

  // E1:EV-02
  it('enrolls a person once in each of two automations with the same settings, over the days it may run late', async () => {
    const [alice] = await addToList('Alice');
    const [bob] = await addToList('Bob');
    const everyone = await addCountdown(14);
    const onlyAlice = await addCountdown(14, onlyFirstName('Alice'));
    await setEndDate('2026-06-29');

    for (const daysLate of [0, 1, 2]) {
      await scanOn(daysLate);
      await completeEnrollments(w);
    }

    expect((await enrolledIn(w, everyone)).sort()).toEqual([alice, bob].sort());
    expect(await enrolledIn(w, onlyAlice)).toEqual([alice]);
  });

  // P3:JOBS-1b, with a condition: people who fail it leave no enrollment, so they came first again each day.
  it('reaches the people who meet the condition behind 5,100 who do not', async () => {
    await addToList('Other', 5_100);
    const matches = await addToList('Pat', 3);
    const countdown = await addCountdown(14, onlyFirstName('Pat'));
    await setEndDate('2026-06-29');

    await scanOn(0);

    expect((await enrolledIn(w, countdown)).sort()).toEqual(matches.sort());
  });

  // P3:JOBS-1b, without a condition: a run stopped after 5,000 people, and there are three daily runs.
  it('tries every member of a list of 5,001 people in one run, each once', async () => {
    const people = await addToList('Pat', 5_001);
    await addCountdown(14);
    await setEndDate('2026-06-29');
    // 5,001 real enrollments take too long for a test, and only who is reached matters here.
    const enroll = vi.spyOn(WorkflowsController.prototype, 'enrollIfConditionsMet').mockResolvedValue(true);

    await scanOn(0);

    const reached = enroll.mock.calls.filter(([tenantId]) => tenantId === w.tenantId).map(([, person]) => person.id);
    expect(reached).toHaveLength(people.length);
    expect(new Set(reached.map(String)).size).toBe(people.length);
  });

  it('continues where an interrupted run stopped, without enrolling anyone again', async () => {
    const people = await addToList('Pat', 4);
    const countdown = await addCountdown(14);
    await setEndDate('2026-06-29');
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const enroll = WorkflowsController.prototype.enrollIfConditionsMet;
    let calls = 0;
    const spy = vi.spyOn(WorkflowsController.prototype, 'enrollIfConditionsMet').mockImplementation(async function (
      this: WorkflowsController,
      ...args
    ) {
      calls += 1;
      if (calls > 2) throw new Error('The worker stopped');
      return enroll.apply(this, args);
    });
    await scanOn(0);
    expect(await enrolledIn(w, countdown)).toHaveLength(2);
    await completeEnrollments(w);
    spy.mockRestore();

    await scanOn(0);

    expect((await enrolledIn(w, countdown)).sort()).toEqual(people.sort());
  });

  // Such an enrollment waits until the workspace upgrades, and would then send emails about a past date.
  it.each([
    ['whose plan has no automations', { subscription_plan: 'free' }, 0],
    ['that has paid and still shows demo data', { demo_mode_at: new Date() }, 1],
  ])('a workspace %s: enrollments', async (_name, tenant, expected) => {
    await addToList('Alice');
    const countdown = await addCountdown(14);
    await setEndDate('2026-06-29');
    await db.updateTable('tenants').set(tenant).where('id', '=', w.tenantId).execute();
    await scanOn(0);
    expect(await enrolledIn(w, countdown)).toHaveLength(expected);
  });

  // Automations that were switched on while E1:EV-01 kept them silent must not mail about a date that is over.
  it.each([
    ['on the end date, set to run on that day', 0, TODAY, 1],
    ['the day after the end date, set to run on that day', 0, '2026-06-14', 0],
    ['the day after the end date, set to run one day before', 1, '2026-06-14', 0],
    ['on the end date, set to run two days before', 2, TODAY, 1],
    ['three days after the day it was set to run', 14, '2026-06-26', 0],
  ])('%s: enrollments', async (_name, daysBefore, enddate, expected) => {
    await addToList('Alice');
    const countdown = await addCountdown(daysBefore);
    await setEndDate(enddate);
    await scanOn(0);
    expect(await enrolledIn(w, countdown)).toHaveLength(expected);
  });

  // A05-4: the scan used the UTC day, which starts at 20:00 of the evening before in Toronto.
  describe('the day and the hour are those of the workspace', () => {
    const setTimeZone = (zone: string): Promise<unknown> =>
      db
        .insertInto('settings')
        .values({
          tenant_id: w.tenantId,
          key: 'organization.timezone',
          value: JSON.stringify(zone),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();

    afterEach(async () => {
      await db.deleteFrom('settings').where('tenant_id', '=', w.tenantId).execute();
    });

    // Each automation is set to run on the end date itself, 15 June.
    it.each([
      ['America/Toronto', '20:30 on the evening before', '2026-06-15T00:30:00Z', 0],
      ['America/Toronto', '07:30 on the day', '2026-06-15T11:30:00Z', 0],
      ['America/Toronto', '08:30 on the day', '2026-06-15T12:30:00Z', 1],
      ['America/Toronto', '22:30 on the day', '2026-06-16T02:30:00Z', 1],
      ['America/Toronto', '08:30 on the day after', '2026-06-16T12:30:00Z', 0],
      ['Pacific/Auckland', '09:00 on the day, still 14 June in UTC', '2026-06-14T21:00:00Z', 1],
    ])('%s, %s: enrollments', async (zone, _time, instant, expected) => {
      await setTimeZone(zone);
      await addToList('Alice');
      const countdown = await addCountdown(0);
      await setEndDate('2026-06-15');
      await scanAt(Date.parse(instant));
      expect(await enrolledIn(w, countdown)).toHaveLength(expected);
    });

    it('scans every hour, so that no day is missed, and still enrolls each person once', async () => {
      expect(CRON_JOBS.detect_date_arrivals).toBe(HOUR_MS);
      await setTimeZone('America/Toronto');
      const people = await addToList('Alice', 2);
      const countdown = await addCountdown(2);
      await setEndDate('2026-06-17');

      const midnight = Date.parse('2026-06-15T04:00:00Z');
      for (let hour = 0; hour < 72; hour++) {
        await scanAt(midnight + hour * HOUR_MS);
        await completeEnrollments(w);
      }

      expect((await enrolledIn(w, countdown)).sort()).toEqual(people.sort());
    });

    it('does not enroll a person again for the same end date, whatever the age of the first enrollment', async () => {
      await addToList('Alice');
      const countdown = await addCountdown(0);
      await setEndDate(TODAY);
      await scanOn(0);
      await db
        .updateTable('workflow_enrollments')
        .set({ status: 'completed', next_run_at: null, created_at: new Date('2026-01-01T00:00:00Z') })
        .where('tenant_id', '=', w.tenantId)
        .execute();

      await scanOn(0);

      expect(await enrolledIn(w, countdown)).toHaveLength(1);
    });
  });
});
