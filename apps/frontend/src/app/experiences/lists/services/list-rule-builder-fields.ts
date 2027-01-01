import type { QueryBuilderField } from '@frontend/shared/components/query-builder/query-builder';

import { type CustomField, customFieldFilter, customFieldKey } from '@common';

import type { ListObject } from './list-member-actions';
import {
  ANY_ELECTORAL_AREA_FIELD,
  ELECTORAL_AREA_FIELD,
  RULE_FIELD_CHOICES,
  ruleFieldLabel,
  ruleNegativeOpLabel,
} from './list-rule-fields';

interface RuleOperator {
  value: string;
  label: string;
}

// The negative labels below are the plain words. `listFields` replaces them, field by field, with
// `ruleNegativeOpLabel` where the plain words would mislead about people with no value.
const TAG_OPERATORS: RuleOperator[] = [
  { value: 'eq', label: 'is' },
  { value: 'neq', label: 'is not' },
  { value: 'contains', label: 'contains' },
  { value: 'notContains', label: 'does not contain' },
  { value: 'equals', label: 'equals' },
  { value: 'notEquals', label: 'does not equal' },
  { value: 'startsWith', label: 'starts with' },
  { value: 'endsWith', label: 'ends with' },
  { value: 'isEmpty', label: 'is empty' },
  { value: 'isNotEmpty', label: 'is not empty' },
];

const TEXT_OPERATORS: RuleOperator[] = [
  { value: 'contains', label: 'contains' },
  { value: 'notContains', label: 'does not contain' },
  { value: 'equals', label: 'equals' },
  { value: 'notEquals', label: 'does not equal' },
  { value: 'startsWith', label: 'starts with' },
  { value: 'endsWith', label: 'ends with' },
  { value: 'isEmpty', label: 'is empty' },
  { value: 'isNotEmpty', label: 'is not empty' },
];

/**
 * Status fields hold one value from a fixed set, so they get a picker instead
 * of a free-text box — and "is set / is not set" reads better than "is empty"
 * for a status that is simply absent (§15: NULL = not a volunteer / never asked).
 */
const CHOICE_OPERATORS: RuleOperator[] = [
  { value: 'eq', label: 'is' },
  { value: 'neq', label: 'is not' },
  { value: 'isNotEmpty', label: 'is set' },
  { value: 'isEmpty', label: 'is not set' },
];

const BOOLEAN_OPERATORS: RuleOperator[] = [
  { value: 'eq', label: 'is' },
  { value: 'neq', label: 'is not' },
];

/**
 * Computed numbers (the days-ago recencies and the dollars-this-year total). The server
 * compares these as numbers (`numeric: true` in the repo mapping), so only numeric operators
 * are offered; "is set / is not set" reads has-happened / never, because NULL on these fields
 * means the thing never happened. "Last donation (days ago) is at most 90" = donated within
 * the last 90 days.
 */
const NUMERIC_OPERATORS: RuleOperator[] = [
  { value: 'lte', label: 'is at most' },
  { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is less than' },
  { value: 'gt', label: 'is more than' },
  { value: 'equals', label: 'equals' },
  { value: 'isNotEmpty', label: 'is set' },
  { value: 'isEmpty', label: 'is not set' },
];

/** A count is never missing: nobody referred is 0. */
const COUNT_OPERATORS: RuleOperator[] = NUMERIC_OPERATORS.filter(
  (op) => op.value !== 'isEmpty' && op.value !== 'isNotEmpty',
);

/**
 * What people said in the campaign's door surveys and survey forms. A rule matches when any answer
 * does, so the "does not" comparisons are left out: they would match on some other answer.
 */
const SURVEY_ISSUE_OPERATORS: RuleOperator[] = [
  { value: 'contains', label: 'include' },
  { value: 'equals', label: 'include exactly' },
  { value: 'isNotEmpty', label: 'is set' },
  { value: 'isEmpty', label: 'is not set' },
];

/**
 * The household's area on the active campaign's own map. One value per household, so it can be
 * compared exactly: "Ward equals Ward 4" is a question this field can answer honestly.
 * "is not set" rather than "is empty", because an absent area means the address has not been
 * placed on a map yet.
 */
const ELECTORAL_AREA_OPERATORS: RuleOperator[] = [
  { value: 'equals', label: 'equals' },
  { value: 'notEquals', label: 'does not equal' },
  { value: 'contains', label: 'contains' },
  { value: 'notContains', label: 'does not contain' },
  { value: 'startsWith', label: 'starts with' },
  { value: 'isNotEmpty', label: 'is set' },
  { value: 'isEmpty', label: 'is not set' },
];

/**
 * Every boundary the household falls in at any level, joined into one string by the backend.
 *
 * `equals` is deliberately absent. The value is a concatenation, so a household sitting in a riding
 * AND a ward AND a precinct would never equal any one of those names, and offering the operator
 * would produce a list that silently matches nobody.
 */
const ANY_ELECTORAL_AREA_OPERATORS: RuleOperator[] = [
  { value: 'contains', label: 'contains' },
  { value: 'notContains', label: 'does not contain' },
  { value: 'isNotEmpty', label: 'is set' },
  { value: 'isEmpty', label: 'is not set' },
];

/** "is on or before" and "is on or after" keep the day itself, which the table's own date filter does not. */
const DATE_OPERATORS: RuleOperator[] = [
  { value: 'lte', label: 'is on or before' },
  { value: 'gte', label: 'is on or after' },
  { value: 'lt', label: 'is before' },
  { value: 'gt', label: 'is after' },
  { value: 'equals', label: 'is on' },
  { value: 'isNotEmpty', label: 'is set' },
  { value: 'isEmpty', label: 'is not set' },
];

/** How a rule on a custom field is offered in the builder and worded in the "Definition" sentence. */
export function customRuleField(field: CustomField): QueryBuilderField {
  const name = customFieldKey(field.id);
  const { kind, choices } = customFieldFilter(field);
  const base = { name, label: field.name };
  switch (kind) {
    case 'amount':
      return { ...base, inputType: 'number', operators: NUMERIC_OPERATORS };
    case 'date':
      return { ...base, inputType: 'date', operators: DATE_OPERATORS };
    case 'choice':
      return {
        ...base,
        inputType: 'select',
        operators: withHonestNegatives(name, CHOICE_OPERATORS),
        choices: [...(choices ?? [])],
      };
    default:
      return { ...base, inputType: 'text', operators: withHonestNegatives(name, TEXT_OPERATORS) };
  }
}

/** A negative rule leaves out people with no value, so its words say so. */
const withHonestNegatives = (field: string, operators: RuleOperator[]): RuleOperator[] =>
  operators.map((op) => ({ ...op, label: ruleNegativeOpLabel(field, op.value) ?? op.label }));

/**
 * The fields a rule can be written against, per list type. Names are the keys the backend's
 * `columnMapping` resolves; labels and choices come from list-rule-fields so the picker and the saved
 * definition read alike.
 *
 * Ordered by what people reach for: who they are (tags/issues), then their standing with the campaign
 * (volunteer, subscriber, staff, support, voting, DNC), then contact details and address, then the
 * organization's own custom fields, which only people have.
 */
export function listRuleFields(
  object: ListObject,
  seat: string,
  customFields: readonly CustomField[] = [],
): QueryBuilderField[] {
  const isPeople = object === 'people';

  const field = (name: string, inputType: QueryBuilderField['inputType'], operators: RuleOperator[]) => ({
    name,
    label: ruleFieldLabel(name, seat),
    operators: withHonestNegatives(name, operators),
    inputType,
    ...(RULE_FIELD_CHOICES[name] ? { choices: RULE_FIELD_CHOICES[name] } : {}),
  });

  const text = (name: string) => field(name, 'text', TEXT_OPERATORS);
  const tag = (name: string) => field(name, 'autocomplete', TAG_OPERATORS);
  const choice = (name: string) => field(name, 'select', CHOICE_OPERATORS);
  const numeric = (name: string) => field(name, 'number', NUMERIC_OPERATORS);
  // Both electoral fields, always together. Offering only one would hide the question the other
  // answers, and the explanation under the builder names them as a pair.
  const electoral = () => [
    field(ELECTORAL_AREA_FIELD, 'text', ELECTORAL_AREA_OPERATORS),
    field(ANY_ELECTORAL_AREA_FIELD, 'text', ANY_ELECTORAL_AREA_OPERATORS),
  ];

  if (isPeople) {
    return [
      tag('tags'),
      tag('issues'),
      field('survey_issues', 'text', SURVEY_ISSUE_OPERATORS),
      choice('volunteer_status'),
      choice('subscription_status'),
      choice('staff_status'),
      choice('support_level'),
      choice('voting_status'),
      // A boolean is either set or not — "is not set" would be a lie.
      field('do_not_contact', 'select', BOOLEAN_OPERATORS),
      // Recorded at the door (§13). `senior` is genuinely tri-state — NULL means nobody
      // has asked — so it keeps the full operator set, where `deceased` is a date whose
      // only useful question is whether it is there at all.
      choice('senior'),
      field('deceased', 'select', BOOLEAN_OPERATORS),
      // Activity history (2026-08-20) — computed per person on the server. Gifts, knocks and
      // event registrations are facts of the active campaign; opens and shifts are
      // workspace-wide. See engagement-stats.ts for the exact definitions.
      numeric('last_donation_days'),
      numeric('donation_total_year'),
      field('has_active_pledge', 'select', BOOLEAN_OPERATORS),
      numeric('last_knock_days'),
      numeric('last_newsletter_open_days'),
      numeric('last_event_days'),
      numeric('last_attended_days'),
      numeric('last_no_show_days'),
      numeric('last_shift_days'),
      field('referral_count', 'number', COUNT_OPERATORS),
      choice('preferred_contact'),
      // The grid's own columns, so that every filter on it can become a rule.
      text('name'),
      text('first_name'),
      text('last_name'),
      text('email'),
      text('mobile'),
      text('company_name'),
      ...electoral(),
      text('address'),
      text('city'),
      text('state'),
      text('street1'),
      text('street_num'),
      text('zip'),
      text('country'),
      text('notes'),
      ...customFields.map(customRuleField),
    ];
  }
  return [
    tag('tags'),
    tag('issues'),
    // Households have doors: knock recency is the one activity-history field here.
    numeric('last_knock_days'),
    ...electoral(),
    text('household'),
    text('city'),
    text('state'),
    text('street1'),
    text('street2'),
    text('street_num'),
    text('zip'),
    text('country'),
    text('home_phone'),
  ];
}
