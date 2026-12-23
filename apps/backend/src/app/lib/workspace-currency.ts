import { DEFAULT_CURRENCY, WORKSPACE_CURRENCIES } from '@common';
import { sql, type RawBuilder } from 'kysely';

export const WORKSPACE_CURRENCY_SETTING = 'organization.currency';

/**
 * The currency of a workspace as SQL, by the same rule as `toWorkspaceCurrency`: an unset or unsupported
 * setting is the default currency.
 *
 * Every total of gifts that is compared with an amount of the workspace, such as its contribution limit,
 * must keep only the gifts in this currency. A gift can be in another one when Stripe took it so.
 *
 * `tenantId` is an id, or a reference to a column that holds one.
 */
export function workspaceCurrencySql(tenantId: string | RawBuilder<unknown>): RawBuilder<string> {
  const stored = sql`upper(trim(workspace_currency.value #>> '{}'))`;
  return sql<string>`coalesce((
    SELECT ${stored}
    FROM settings AS workspace_currency
    WHERE workspace_currency.tenant_id = ${tenantId}
      AND workspace_currency.key = ${WORKSPACE_CURRENCY_SETTING}
      AND ${stored} IN (${sql.join([...WORKSPACE_CURRENCIES])})
  ), ${DEFAULT_CURRENCY})`;
}
