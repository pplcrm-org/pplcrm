/**
 * The merge fields the server fills in for a recipient, as `{FirstName}` or `{FirstName|fallback}`.
 * The editor offers only fields from this list; `mergeFieldValue` in the backend handles every one.
 */
export const MERGE_FIELD_NAMES = ['FirstName', 'LastName', 'Name', 'Email', 'Phone'] as const;

/**
 * The recipient's own link to their giving page, where they can change the card or the amount of a
 * monthly gift. Filled in for the emails of an automation only.
 */
export const GIVING_PAGE_URL_FIELD = 'GivingPageUrl';

export type MergeFieldName = (typeof MERGE_FIELD_NAMES)[number];
