/**
 * The one way a number is written for a person: with thousands separators, the same in every browser.
 * In code: `formatNumber` and `countOf` from `@uxcommon/number-text`. In a template: the pipe `pcNumber`
 * from `@uxcommon/pipes/number.pipe`. `pc-stat-card` writes a number this way by itself. Money has its own
 * helper, `formatMoney` in `@common`.
 */
const NUMBER = new Intl.NumberFormat('en-US');

/** "6,301" */
export function formatNumber(value: number): string {
  return NUMBER.format(value);
}

/** The number with its noun: "1 team", "2 teams", "1,204 people". `many` is `one` with an s unless it is given. */
export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}
