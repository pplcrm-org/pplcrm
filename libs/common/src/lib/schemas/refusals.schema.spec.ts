import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { CarryOverCampaignObj } from './campaigns.schema';
import { COMPANION_OPS_MAX_PER_BATCH, CompanionResultsObj, LogKnockObj } from './canvassing.schema';
import { MAX_BULK_IDS, MAX_SELECT_ALL_IDS, queueExportInput } from './core.schema';
import { AddEventObj, AddTicketTypeObj, UpdateEventObj, UpdateTicketTypeObj } from './events.schema';
import { ChangeListMembersObj } from './lists.schema';
import { AddTaskObj, BulkUpdateTasksObj, UpdateTaskObj } from './tasks.schema';
import {
  AddVolunteerEventObj,
  AddVolunteerShiftObj,
  UpdateVolunteerEventObj,
  UpdateVolunteerShiftObj,
} from './volunteer.schema';
import {
  FORM_SUBMISSION_MAX_FIELDS,
  FORM_SUBMISSION_MAX_KEY_LENGTH,
  FORM_SUBMISSION_MAX_VALUE_LENGTH,
  FormSubmissionPayloadObj,
} from './web-forms.schema';

/** What the server must refuse before it stores anything, each next to the nearest value it takes. */
const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;
const ids = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1));

const event = {
  name: 'Spring BBQ',
  slug: 'spring-bbq',
  start_time: '2027-05-01T16:00:00Z',
  end_time: '2027-05-01T18:00:00Z',
};
const EVENTS = [
  ['a new event', AddEventObj],
  ['a changed event', UpdateEventObj],
  ['a new shift', AddVolunteerEventObj],
  ['a changed shift', UpdateVolunteerEventObj],
] as const;

describe.each(EVENTS)('%s', (_name, schema) => {
  it('has a capacity of at least one whole person, or none at all', () => {
    for (const capacity of [1, null, '', undefined]) expect(accepts(schema, { ...event, capacity })).toBe(true);
    for (const capacity of [0, -1, 1.5]) expect(accepts(schema, { ...event, capacity })).toBe(false);
  });

  it('has a page address that a link can hold', () => {
    for (const slug of ['a', '2027-bbq', 'a'.repeat(200)]) expect(accepts(schema, { ...event, slug })).toBe(true);
    for (const slug of ['', 'Spring', 'spring bbq', 'spring/bbq', '2027', 'a'.repeat(201)]) {
      expect(accepts(schema, { ...event, slug })).toBe(false);
    }
  });
});

describe('an empty date', () => {
  // Read as a date, null is 1 January 1970.
  it.each([
    ['event', AddEventObj],
    ['shift', AddVolunteerEventObj],
  ])('is refused as the start or the end of a new %s', (_name, schema) => {
    expect(accepts(schema, event)).toBe(true);
    for (const field of ['start_time', 'end_time']) {
      for (const empty of ['', null]) expect(accepts(schema, { ...event, [field]: empty })).toBe(false);
    }
  });

  it('is no due date for a new task, and removes the one of a stored task', () => {
    for (const due_at of ['', null]) {
      expect(AddTaskObj.parse({ name: 'Call', due_at }).due_at).toBeUndefined();
      expect(UpdateTaskObj.parse({ due_at }).due_at).toBeNull();
    }
    expect(UpdateTaskObj.parse({}).due_at).toBeUndefined();
  });
});

describe('a ticket', () => {
  it.each([
    ['new', AddTicketTypeObj],
    ['changed', UpdateTicketTypeObj],
  ])('%s: has a price in whole cents that is not negative, and a capacity of at least one', (_name, schema) => {
    const ticket = { event_id: '1', name: 'Adult' };
    for (const change of [{ price_cents: 0 }, { price_cents: 2500 }, { capacity: 1 }, { capacity: null }]) {
      expect(accepts(schema, { ...ticket, ...change })).toBe(true);
    }
    for (const change of [{ price_cents: -1 }, { price_cents: 24.5 }, { capacity: 0 }, { capacity: 2.5 }]) {
      expect(accepts(schema, { ...ticket, ...change })).toBe(false);
    }
  });
});

it.each([
  ['added', AddVolunteerShiftObj],
  ['changed', UpdateVolunteerShiftObj],
])('the hours of a volunteer on a shift are between 0 and 24 when %s', (_name, schema) => {
  const shift = { event_id: '1', person_id: '2' };
  for (const hours_worked of [0, 24, null]) expect(accepts(schema, { ...shift, hours_worked })).toBe(true);
  for (const hours_worked of [-0.5, 24.5]) expect(accepts(schema, { ...shift, hours_worked })).toBe(false);
});

describe('one request for many records', () => {
  const exportOf = (selectedIds?: string[]) => ({ entity: 'persons', options: {}, selectedIds });

  it.each([
    [
      'a change of tasks',
      (many: string[]) => accepts(BulkUpdateTasksObj, { ids: many, data: { status: 'done' } }),
      MAX_BULK_IDS,
    ],
    [
      'list members',
      (many: string[]) => accepts(ChangeListMembersObj, { list_id: '1', member_ids: many }),
      MAX_SELECT_ALL_IDS,
    ],
    ['an export of chosen rows', (many: string[]) => accepts(queueExportInput, exportOf(many)), MAX_SELECT_ALL_IDS],
  ] as const)('%s: names at least one, and no more than the limit', (_name, taken, limit) => {
    expect(taken(ids(1))).toBe(true);
    expect(taken(ids(limit))).toBe(true);
    // An export with an empty selection must not become an export of everything.
    expect(taken([])).toBe(false);
    expect(taken(ids(limit + 1))).toBe(false);
  });

  it('a change of tasks says what to change', () => {
    expect(accepts(BulkUpdateTasksObj, { ids: ['1'], data: { due_at: null } })).toBe(true);
    expect(accepts(BulkUpdateTasksObj, { ids: ['1'], data: {} })).toBe(false);
  });
});

describe('what a visitor or a volunteer without an account can send', () => {
  const answers = (count: number) => Object.fromEntries(ids(count).map((id) => [`field_${id}`, 'x']));

  it('a form response has a limited number of answers, each of limited length', () => {
    expect(accepts(FormSubmissionPayloadObj, answers(FORM_SUBMISSION_MAX_FIELDS))).toBe(true);
    expect(accepts(FormSubmissionPayloadObj, answers(FORM_SUBMISSION_MAX_FIELDS + 1))).toBe(false);
    expect(accepts(FormSubmissionPayloadObj, { notes: 'x'.repeat(FORM_SUBMISSION_MAX_VALUE_LENGTH) })).toBe(true);
    expect(accepts(FormSubmissionPayloadObj, { notes: 'x'.repeat(FORM_SUBMISSION_MAX_VALUE_LENGTH + 1) })).toBe(false);
    expect(accepts(FormSubmissionPayloadObj, { ['k'.repeat(FORM_SUBMISSION_MAX_KEY_LENGTH)]: 'x' })).toBe(true);
    expect(accepts(FormSubmissionPayloadObj, { ['k'.repeat(FORM_SUBMISSION_MAX_KEY_LENGTH + 1)]: 'x' })).toBe(false);
  });

  const knock = { token: 'a'.repeat(32), client_knock_id: 'k1', household_id: '1', outcome: 'no_answer' };

  it('a result at a door has a token, an id of its own and notes of limited length', () => {
    for (const change of [{}, { notes: 'x'.repeat(2000) }, { client_knock_id: 'k'.repeat(200) }]) {
      expect(accepts(LogKnockObj, { ...knock, ...change })).toBe(true);
    }
    for (const change of [
      { token: 'short' },
      { token: 'a'.repeat(201) },
      { client_knock_id: '' },
      { client_knock_id: 'k'.repeat(201) },
      { notes: 'x'.repeat(2001) },
      { canvasser_name: 'x'.repeat(121) },
    ]) {
      expect(accepts(LogKnockObj, { ...knock, ...change })).toBe(false);
    }
  });

  it('the phone sends between one result and the largest batch the server takes', () => {
    const payload = { household_id: '1', outcome: 'no_answer' };
    const batch = (count: number) => ({
      ops: ids(count).map((id) => ({ op_id: `result-${id}`, type: 'door_outcome', payload })),
    });
    expect(accepts(CompanionResultsObj, batch(COMPANION_OPS_MAX_PER_BATCH))).toBe(true);
    expect(accepts(CompanionResultsObj, batch(COMPANION_OPS_MAX_PER_BATCH + 1))).toBe(false);
    expect(accepts(CompanionResultsObj, batch(0))).toBe(false);
  });
});

it('copying from another campaign never copies email subscriptions unless the request says so', () => {
  const campaigns = { source_campaign_id: '1', target_campaign_id: '2' };
  expect(CarryOverCampaignObj.parse(campaigns)).toMatchObject({ copy_support: true, copy_subscriptions: false });
  expect(CarryOverCampaignObj.parse({ ...campaigns, copy_subscriptions: true }).copy_subscriptions).toBe(true);
});
