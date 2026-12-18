const CENTS_PER_DOLLAR = 100;

/**
 * Convert a dollar amount to the whole cents every payment endpoint expects. A plain
 * `amount * 100` is not whole for many ordinary amounts: `19.99 * 100` is 1998.9999999999998.
 */
export function dollarsToCents(dollars: number): number {
  return Math.round(dollars * CENTS_PER_DOLLAR);
}
