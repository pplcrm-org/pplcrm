import { describe, expect, it } from 'vitest';

import {
  AddWorkflowObj,
  AddWorkflowStepObj,
  AddWorkflowWithStepsObj,
  DATE_ARRIVES_MAX_DAYS_BEFORE,
  SaveWorkflowStepsObj,
  UpdateWorkflowObj,
  UpdateWorkflowStepObj,
  UpdateWorkflowWithStepsObj,
  defaultMessageClassForTrigger,
  isAllowedLapsedDays,
  lapsedSupporterDays,
  encodeDateArrivesConfig,
  lockedMessageClassForTrigger,
  parseDateArrivesConfig,
  resolveWorkflowMessageClass,
  WORKFLOW_EMAIL_PLACEHOLDER,
  workflowStepProblem,
} from './workflows.schema';

describe('date_arrives config codec', () => {
  it('round-trips a valid config through encode and parse', () => {
    const config = { days_before: 14, campaign_id: '7', list_id: '42' };
    expect(parseDateArrivesConfig(encodeDateArrivesConfig(config))).toEqual(config);
  });

  it('accepts 0 days before (fire on the end date itself)', () => {
    const config = { days_before: 0, campaign_id: '7', list_id: '42' };
    expect(parseDateArrivesConfig(encodeDateArrivesConfig(config))).toEqual(config);
  });

  it('returns null for null, empty, non-JSON and wrong-shape input — the cron treats all of those as "not configured"', () => {
    expect(parseDateArrivesConfig(null)).toBeNull();
    expect(parseDateArrivesConfig(undefined)).toBeNull();
    expect(parseDateArrivesConfig('')).toBeNull();
    expect(parseDateArrivesConfig('90')).toBeNull();
    expect(parseDateArrivesConfig('not json')).toBeNull();
    expect(parseDateArrivesConfig(JSON.stringify({ days_before: 14 }))).toBeNull();
    expect(parseDateArrivesConfig(JSON.stringify({ days_before: 14, campaign_id: '', list_id: '42' }))).toBeNull();
  });

  it('rejects out-of-range and non-integer day counts', () => {
    expect(parseDateArrivesConfig(JSON.stringify({ days_before: -1, campaign_id: '7', list_id: '42' }))).toBeNull();
    expect(
      parseDateArrivesConfig(
        JSON.stringify({ days_before: DATE_ARRIVES_MAX_DAYS_BEFORE + 1, campaign_id: '7', list_id: '42' }),
      ),
    ).toBeNull();
    expect(parseDateArrivesConfig(JSON.stringify({ days_before: 1.5, campaign_id: '7', list_id: '42' }))).toBeNull();
    expect(() => encodeDateArrivesConfig({ days_before: -1, campaign_id: '7', list_id: '42' })).toThrow();
  });
});

describe('message classing of the field-ops triggers', () => {
  it('sign_delivered and event_registered are relationship-locked — both respond to the recipient’s own request', () => {
    expect(lockedMessageClassForTrigger('sign_delivered')).toBe('relationship');
    expect(lockedMessageClassForTrigger('event_registered')).toBe('relationship');
  });

  it('date_arrives stays ambiguous (author picks; defaults to marketing, the safe side)', () => {
    expect(lockedMessageClassForTrigger('date_arrives')).toBeNull();
  });

  it('defaults: a locked trigger keeps its class, an ambiguous one falls to marketing (the safe side)', () => {
    expect(defaultMessageClassForTrigger('sign_delivered')).toBe('relationship');
    expect(defaultMessageClassForTrigger('supporter_lapsed')).toBe('marketing');
    expect(defaultMessageClassForTrigger('date_arrives')).toBe('marketing');
    // Unknown backend values degrade to ambiguous → marketing, never a crash.
    expect(defaultMessageClassForTrigger('not_a_real_trigger')).toBe('marketing');
  });

  it('resolveWorkflowMessageClass: a locked trigger always beats the requested class', () => {
    // The win-back trigger cannot be talked into relationship mail via the API.
    expect(resolveWorkflowMessageClass('supporter_lapsed', 'relationship')).toBe('marketing');
    // A recipient-initiated trigger cannot be downgraded to marketing.
    expect(resolveWorkflowMessageClass('sign_delivered', 'marketing')).toBe('relationship');
    // Ambiguous triggers keep the author's choice…
    expect(resolveWorkflowMessageClass('date_arrives', 'relationship')).toBe('relationship');
    // …and fall back to marketing when no class was sent at all.
    expect(resolveWorkflowMessageClass('date_arrives', null)).toBe('marketing');
    expect(resolveWorkflowMessageClass('date_arrives', undefined)).toBe('marketing');
  });
});

// `.partial()` keeps a field's `.default(...)`. Before these two schemas re-declared their
// defaulted fields, an update that named one field was parsed with the others filled in, so
// renaming an active automation would also have set it to draft and reset its trigger.
describe('workflow update schemas add nothing the caller did not send', () => {
  it('UpdateWorkflowObj: an update that names one field carries only that field', () => {
    expect(UpdateWorkflowObj.parse({ name: 'x' })).toEqual({ name: 'x' });
  });

  it('UpdateWorkflowObj: an empty update stays empty', () => {
    expect(UpdateWorkflowObj.parse({})).toEqual({});
  });

  it('UpdateWorkflowObj: keeps the status and trigger the caller does send, and still validates them', () => {
    expect(UpdateWorkflowObj.parse({ status: 'active', trigger_type: 'tag_added' })).toEqual({
      status: 'active',
      trigger_type: 'tag_added',
    });
    expect(UpdateWorkflowObj.safeParse({ status: 'archived' }).success).toBe(false);
    expect(UpdateWorkflowObj.safeParse({ trigger_type: 'not_a_trigger' }).success).toBe(false);
  });

  it('UpdateWorkflowStepObj: an update that names one field carries only that field', () => {
    expect(UpdateWorkflowStepObj.parse({ subject: 'x' })).toEqual({ subject: 'x' });
    expect(UpdateWorkflowStepObj.parse({})).toEqual({});
  });

  it('UpdateWorkflowStepObj: keeps the delay the caller does send, and still validates it', () => {
    expect(UpdateWorkflowStepObj.parse({ delay_days: 3, delay_unit: 'hours' })).toEqual({
      delay_days: 3,
      delay_unit: 'hours',
    });
    expect(UpdateWorkflowStepObj.safeParse({ delay_days: -1 }).success).toBe(false);
    expect(UpdateWorkflowStepObj.safeParse({ delay_unit: 'weeks' }).success).toBe(false);
  });

  it('the create schemas keep their defaults', () => {
    expect(AddWorkflowObj.parse({ name: 'x' })).toEqual({ name: 'x', trigger_type: 'manual', status: 'draft' });
    expect(AddWorkflowStepObj.parse({ kind: 'wait' })).toEqual({ kind: 'wait', delay_days: 0, delay_unit: 'days' });
  });
});

describe('SaveWorkflowStepsObj', () => {
  it('accepts a step list with no confirmation flag, and does not add one', () => {
    expect(SaveWorkflowStepsObj.parse({ workflowId: '7', steps: [] })).toEqual({ workflowId: '7', steps: [] });
  });

  it('carries the confirmation flag when it is sent', () => {
    expect(SaveWorkflowStepsObj.parse({ workflowId: '7', steps: [], confirm_remove_all: true })).toEqual({
      workflowId: '7',
      steps: [],
      confirm_remove_all: true,
    });
  });

  it('rejects a confirmation flag that is not a boolean, and a missing step list', () => {
    expect(SaveWorkflowStepsObj.safeParse({ workflowId: '7', steps: [], confirm_remove_all: 'yes' }).success).toBe(
      false,
    );
    expect(SaveWorkflowStepsObj.safeParse({ workflowId: '7' }).success).toBe(false);
  });

  it('applies the step defaults to each step', () => {
    expect(SaveWorkflowStepsObj.parse({ workflowId: '7', steps: [{ kind: 'wait' }] }).steps).toEqual([
      { kind: 'wait', delay_days: 0, delay_unit: 'days' },
    ]);
  });
});

describe('saving settings and steps together', () => {
  it('requires both parts, and an update adds no settings the caller did not send', () => {
    expect(AddWorkflowWithStepsObj.safeParse({ workflow: { name: 'x' } }).success).toBe(false);
    expect(UpdateWorkflowWithStepsObj.safeParse({ workflowId: '7', steps: [] }).success).toBe(false);
    expect(UpdateWorkflowWithStepsObj.parse({ workflowId: '7', workflow: { name: 'x' }, steps: [] })).toEqual({
      workflowId: '7',
      workflow: { name: 'x' },
      steps: [],
    });
  });
});

// C4:MAIL-6. The daily check and the automation page read the stored number with the same function.
describe('the days of the supporter_lapsed trigger', () => {
  it.each([
    [null, 90],
    [undefined, 90],
    ['', 90],
    ['0', 90],
    ['soon', 90],
    ['3', 7],
    ['-5', 7],
    ['7', 7],
    ['45', 45],
    ['30.7', 30],
    // Stored before there was a maximum: it keeps running as it was set.
    ['1000', 1000],
  ])('reads %s as %i', (stored, days) => {
    expect(lapsedSupporterDays(stored)).toBe(days);
  });

  it('accepts whole numbers from 7 to 730', () => {
    for (const ok of ['7', '90', '730']) expect(isAllowedLapsedDays(ok), ok).toBe(true);
    for (const bad of ['', '6', '731', '-7', '30.5', '7 days', '1e2'])
      expect(isAllowedLapsedDays(bad), bad).toBe(false);
  });
});

describe('what an unfinished step still needs', () => {
  const email = { kind: 'send_email', subject: 'Welcome', html_content: '<p>Hello</p>', plain_text_content: 'Hello' };

  it.each([
    ['no subject', { ...email, subject: '  ' }, /subject/],
    ['no message', { ...email, html_content: '', plain_text_content: '' }, /message/],
    [
      'the text a new step opens with',
      {
        ...email,
        html_content: WORKFLOW_EMAIL_PLACEHOLDER.html,
        plain_text_content: WORKFLOW_EMAIL_PLACEHOLDER.text,
      },
      /message/,
    ],
    [
      'that text in another size',
      {
        ...email,
        html_content:
          '<html><head><title>Newsletter</title><style>p { margin: 0; }</style></head><body style="margin: 0"><!-- Main --><p style="font-size: 14px">Hi there,</p>\n<p>…</p></body></html>',
      },
      /message/,
    ],
    ['no tag', { kind: 'add_tag', config: { tag_id: null } }, /tag/],
    ['no list', { kind: 'add_to_list', config: null }, /list/],
  ])('names it for a step with %s', (_what, step, problem) => {
    expect(workflowStepProblem(step as Parameters<typeof workflowStepProblem>[0])).toMatch(problem);
  });

  it.each([
    ['an email', email],
    ['an email that is one picture', { ...email, html_content: '<img src="a.png" alt="Poster">' }],
    ['a wait', { kind: 'wait' }],
    ['a task without details', { kind: 'create_task', config: null }],
    ['a notification without a message', { kind: 'notify_team', config: null }],
  ])('has nothing to say about %s', (_what, step) => {
    expect(workflowStepProblem(step as Parameters<typeof workflowStepProblem>[0])).toBeNull();
  });

  it.each([
    ['days', 365],
    ['hours', 8760],
  ])('refuses a wait of more than a year in %s', (delay_unit, longest) => {
    for (const steps of [SaveWorkflowStepsObj.shape.steps, AddWorkflowWithStepsObj.shape.steps]) {
      const wait = (delay_days: number) => steps.safeParse([{ kind: 'wait', delay_days, delay_unit }]);
      expect(wait(longest).success).toBe(true);
      expect(wait(longest + 1).error?.issues[0]?.message).toBe('A wait can be at most 365 days (8760 hours).');
    }
  });
});
