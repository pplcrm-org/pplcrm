import type { GridFiltersInForce } from '@frontend/shared/components/datagrid/types';
import type { QueryBuilderField } from '@frontend/shared/components/query-builder/query-builder';

import {
  type CustomField,
  type QueryBuilderGroupNode,
  type QueryBuilderNode,
  isValuelessFilterOperator,
  queryBuilderNodeSchema,
} from '../../../../../../../libs/common/src';
import type { ListObject } from './list-member-actions';
import { listRuleFields } from './list-rule-builder-fields';

/** A new smart list whose rules are filled in. It travels to the "New list" page in the history state. */
export interface SmartListDraft {
  object: ListObject;
  rules: QueryBuilderGroupNode;
}

const STATE_KEY = 'smartListDraft';

export const smartListState = (draft: SmartListDraft): Record<string, SmartListDraft> => ({ [STATE_KEY]: draft });

/** The draft in a history state, or null. A history state survives a reload, so its shape is checked. */
export function smartListDraft(state: unknown): SmartListDraft | null {
  if (typeof state !== 'object' || state === null || !(STATE_KEY in state)) return null;
  const draft = state[STATE_KEY];
  if (typeof draft !== 'object' || draft === null || !('object' in draft) || !('rules' in draft)) return null;
  const { object } = draft;
  if (object !== 'people' && object !== 'households') return null;
  const rules = queryBuilderNodeSchema.safeParse(draft.rules);
  return rules.success && rules.data.kind === 'group' ? { object, rules: rules.data } : null;
}

/** The status pickers of the rule builder have their own names for the two operators. */
const PICKER_OPERATORS: Record<string, string> = { equals: 'eq', notEquals: 'neq' };

/**
 * The filters of the People or Households page as the rules of a smart list. A list that left one out
 * would hold more people than the page showed, so `cannot` names every filter that has no rule.
 */
export function smartListFromFilters(
  object: ListObject,
  seat: string,
  filters: GridFiltersInForce,
  customFields: readonly CustomField[] = [],
): { rules: QueryBuilderGroupNode; cannot: string[] } {
  const fields = new Map(listRuleFields(object, seat, customFields).map((field) => [field.name, field]));
  const cannot = [...filters.withoutRule];
  let made = 0;
  const id = (): string => `filter-${++made}`;
  const group = (conjunction: 'AND' | 'OR', rules: QueryBuilderNode[]): QueryBuilderNode =>
    rules.length === 1 && rules[0] ? rules[0] : { kind: 'group', id: id(), conjunction, rules };

  /** The rule, or null when the rule builder does not offer this field with this operator. */
  const rule = (name: string, op: string, value: unknown): QueryBuilderNode | null => {
    const field: QueryBuilderField | undefined = fields.get(name);
    const offered = [op, PICKER_OPERATORS[op]].find((one) => field?.operators.some((known) => known.value === one));
    if (!offered) return null;
    return {
      kind: 'rule',
      id: id(),
      field: name,
      op: offered,
      value: isValuelessFilterOperator(op) ? undefined : value,
    };
  };

  const column = (name: string, op: string, value: unknown): QueryBuilderNode | null => {
    if (op === 'in') {
      const each = (Array.isArray(value) ? value : [value]).map((one) => rule(name, 'equals', one));
      const known = each.filter((one) => one !== null);
      return known.length === each.length && known.length > 0 ? group('OR', known) : null;
    }
    const wanted = rule(name, op, value);
    // On the page, "does not contain" also shows records with no value. A list's rule leaves them out.
    if (wanted && (op === 'notContains' || op === 'notEquals') && fields.get(name)?.inputType === 'text') {
      const blank = rule(name, 'isEmpty', undefined);
      return blank && group('OR', [wanted, blank]);
    }
    return wanted;
  };

  const tree = (node: QueryBuilderNode): QueryBuilderNode | null => {
    if (node.kind === 'rule') return rule(node.field, node.op, node.value);
    const rules = node.rules.map(tree);
    const known = rules.filter((one) => one !== null);
    return known.length === rules.length ? { ...node, id: id(), rules: known } : null;
  };

  const all: QueryBuilderNode[] = [];
  const add = (label: string, node: QueryBuilderNode | null): void => {
    if (node) all.push(node);
    else cannot.push(label);
  };
  if (filters.tags.length) add('Tags', column('tags', 'in', filters.tags));
  if (filters.issues.length) add('Issues', column('issues', 'in', filters.issues));
  for (const { field, label, op, value } of filters.columns) add(label, column(field, op, value));
  if (filters.rules) {
    const rules = tree(filters.rules);
    if (rules?.kind === 'group' && rules.conjunction === 'AND') all.push(...rules.rules);
    else add('Advanced query', rules);
  }
  return { rules: { kind: 'group', id: 'root', conjunction: 'AND', rules: all }, cannot };
}
