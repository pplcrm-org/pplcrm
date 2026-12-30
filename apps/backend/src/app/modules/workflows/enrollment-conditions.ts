import type { Kysely, Selectable, Transaction } from 'kysely';

import { queryBuilderNodeSchema } from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BadRequestError } from '../../errors/app-errors';
import { peopleMeetingRules } from '../../lib/person-rules';
import { logger } from '../../logger';

/**
 * The "ONLY ENROLL IF" conditions of an automation (spec §16).
 *
 * They are smart-list rules, and the People page's own query decides who meets them. The first editor
 * had its own comparisons for a contact's name and email ("is", "is not", "is at least"), which treat a
 * missing value differently. Those are still offered and still answered here, from the person's row, so
 * that a stored automation keeps starting for the same people.
 */
export interface AutomationConditions {
  conditions: unknown;
  /** The campaign whose facts the conditions read. */
  conditions_campaign_id: string | null;
}

type Person = Selectable<Models['persons']>;
interface Rule {
  field?: string;
  op?: string;
  value?: unknown;
}
interface Group {
  conjunction?: string;
  rules: unknown[];
}

const ROW_FIELDS = ['first_name', 'last_name', 'email'] as const;
const ROW_OPERATORS = ['is', 'is_not', 'contains', 'at_least', 'gte'] as const;

/** The ids of the people who meet the conditions. Without conditions, that is everyone. */
export async function peopleMeetingConditions(
  workflow: AutomationConditions,
  tenantId: string,
  people: readonly Person[],
  db?: Kysely<Models> | Transaction<Models>,
): Promise<Set<string>> {
  const everyone = new Set(people.map((person) => String(person.id)));

  const meetingNode = async (node: unknown): Promise<Set<string>> => {
    const group = asGroup(node);
    if (group && group.rules.length === 0) return everyone;
    if (!group && !isRule(node)) return everyone;
    if (!group && isRowRule(node)) return idsWhere(people, (person) => rowRuleHolds(node, person));
    // Everything below is one query, unless a name or email rule has to be answered from the row.
    if (!group || !group.rules.some(holdsRowRule)) return meetingListRules(node);

    const parts: Set<string>[] = [];
    for (const rule of group.rules) parts.push(await meetingNode(rule));
    const holds =
      group.conjunction === 'OR'
        ? (id: string) => parts.some((part) => part.has(id))
        : (id: string) => parts.every((part) => part.has(id));
    return new Set([...everyone].filter(holds));
  };

  const meetingListRules = async (node: unknown): Promise<Set<string>> => {
    // A single rule is asked as a group of one, which is what the query reads.
    const parsed = queryBuilderNodeSchema.safeParse(
      withIds(asGroup(node) ? node : { kind: 'group', conjunction: 'AND', rules: [node] }),
    );
    if (!parsed.success) {
      logger.warn({ tenantId }, 'An automation has conditions that cannot be read. Nobody meets them.');
      return new Set();
    }
    try {
      return await peopleMeetingRules(
        {
          tenantId,
          personIds: [...everyone],
          rules: parsed.data,
          campaignId: workflow.conditions_campaign_id == null ? null : String(workflow.conditions_campaign_id),
        },
        db,
      );
    } catch (err) {
      // For example a number rule with a word in it. Refused before the database is asked.
      if (!(err instanceof BadRequestError)) throw err;
      logger.warn({ err, tenantId }, 'An automation has a condition that has no answer. Nobody meets it.');
      return new Set();
    }
  };

  return meetingNode(workflow.conditions);
}

function idsWhere(people: readonly Person[], holds: (person: Person) => boolean): Set<string> {
  return new Set(people.filter(holds).map((person) => String(person.id)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asGroup(node: unknown): Group | null {
  if (!isRecord(node) || !Array.isArray(node['rules'])) return null;
  const conjunction = typeof node['conjunction'] === 'string' ? node['conjunction'] : undefined;
  return { conjunction, rules: node['rules'] };
}

function isRule(node: unknown): node is Rule & { field: string; op: string } {
  return isRecord(node) && typeof node['field'] === 'string' && typeof node['op'] === 'string';
}

function isRowRule(node: unknown): node is Rule & { field: (typeof ROW_FIELDS)[number]; op: string } {
  return isRule(node) && ROW_FIELDS.some((f) => f === node.field) && ROW_OPERATORS.some((op) => op === node.op);
}

function holdsRowRule(node: unknown): boolean {
  const group = asGroup(node);
  return group ? group.rules.some(holdsRowRule) : isRowRule(node);
}

/** The first editor stored neither ids nor kinds, and the shared rule shape has both. */
function withIds(node: unknown): unknown {
  const group = asGroup(node);
  if (group && isRecord(node)) {
    return {
      ...node,
      kind: 'group',
      id: node['id'] ?? 'group',
      conjunction: group.conjunction === 'OR' ? 'OR' : 'AND',
      rules: group.rules.map(withIds),
    };
  }
  return isRecord(node) ? { ...node, kind: 'rule', id: node['id'] ?? 'rule' } : node;
}

/** The number that a value holds, or null when it is missing, blank or not a number. */
function toNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function rowRuleHolds(rule: Rule & { field: (typeof ROW_FIELDS)[number]; op: string }, person: Person): boolean {
  const actual = person[rule.field];
  // A space before or after is not something the author can see, on either side.
  const actualText = actual == null ? '' : String(actual).trim().toLowerCase();
  const expected = rule.value == null ? '' : String(rule.value).trim().toLowerCase();
  switch (rule.op) {
    case 'is':
      return actualText === expected;
    case 'is_not':
      return actualText !== expected;
    case 'contains':
      return actualText.includes(expected);
    default: {
      // Not met when either side is missing or not a number: "last name is at least Price" has no
      // answer, and counting it as met would start the automation for everybody.
      const a = toNumber(actual);
      const b = toNumber(rule.value);
      return a !== null && b !== null && a >= b;
    }
  }
}
