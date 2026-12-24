import type { getAllOptionsType } from '../../../../../libs/common/src';

/** More lists than a request without a limit, or the old limits of the list pickers, returned. */
export const MANY_LISTS = 250;

/** Answers a request for lists as the server does: 100 rows unless the request says how many. */
export function answerWithManyLists(options?: getAllOptionsType) {
  const all = Array.from({ length: MANY_LISTS }, (_, i) => ({
    id: String(i + 1),
    name: `List ${i + 1}`,
    object: 'people',
    is_dynamic: false,
    list_size: 1,
  }));
  const start = options?.startRow ?? 0;
  const end = options?.endRow ?? start + (options?.limit ?? 100);
  return Promise.resolve({ rows: all.slice(start, end), count: all.length });
}
