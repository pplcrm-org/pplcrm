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
