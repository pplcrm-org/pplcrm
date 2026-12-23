import { describe, expect, it } from 'vitest';

import {
  COMPANION_OPS_MAX_PER_BATCH,
  COMPANION_SURVEY_NOTES_MAX,
  COMPANION_SURVEY_PHONE_MAX,
  CompanionOpObj,
  CompanionResultsEnvelopeObj,
  CompanionSurveyObj,
  UpdateTurfObj,
} from './canvassing.schema';

// The Companion results contract (REVIEW10 CMP-1): what one survey may carry, and what a
// results request must be before its ops are looked at one by one.

const DOOR = { household_id: '10' };

describe('CompanionSurveyObj', () => {
  it.each([
    ['only a note', { notes: 'Dog in the yard. Use the side gate.' }],
    ['only an issue', { issues: ['Transit'] }],
    ['only a phone number', { contact_phone: '555-0100' }],
    ['only an email', { contact_email: 'sam@example.com' }],
    ['only "wants to volunteer"', { wants_volunteer: true }],
    ['only a yard-sign request', { wants_yard_sign: true }],
    ['only a subscription', { subscribe: true }],
    ['only "do not contact"', { set_dnc: true }],
    ['only "65 or older"', { senior: true }],
    ['a support level', { support: 'supporter' }],
    ['nothing but the door (answers shown from an earlier visit, all withdrawn)', {}],
  ])('accepts a survey carrying %s, with no support level required', (_label, fields) => {
    expect(CompanionSurveyObj.safeParse({ ...DOOR, person_id: null, support: null, ...fields }).success).toBe(true);
  });

  it('fills the defaults a sparse survey leaves out', () => {
    const parsed = CompanionSurveyObj.parse({ ...DOOR, notes: '  Side gate.  ' });
    expect(parsed).toEqual({
      household_id: '10',
      issues: [],
      wants_volunteer: false,
      wants_yard_sign: false,
      yard_sign_delivered: false,
      set_dnc: false,
      subscribe: false,
      notes: 'Side gate.',
    });
  });

  it('accepts a note at the length limit and refuses one character past it', () => {
    const at = CompanionSurveyObj.safeParse({ ...DOOR, notes: 'n'.repeat(COMPANION_SURVEY_NOTES_MAX) });
    const past = CompanionSurveyObj.safeParse({ ...DOOR, notes: 'n'.repeat(COMPANION_SURVEY_NOTES_MAX + 1) });
    expect(at.success).toBe(true);
    expect(past.success).toBe(false);
  });

  it('accepts a phone number at the length limit and refuses one character past it', () => {
    const at = CompanionSurveyObj.safeParse({ ...DOOR, contact_phone: '5'.repeat(COMPANION_SURVEY_PHONE_MAX) });
    const past = CompanionSurveyObj.safeParse({ ...DOOR, contact_phone: '5'.repeat(COMPANION_SURVEY_PHONE_MAX + 1) });
    expect(at.success).toBe(true);
    expect(past.success).toBe(false);
  });

  it.each(['sam@example.com,', 'sam@example', 'sam example.com', 'sam@example.com.'])(
    'refuses the email %j',
    (contact_email) => {
      expect(CompanionSurveyObj.safeParse({ ...DOOR, contact_email }).success).toBe(false);
    },
  );

  it('still refuses a survey with no door, or a support level outside the vocabulary', () => {
    expect(CompanionSurveyObj.safeParse({ notes: 'No door named.' }).success).toBe(false);
    expect(CompanionSurveyObj.safeParse({ ...DOOR, support: 'strong_support' }).success).toBe(false);
  });
});

describe('CompanionResultsEnvelopeObj', () => {
  const op = (n: number): { op_id: string } => ({ op_id: `op-${String(n).padStart(8, '0')}` });
  const opsOf = (n: number): { op_id: string }[] => Array.from({ length: n }, (_, i) => op(i));

  it('accepts one op and refuses none', () => {
    expect(CompanionResultsEnvelopeObj.safeParse({ ops: opsOf(1) }).success).toBe(true);
    expect(CompanionResultsEnvelopeObj.safeParse({ ops: [] }).success).toBe(false);
  });

  it('accepts a batch at the cap and refuses one op past it', () => {
    expect(CompanionResultsEnvelopeObj.safeParse({ ops: opsOf(COMPANION_OPS_MAX_PER_BATCH) }).success).toBe(true);
    expect(CompanionResultsEnvelopeObj.safeParse({ ops: opsOf(COMPANION_OPS_MAX_PER_BATCH + 1) }).success).toBe(false);
  });

  it.each([
    ['no ops list', {}],
    ['ops that is not a list', { ops: 'door_outcome' }],
    ['an entry that is not an object', { ops: ['op-00000001'] }],
    ['an entry with no op_id', { ops: [{ type: 'door_outcome' }] }],
    ['an op_id that is not text', { ops: [{ op_id: 12345678 }] }],
    ['an op_id one character short of the minimum', { ops: [{ op_id: '1234567' }] }],
    ['an op_id one character past the maximum', { ops: [{ op_id: 'x'.repeat(101) }] }],
  ])('refuses %s', (_label, body) => {
    expect(CompanionResultsEnvelopeObj.safeParse(body).success).toBe(false);
  });

  it('accepts op ids at both length limits', () => {
    const body = { ops: [{ op_id: '12345678' }, { op_id: 'x'.repeat(100) }] };
    expect(CompanionResultsEnvelopeObj.safeParse(body).success).toBe(true);
  });

  it('lets an op through that is invalid in itself, and hands it on unchanged for the per-op check', () => {
    const invalid = { op_id: 'op-00000001', type: 'door_outcome', payload: { household_id: '10', outcome: 'banana' } };

    const envelope = CompanionResultsEnvelopeObj.safeParse({ ops: [invalid] });

    expect(envelope.success).toBe(true);
    expect(envelope.data?.ops[0]).toEqual(invalid);
    expect(CompanionOpObj.safeParse(envelope.data?.ops[0]).success).toBe(false);
  });
});

// D1:F4: a status sent here was stored without ending the turf's links or releasing its requests.
describe('UpdateTurfObj', () => {
  it('leaves out a status, which only retiring or assigning a turf changes', () => {
    expect(UpdateTurfObj.parse({ name: 'Elm Street', status: 'retired' })).toEqual({ name: 'Elm Street' });
  });
});
