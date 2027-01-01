import type { QueryBuilderField } from '@frontend/shared/components/query-builder/query-builder';

import {
  type CustomField,
  type QueryBuilderGroupNode,
  type QueryBuilderNode,
  type QueryBuilderRuleNode,
  customFieldIdOf,
} from '../../../../../../../libs/common/src';
import { customRuleField } from './list-rule-builder-fields';
import { ruleFieldLabel, ruleNegativeOpLabel, ruleOpUsesSetWording, ruleValueLabel } from './list-rule-fields';

/**
 * Render a list's stored rule `definition` as the human "DEFINITION" sentence
 * shown in the Lists table (§8) — e.g. "Volunteer status is 'Active' and City
 * contains 'Ottawa'". Field and value labels come from list-rule-fields, the
 * same source the rule builder's pickers use. Static lists with a hand-picked
 * membership (no rules) read as "Hand-picked members"; an empty rule set reads
 * as "Everyone".
 */

const OP_LABELS: Record<string, string> = {
  // The comparisons of the first "Only enroll if" editor.
  is_not: 'is not',
  at_least: 'is at least',
  eq: 'is',
  neq: 'is not',
  equals: 'equals',
  notEquals: 'does not equal',
  contains: 'contains',
  notContains: 'does not contain',
  startsWith: 'starts with',
  endsWith: 'ends with',
  isEmpty: 'is empty',
  isNotEmpty: 'is not empty',
  empty: 'is empty',
  notempty: 'is not empty',
  // Numeric operators (the activity-history fields) — same words the picker offers.
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
};

/**
 * On a status field the picker offers "is set" / "is not set" rather than "is
 * empty" — a volunteer status that is absent means "not a volunteer", not "an
 * empty string". The sentence has to use the same words.
 */
const CHOICE_OP_LABELS: Record<string, string> = {
  isEmpty: 'is not set',
  empty: 'is not set',
  isNotEmpty: 'is set',
  notempty: 'is set',
};

const VALUELESS_OPS = new Set(['isEmpty', 'isNotEmpty', 'empty', 'notempty']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function opLabel(field: string, op: string): string {
  if (ruleOpUsesSetWording(field) && CHOICE_OP_LABELS[op]) return CHOICE_OP_LABELS[op];
  return ruleNegativeOpLabel(field, op) ?? OP_LABELS[op] ?? op;
}

/** What the words of a sentence depend on besides the rules. */
interface Vocabulary {
  readonly seatLabel: string | null;
  readonly customFields: ReadonlyMap<string, QueryBuilderField>;
}

function describeCustomRule(node: QueryBuilderRuleNode, { customFields }: Vocabulary): string {
  const field = customFields.get(node.field);
  const words = field?.operators.find((op) => op.value === node.op)?.label ?? OP_LABELS[node.op] ?? node.op;
  const text = `${field?.label ?? 'Custom field'} ${words}`;
  if (VALUELESS_OPS.has(node.op)) return text;
  const value = String(node.value ?? '').trim();
  return `${text} '${field?.choices?.find((choice) => choice.value === value)?.label ?? (value || '…')}'`;
}

function describeNode(node: QueryBuilderNode, vocabulary: Vocabulary): string {
  if (node.kind === 'rule') {
    if (customFieldIdOf(node.field) !== null) return describeCustomRule(node, vocabulary);
    const label = ruleFieldLabel(node.field, vocabulary.seatLabel);
    const op = opLabel(node.field, node.op);
    if (VALUELESS_OPS.has(node.op)) return `${label} ${op}`;
    // Enum values are shown the way the picker showed them, not raw
    // ('leaning_against' → 'Leaning against').
    const value = node.value == null || String(node.value).trim() === '' ? '…' : ruleValueLabel(node.field, node.value);
    return `${label} ${op} '${value}'`;
  }
  return describeGroup(node, vocabulary);
}

/** A group with one rule says the same as that rule. */
function withoutLoneGroups(node: QueryBuilderNode): QueryBuilderNode {
  if (node.kind !== 'group' || node.rules?.length !== 1) return node;
  const [only] = node.rules;
  return only ? withoutLoneGroups(only) : node;
}

function describeGroup(group: QueryBuilderGroupNode, vocabulary: Vocabulary): string {
  if (!group.rules?.length) return 'Everyone';
  const joiner = group.conjunction === 'OR' ? ' or ' : ' and ';
  const parts = group.rules.map(withoutLoneGroups).map((rule) => {
    const text = describeNode(rule, vocabulary);
    // Without the brackets, "(a or b) and c" and "a or (b and c)" would read the same.
    const isOneOfSeveral = rule.kind === 'group' && rule.rules?.length > 1 && group.rules.length > 1;
    return isOneOfSeveral ? `(${text})` : text;
  });
  return parts.join(joiner);
}

function asGroup(value: unknown): QueryBuilderGroupNode | null {
  if (!isRecord(value)) return null;
  if (value['kind'] !== 'group' || !Array.isArray(value['rules'])) return null;
  const conjunction = value['conjunction'] === 'OR' ? 'OR' : 'AND';
  return { kind: 'group', id: String(value['id'] ?? 'root'), conjunction, rules: value['rules'] as QueryBuilderNode[] };
}

/**
 * Human sentence for a list's rule definition; `null` inputs read as hand-picked.
 *
 * `seatLabel` is the active campaign's word for the seat it contests (Ward, Riding, Congressional
 * district). Pass it so a rule on the single-valued electoral field reads in the same words the
 * rule builder offered. Omitting it falls back to the neutral "Electoral area". `customFields` gives
 * the rules on custom fields their names.
 */
export function describeListDefinition(
  definition: unknown,
  seatLabel: string | null = null,
  customFields: readonly CustomField[] = [],
): string {
  if (!isRecord(definition)) return 'Hand-picked members';
  const group = asGroup(definition['advancedFilterModel']);
  if (!group) return 'Hand-picked members';
  if (!group.rules.length) return 'Everyone';
  return describeGroup(group, {
    seatLabel,
    customFields: new Map(customFields.map(customRuleField).map((field) => [field.name, field])),
  });
}
