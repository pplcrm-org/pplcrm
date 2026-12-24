/**
 * The merge fields the server fills in for a recipient, as `{FirstName}` or `{FirstName|fallback}`.
 * The editor offers only fields from this list; `mergeFieldValue` in the backend handles every one.
 */
export const MERGE_FIELD_NAMES = ['FirstName', 'LastName', 'Name', 'Email', 'Phone'] as const;

export type MergeFieldName = (typeof MERGE_FIELD_NAMES)[number];
