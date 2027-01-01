import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../env', () => ({
  env: {
    apiUrl: 'https://api.test',
    appUrl: 'https://app.test',
    sharedSecret: 'test-secret',
    sendgridFreeTierSubuser: '',
  },
}));
// The drip handler self-reschedules through the real background_jobs table; pin it shut so the
// fake-db tests below never need to model that transaction.
// Partial mock: cron-registry.ts imports the interval constants from this module, so only the
// scheduling side effect is stubbed — the real constants flow through.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/jobs/reschedule')>();
  return { ...actual, scheduleNextRun: vi.fn() };
});
// The SLA-breach scan dynamically imports the controller to enroll through the normal
// trigger path; stub it so the fake-db tests can assert the enrollment call.
const triggerWorkflowSpy = vi.hoisted(() => vi.fn());
// The date-arrivals scan enrolls into the scanned workflow only, so it calls this one instead.
const enrollSpy = vi.hoisted(() => vi.fn());
vi.mock('../../modules/workflows/controller', () => ({
  WorkflowsController: class {
    public triggerWorkflow = triggerWorkflowSpy;
    public enrollIfConditionsMet = enrollSpy;
    public whoMeetsConditions = (_tenantId: string, people: { id: string }[]): Promise<Set<string>> =>
      Promise.resolve(new Set(people.map((person) => String(person.id))));
  },
}));
// The date-arrivals scan dynamically imports the lists controller for live list membership;
// stub it so the fake-db tests control who is "on the list".
const getCurrentMembersSpy = vi.hoisted(() => vi.fn());
vi.mock('../../modules/lists/controller', () => ({
  ListsController: class {
    public getCurrentMembers = getCurrentMembersSpy;
  },
}));

import { AUTOMATION_PHONE_UNVERIFIED_MESSAGE } from '../../modules/newsletters/send-guards';
import {
  detectTaskSlaBreaches,
  evaluateSendCondition,
  executeActionStep,
  handleDetectDateArrivals,
  handleProcessDripWorkflows,
} from './workflows.handlers';

const OPENED = { opened_at: new Date('2026-07-01T00:00:00Z'), clicked_at: null };
const CLICKED = { opened_at: new Date('2026-07-01T00:00:00Z'), clicked_at: new Date('2026-07-01T01:00:00Z') };
const UNTOUCHED = { opened_at: null, clicked_at: null };

describe('evaluateSendCondition', () => {
  it('previous_not_opened sends only when the previous email went unopened', () => {
    expect(evaluateSendCondition('previous_not_opened', UNTOUCHED)).toEqual({ send: true });
    expect(evaluateSendCondition('previous_not_opened', OPENED).send).toBe(false);
    expect(evaluateSendCondition('previous_not_opened', CLICKED).send).toBe(false);
  });

  it('previous_not_clicked tolerates opens but not clicks', () => {
    expect(evaluateSendCondition('previous_not_clicked', OPENED)).toEqual({ send: true });
    expect(evaluateSendCondition('previous_not_clicked', CLICKED).send).toBe(false);
  });

  it('previous_opened and previous_clicked require the engagement', () => {
    expect(evaluateSendCondition('previous_opened', OPENED)).toEqual({ send: true });
    expect(evaluateSendCondition('previous_opened', UNTOUCHED).send).toBe(false);
    expect(evaluateSendCondition('previous_clicked', CLICKED)).toEqual({ send: true });
    expect(evaluateSendCondition('previous_clicked', OPENED).send).toBe(false);
  });

  it('with no earlier email, negative conditions send and positive conditions skip', () => {
    expect(evaluateSendCondition('previous_not_opened', null)).toEqual({ send: true });
    expect(evaluateSendCondition('previous_not_clicked', null)).toEqual({ send: true });
    expect(evaluateSendCondition('previous_opened', null).send).toBe(false);
    expect(evaluateSendCondition('previous_clicked', null).send).toBe(false);
  });

  it('skip verdicts carry a human-readable narration', () => {
    const verdict = evaluateSendCondition('previous_not_opened', OPENED);
    expect(verdict.send).toBe(false);
    if (!verdict.send) expect(verdict.reason).toMatch(/opened the previous email/);
  });
});

/**
 * Minimal Kysely stand-in: canned rows per table (a single object is treated as a one-row
 * result), with every `insertInto(...).values` / `updateTable(...).set` recorded for
 * assertions. `transaction().execute(cb)` hands the same fake back as the trx.
 */
function makeFakeDb(data: Record<string, unknown>) {
  const inserts: { table: string; values: Record<string, unknown> }[] = [];
  const updates: { table: string; values: Record<string, unknown> }[] = [];
  const state = { transactionCalls: 0 };

  const rowsFor = (table: string): unknown[] => {
    const v = data[table.replace(/ as \w+$/, '')];
    if (v === undefined) return [];
    return Array.isArray(v) ? v : [v];
  };

  const makeBuilder = (table: string): Record<string, unknown> => {
    const b: Record<string, unknown> = {};
    const chain = (): Record<string, unknown> => b;
    for (const m of [
      'innerJoin',
      'select',
      'selectAll',
      'where',
      'orderBy',
      'limit',
      'offset',
      'forUpdate',
      'forShare',
      'skipLocked',
      'groupBy',
      'onConflict',
      'returning',
    ]) {
      b[m] = vi.fn(chain);
    }
    b['$if'] = vi.fn((condition: boolean, change: (qb: unknown) => unknown) => (condition ? change(b) : b));
    b['set'] = vi.fn((values: Record<string, unknown>): Record<string, unknown> => {
      updates.push({ table, values });
      return b;
    });
    b['values'] = vi.fn((values: Record<string, unknown>): Record<string, unknown> => {
      inserts.push({ table, values });
      return b;
    });
    b['execute'] = vi.fn(async () => rowsFor(table));
    b['executeTakeFirst'] = vi.fn(async () => rowsFor(table)[0]);
    b['executeTakeFirstOrThrow'] = vi.fn(async () => {
      const row = rowsFor(table)[0];
      if (!row) throw new Error(`makeFakeDb: no canned row for ${table}`);
      return row;
    });
    return b;
  };

  const db: Record<string, unknown> = {
    selectFrom: vi.fn((t: string) => makeBuilder(String(t))),
    updateTable: vi.fn((t: string) => makeBuilder(String(t))),
    insertInto: vi.fn((t: string) => makeBuilder(String(t))),
  };
  db['transaction'] = vi.fn(() => {
    state.transactionCalls += 1;
    return { execute: vi.fn((cb: (trx: unknown) => Promise<unknown>) => cb(db)) };
  });
  return { db, inserts, updates, state };
}

const DUE_ENROLLMENT = {
  id: 'e1',
  tenant_id: '42',
  workflow_id: 'w1',
  person_id: 'p1',
  status: 'active',
  current_step_number: 1,
  next_run_at: new Date('2026-07-01T00:00:00Z'),
  enrolled_at: new Date('2026-06-30T00:00:00Z'),
};

describe('handleProcessDripWorkflows plan gate', () => {
  it('defers enrollments of a tenant whose plan lacks automations without running anything', async () => {
    const { db, inserts, updates } = makeFakeDb({
      workflow_enrollments: [DUE_ENROLLMENT],
      tenants: { subscription_plan: 'free' },
    });
    await handleProcessDripWorkflows(db as any);

    // No step ran, so nothing was recorded: the enrollment is only pushed forward so it resumes
    // cleanly after an upgrade.
    expect(inserts).toEqual([]);
    const deferrals = updates.filter((u) => u.table === 'workflow_enrollments');
    expect(deferrals).toHaveLength(1);
    expect(deferrals[0].values['next_run_at']).toBeInstanceOf(Date);
    expect((deferrals[0].values['next_run_at'] as Date).getTime()).toBeGreaterThan(Date.now());
    expect(deferrals[0].values['status']).toBeUndefined();
  });

  it('processes enrollments normally when the plan includes automations', async () => {
    const { db, state } = makeFakeDb({
      workflow_enrollments: [DUE_ENROLLMENT],
      tenants: { subscription_plan: 'grassroots' },
      // The locked re-select finds the enrollment; the workflow row is gone, so the tick
      // simply completes the enrollment — enough to prove the gate let it through.
      workflows: [],
    });
    await handleProcessDripWorkflows(db as any);
    expect(state.transactionCalls).toBe(1);
  });

  // Demo workspaces may BUILD automations (the tRPC gate resolves demo as the top tier) but
  // processing stays deferred for UNPAID workspaces: a run ends in outbound email, and the
  // seeded demo contacts are reserved example.com addresses that can only bounce.
  it('defers enrollments of an unpaid demo-mode tenant', async () => {
    const { db, inserts, updates } = makeFakeDb({
      workflow_enrollments: [DUE_ENROLLMENT],
      // The realistic unpaid demo state is a free/null stored plan (free has no automations
      // feature, so the plan half of the gate already defers; the demo clause additionally
      // covers the one unpaid plan that does include automations — enterprise).
      tenants: { subscription_plan: 'free', demo_mode_at: new Date('2026-08-01T00:00:00Z') },
    });
    await handleProcessDripWorkflows(db as any);

    expect(inserts).toEqual([]);
    const deferrals = updates.filter((u) => u.table === 'workflow_enrollments');
    expect(deferrals).toHaveLength(1);
    expect((deferrals[0].values['next_run_at'] as Date).getTime()).toBeGreaterThan(Date.now());
    expect(deferrals[0].values['status']).toBeUndefined();
  });

  // The paid exemption (REVIEW7 C3): "paid, demo data still present" is the normal transitional
  // state — exiting the demo requires a settled subscription FIRST — and a paying customer's
  // automations (donation thanks, receipts follow-ups) must not silently stall for it.
  it('processes enrollments of a PAID tenant even while demo data is present', async () => {
    const { db, state } = makeFakeDb({
      workflow_enrollments: [DUE_ENROLLMENT],
      tenants: { subscription_plan: 'movement', demo_mode_at: new Date('2026-08-01T00:00:00Z') },
      workflows: [],
    });
    await handleProcessDripWorkflows(db as any);
    expect(state.transactionCalls).toBe(1);
  });
});

describe('executeActionStep send_email sending gates', () => {
  const SETTINGS_ROWS = [
    { key: 'communications.default_from_email', value: 'team@camp.org' },
    { key: 'communications.verified_domains', value: [{ domain: 'camp.org', status: 'verified' }] },
  ];
  const FREE_TENANT = {
    id: '42',
    subscription_plan: 'free',
    subscription_quantity: 1,
    subscription_ends_at: null,
    subscription_status: '',
    created_at: new Date('2026-06-01T00:00:00Z'),
    suspended_at: null,
    sending_paused_at: null,
    sending_phone_verified_at: null,
  };
  const CTX = {
    tenantId: '42',
    workflowId: 'w1',
    enrollmentId: 'e1',
    actorId: 'u1',
    person: { id: 'p1', email: 'sup@example.org', first_name: 'Sam', last_name: 'Lee' },
    step: {
      kind: 'send_email',
      step_number: 1,
      subject: 'Thanks {{first_name}}',
      html_content: '<p>Thank you!</p>',
      plain_text_content: 'Thank you!',
      config: null,
    },
    messageClass: 'relationship',
  };

  it('fails the run when a Free tenant has not verified a sending phone number', async () => {
    const { db } = makeFakeDb({ settings: SETTINGS_ROWS, tenants: FREE_TENANT });
    await expect(executeActionStep(db as any, CTX as any)).rejects.toThrow(AUTOMATION_PHONE_UNVERIFIED_MESSAGE);
  });

  it('sends once the phone is verified, enqueueing the delivery without metering at enqueue time', async () => {
    const { db, inserts } = makeFakeDb({
      settings: SETTINGS_ROWS,
      tenants: { ...FREE_TENANT, sending_phone_verified_at: new Date('2026-07-01T00:00:00Z') },
      newsletter_send_log: { total: 0 },
      background_jobs: { total: 0 },
      workflow_runs: { id: 'r9' },
    });
    const outcome = await executeActionStep(db as any, CTX as any);
    expect(outcome.runRecorded).toBe(true);

    const jobs = inserts.filter((i) => i.table === 'background_jobs');
    expect(jobs).toHaveLength(1);
    // Quota is metered by the delivery handler (meterOnSend), never in the enqueue transaction.
    expect(String(jobs[0].values['payload'])).toContain('"meterOnSend":true');
    expect(inserts.filter((i) => i.table === 'newsletter_send_log')).toHaveLength(0);
  });
});

describe('executeActionStep send_email content', () => {
  const HOSTILE = '<a href="https://evil.test">Claim\r\nBcc: x</a> $& {{last_name}}';

  async function queued(
    step: { subject?: string; html_content?: string | null; plain_text_content?: string | null },
    person: { first_name: string | null; last_name: string | null },
  ): Promise<{ subject: string; html: string; text: string }> {
    const { db, inserts } = makeFakeDb({
      settings: [
        { key: 'communications.default_from_email', value: 'team@camp.org' },
        { key: 'communications.verified_domains', value: [{ domain: 'camp.org', status: 'verified' }] },
      ],
      tenants: {
        id: '42',
        subscription_plan: 'free',
        subscription_quantity: 1,
        subscription_ends_at: null,
        subscription_status: '',
        created_at: new Date('2026-06-01T00:00:00Z'),
        suspended_at: null,
        sending_paused_at: null,
        sending_phone_verified_at: new Date('2026-07-01T00:00:00Z'),
      },
      newsletter_send_log: { total: 0 },
      background_jobs: { total: 0 },
      workflow_runs: { id: 'r9' },
    });
    await executeActionStep(
      db as any,
      {
        tenantId: '42',
        workflowId: 'w1',
        enrollmentId: 'e1',
        actorId: 'u1',
        person: { id: 'p1', email: 'third-party@example.org', ...person },
        step: { kind: 'send_email', step_number: 1, subject: 'Hi', config: null, ...step },
        messageClass: 'relationship',
      } as any,
    );
    return JSON.parse(String(inserts.find((i) => i.table === 'background_jobs')?.values['payload']));
  }

  it('escapes a visitor-supplied name in HTML and leaves it readable in the text and subject', async () => {
    const mail = await queued(
      {
        subject: 'Thanks {{first_name}}',
        html_content: '<p>Hi {{first_name}} {{last_name}}</p>',
        plain_text_content: 'Hi {{first_name}} {{last_name}}',
      },
      { first_name: HOSTILE, last_name: "O'Brien & Co" },
    );
    expect(mail.html).not.toContain('<a');
    expect(mail.html).toContain('&lt;a href=&quot;https://evil.test&quot;&gt;Claim');
    expect(mail.html).toContain('O&#39;Brien &amp; Co</p>');
    const readable = '<a href="https://evil.test">Claim Bcc: x</a> $& {{last_name}}';
    expect(mail.subject).toBe(`Thanks ${readable}`);
    expect(mail.text).toBe(`Hi ${readable} O'Brien & Co`);
  });

  it('cleans the body the author wrote the way a newsletter is cleaned', async () => {
    const mail = await queued(
      {
        html_content:
          '<!-- PPLCRM_VISUAL_BLOCKS_DATA: {"a":1} --><p style="color:red" onclick="x()">Hi</p>' +
          '<script>bad()</script><img src="assets/logo.png" alt="Logo">',
        plain_text_content: 'Hi',
      },
      { first_name: 'Sam', last_name: null },
    );
    expect(mail.html).toBe('<p style="color:red">Hi</p><img src="https://app.test/assets/logo.png" alt="Logo">');
  });

  it('refuses a step whose body holds nothing that may be sent', async () => {
    await expect(
      queued({ html_content: '<script>bad()</script>' }, { first_name: 'Sam', last_name: null }),
    ).rejects.toThrow(/no content/);
  });
});

describe('detectTaskSlaBreaches', () => {
  // 30 days back always spans well over 24 working hours (the default SLA target),
  // whatever weekday the test runs on.
  const LONG_AGO = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const BREACHED_TASK = { id: 't1', tenant_id: '42', created_at: LONG_AGO, person_id: 'p7' };

  beforeEach(() => {
    triggerWorkflowSpy.mockReset();
  });

  it('stamps a breached task once and enrolls its linked person through the trigger path', async () => {
    const { db, updates } = makeFakeDb({ tasks: [BREACHED_TASK], settings: [] });
    await detectTaskSlaBreaches(db as any);

    const stamps = updates.filter((u) => u.table === 'tasks');
    expect(stamps).toHaveLength(1);
    expect(stamps[0].values['sla_breached_at']).toBeInstanceOf(Date);
    expect(triggerWorkflowSpy).toHaveBeenCalledTimes(1);
    expect(triggerWorkflowSpy).toHaveBeenCalledWith('42', 'p7', 'task_sla_breach', null);
  });

  it('leaves tasks still inside their SLA untouched', async () => {
    const young = { ...BREACHED_TASK, created_at: new Date() };
    const { db, updates } = makeFakeDb({ tasks: [young], settings: [] });
    await detectTaskSlaBreaches(db as any);

    expect(updates.filter((u) => u.table === 'tasks')).toHaveLength(0);
    expect(triggerWorkflowSpy).not.toHaveBeenCalled();
  });

  it('stamps a breached task with no linked person but skips enrollment', async () => {
    const orphan = { ...BREACHED_TASK, person_id: null };
    const { db, updates } = makeFakeDb({ tasks: [orphan], settings: [] });
    await detectTaskSlaBreaches(db as any);

    expect(updates.filter((u) => u.table === 'tasks')).toHaveLength(1);
    expect(triggerWorkflowSpy).not.toHaveBeenCalled();
  });

  it('goes on with the next workspace when one cannot be scanned', async () => {
    let reads = 0;
    const { db, updates } = makeFakeDb({
      tasks: [BREACHED_TASK, { ...BREACHED_TASK, id: 't2', tenant_id: '43', person_id: 'p8' }],
      get settings(): unknown[] {
        reads += 1;
        if (reads === 1) throw new Error('The settings cannot be read');
        return [];
      },
    });

    await detectTaskSlaBreaches(db as any);

    expect(updates.filter((u) => u.table === 'tasks')).toHaveLength(1);
    expect(triggerWorkflowSpy.mock.calls).toEqual([['43', 'p8', 'task_sla_breach', null]]);
  });

  it('contains a failing enrollment: the scan still completes and the stamp stands', async () => {
    triggerWorkflowSpy.mockRejectedValueOnce(new Error('enrollment blew up'));
    const { db, updates } = makeFakeDb({ tasks: [BREACHED_TASK], settings: [] });

    await expect(detectTaskSlaBreaches(db as any)).resolves.toBeUndefined();
    expect(updates.filter((u) => u.table === 'tasks')).toHaveLength(1);
  });
});

describe('executeActionStep add_to_list', () => {
  const CTX = {
    tenantId: '42',
    workflowId: 'w1',
    enrollmentId: 'e1',
    actorId: 'u1',
    person: { id: 'p1', email: 'sup@example.org', first_name: 'Sam', last_name: 'Lee' },
    step: {
      kind: 'add_to_list',
      step_number: 1,
      subject: null,
      html_content: null,
      plain_text_content: null,
      config: { list_id: 'L1', list_name: 'GOTV wave' },
    },
    messageClass: 'relationship',
  };
  const STATIC_PEOPLE_LIST = { id: 'L1', is_dynamic: false, object: 'people' };

  beforeEach(() => {
    triggerWorkflowSpy.mockReset();
  });

  it('adds the person to a static people list and fires list_joined for the new member', async () => {
    const { db, inserts } = makeFakeDb({ lists: STATIC_PEOPLE_LIST, map_lists_persons: { person_id: 'p1' } });
    const outcome = await executeActionStep(db as any, CTX as any);
    expect(outcome.runRecorded).toBe(false);

    const memberships = inserts.filter((i) => i.table === 'map_lists_persons');
    expect(memberships).toHaveLength(1);
    expect(memberships[0].values).toMatchObject({ tenant_id: '42', list_id: 'L1', person_id: 'p1' });
    expect(triggerWorkflowSpy).toHaveBeenCalledTimes(1);
    expect(triggerWorkflowSpy).toHaveBeenCalledWith('42', 'p1', 'list_joined', 'L1', db);
  });

  // The insert gives no row back for somebody who is on the list already.
  it('fires nothing when the person is already on the list', async () => {
    const { db } = makeFakeDb({ lists: STATIC_PEOPLE_LIST, map_lists_persons: [] });
    await executeActionStep(db as any, CTX as any);
    expect(triggerWorkflowSpy).not.toHaveBeenCalled();
  });

  it('refuses a smart list — its members are computed, not hand-added', async () => {
    const { db } = makeFakeDb({ lists: { ...STATIC_PEOPLE_LIST, is_dynamic: true } });
    await expect(executeActionStep(db as any, CTX as any)).rejects.toThrow(/smart list/);
  });

  it('refuses a household list — the enrolled contact is a person', async () => {
    const { db } = makeFakeDb({ lists: { ...STATIC_PEOPLE_LIST, object: 'households' } });
    await expect(executeActionStep(db as any, CTX as any)).rejects.toThrow(/list in this step holds households/);
  });

  it('fails clearly when the configured list no longer exists', async () => {
    const { db } = makeFakeDb({ lists: [] });
    await expect(executeActionStep(db as any, CTX as any)).rejects.toThrow(/no longer exists/);
  });
});

describe('handleDetectDateArrivals', () => {
  /** 'YYYY-MM-DD' for the UTC calendar day `daysFromToday` days from now. */
  function utcDateString(daysFromToday: number): string {
    const n = new Date();
    const ms = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) + daysFromToday * 24 * 60 * 60 * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }

  const CONFIG = JSON.stringify({ days_before: 14, campaign_id: 'c1', list_id: 'L1' });
  const DATE_WORKFLOW = { id: 'w1', tenant_id: '42', trigger_event_id: CONFIG };
  const TENANT = { admin_id: 'u9', subscription_plan: 'movement' };
  const [P1, P2] = [{ id: 'p1' }, { id: 'p2' }];
  /** The key that stops a second enrollment of this person for the same end date. */
  const keyOf = (personId: string, daysToEnd = 14): string => `date:${utcDateString(daysToEnd)}:14:${personId}`;

  beforeEach(() => {
    // Pin the JS clock (the handler reads "today" from `new Date()`), so the day offsets built
    // by utcDateString() and the handler's own "today" cannot straddle UTC midnight.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    enrollSpy.mockReset();
    enrollSpy.mockResolvedValue(true);
    getCurrentMembersSpy.mockReset();
    getCurrentMembersSpy.mockResolvedValue({ object: 'people', ids: ['p1', 'p2'], count: 2 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('enrolls every list member on the target day (end date minus days_before)', async () => {
    const { db } = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      campaigns: { enddate: utcDateString(14), status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(db as any);

    expect(enrollSpy).toHaveBeenCalledTimes(2);
    expect(enrollSpy).toHaveBeenCalledWith('42', P1, DATE_WORKFLOW, 'u9', undefined, keyOf('p1'));
    expect(enrollSpy).toHaveBeenCalledWith('42', P2, DATE_WORKFLOW, 'u9', undefined, keyOf('p2'));
  });

  it('still fires inside the grace window, so a missed worker day cannot skip the send', async () => {
    const { db } = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      // End date 13 days out: the 14-days-before target was yesterday.
      campaigns: { enddate: utcDateString(13), status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(db as any);
    expect(enrollSpy).toHaveBeenCalledTimes(2);
    expect(enrollSpy).toHaveBeenCalledWith('42', P1, DATE_WORKFLOW, 'u9', undefined, keyOf('p1', 13));
    expect(enrollSpy).toHaveBeenCalledWith('42', P2, DATE_WORKFLOW, 'u9', undefined, keyOf('p2', 13));
  });

  it('does nothing before the target day', async () => {
    const { db } = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      campaigns: { enddate: utcDateString(20), status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(db as any);
    expect(getCurrentMembersSpy).not.toHaveBeenCalled();
    expect(enrollSpy).not.toHaveBeenCalled();
  });

  it('skips members already enrolled inside the dedupe window (the grace window cannot double-enroll)', async () => {
    const { db } = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      campaigns: { enddate: utcDateString(14), status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [{ person_id: 'p1' }],
    });
    await handleDetectDateArrivals(db as any);
    expect(enrollSpy).toHaveBeenCalledTimes(1);
    expect(enrollSpy).toHaveBeenCalledWith('42', P2, DATE_WORKFLOW, 'u9', undefined, keyOf('p2'));
  });

  it('skips an active workflow whose config does not parse', async () => {
    const { db } = makeFakeDb({
      workflows: [{ ...DATE_WORKFLOW, trigger_event_id: 'not json' }],
      campaigns: { enddate: utcDateString(14), status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(db as any);
    expect(enrollSpy).not.toHaveBeenCalled();
  });

  it('skips archived campaigns and campaigns without an end date', async () => {
    const archived = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      campaigns: { enddate: utcDateString(14), status: 'archived' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(archived.db as any);
    const dateless = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      campaigns: { enddate: null, status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(dateless.db as any);
    expect(enrollSpy).not.toHaveBeenCalled();
  });

  it('skips a household list rather than enrolling nothing silently', async () => {
    getCurrentMembersSpy.mockResolvedValue({ object: 'households', ids: ['h1'], count: 1 });
    const { db } = makeFakeDb({
      workflows: [DATE_WORKFLOW],
      campaigns: { enddate: utcDateString(14), status: 'active' },
      tenants: TENANT,
      persons: [P1, P2],
      workflow_enrollments: [],
    });
    await handleDetectDateArrivals(db as any);
    expect(enrollSpy).not.toHaveBeenCalled();
  });
});
