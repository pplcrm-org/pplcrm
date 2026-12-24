/** The rule fields that hold a tag name. 'tag' is the spelling older saved lists use. */
export const TAG_RULE_FIELDS: readonly string[] = ['tag', 'tags'];
/** The rule field that holds an issue name. */
export const ISSUE_RULE_FIELDS: readonly string[] = ['issues'];

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A tag or issue name as `tags.name` stores it. */
export function normalizeLabelName(name: string): string {
  return name.trim().toLowerCase();
}

/** Operators that find the same people whether or not the named tag exists: they look for some other tag, or any. */
const OPS_THAT_DO_NOT_NEED_THE_LABEL: readonly string[] = [
  'notEquals',
  'neq',
  'notContains',
  'isEmpty',
  'empty',
  'isNotEmpty',
  'notempty',
];

/**
 * True when a rule with this operator and value matches the name. Compares as `buildRuleExpression` does:
 * "is" and "equals" with the whole name, the others with a part of it, and `*` stands for any text. Both
 * texts must be normalized.
 */
function ruleMatches(op: string, value: string, label: string): boolean {
  if (value === '' || OPS_THAT_DO_NOT_NEED_THE_LABEL.includes(op)) return false;
  const whole = op === 'eq' || op === 'equals';
  const pattern = `${whole || op === 'startsWith' ? '' : '*'}${value}${whole || op === 'endsWith' ? '' : '*'}`;
  const [first = '', ...rest] = pattern.split('*');
  const last = rest.pop();
  if (last === undefined) return label === first;
  if (label.length < first.length + last.length || !label.startsWith(first) || !label.endsWith(last)) return false;
  // The texts between two `*` have to follow each other in what is left.
  let left = label.slice(first.length, label.length - last.length);
  for (const part of rest) {
    const at = left.indexOf(part);
    if (at < 0) return false;
    left = left.slice(at + part.length);
  }
  return true;
}

/**
 * True when a stored list definition finds people by this tag or issue name, at any depth, so that the
 * list can lose them when the tag or issue is deleted. Reads the same rules as `rewriteLabelRules`.
 */
export function rulesNeedLabel(definition: unknown, type: 'tag' | 'issue', name: string): boolean {
  if (!isJsonObject(definition)) return false;
  const fields = type === 'tag' ? TAG_RULE_FIELDS : ISSUE_RULE_FIELDS;
  const label = normalizeLabelName(name);
  const needs = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(needs);
    if (!isJsonObject(node)) return false;
    const { field, op, value } = node;
    const finds =
      typeof field === 'string' &&
      fields.includes(field) &&
      typeof value === 'string' &&
      ruleMatches(String(op), normalizeLabelName(value), label);
    return finds || needs(node['rules']);
  };
  const filterModel = definition['filterModel'];
  return (
    needs(definition['advancedFilterModel']) || (isJsonObject(filterModel) && needs(filterModel['tags_expression']))
  );
}

/**
 * Replaces the value of every rule in a stored list definition whose field is one of `fields`, at any
 * depth, and returns whether anything changed. The rules are in `advancedFilterModel`, and in older
 * lists in `filterModel.tags_expression`. Changes `definition` itself.
 */
export function rewriteLabelRules(
  definition: Record<string, unknown>,
  fields: readonly string[],
  replace: (value: string) => string,
): boolean {
  let changed = false;
  const rewrite = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) rewrite(child);
      return;
    }
    if (!isJsonObject(node)) return;
    const { field, value } = node;
    if (typeof field === 'string' && fields.includes(field) && typeof value === 'string') {
      const next = replace(value);
      if (next !== value) {
        node['value'] = next;
        changed = true;
      }
    }
    if (node['rules'] !== undefined) rewrite(node['rules']);
  };

  rewrite(definition['advancedFilterModel']);
  const filterModel = definition['filterModel'];
  if (isJsonObject(filterModel)) rewrite(filterModel['tags_expression']);
  return changed;
}
