import type { Kysely } from 'kysely';

import { effectivePlanKeyForFeature, planAllowsFeature } from '@common';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Whether a workspace may use the API: it is not suspended and its plan includes API access
 * (GATED_FEATURES.api). Checked for requests with an API key and before its webhooks are called. The API is
 * in `DEMO_EXCLUDED_FEATURES`, so demo workspaces gate on their STORED plan here: data loaded
 * through a key is not demo data — it survives the demo exit, which would let an unpaid
 * workspace bulk-load a list during the demo and keep it on Free (REVIEW7 C2).
 */
export async function tenantMayUseApi(db: Kysely<Models>, tenantId: string): Promise<boolean> {
  const tenant = await db
    .selectFrom('tenants')
    .select(['subscription_plan', 'demo_mode_at', 'suspended_at'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  if (tenant?.suspended_at) return false;
  return planAllowsFeature(effectivePlanKeyForFeature(tenant?.subscription_plan, tenant?.demo_mode_at, 'api'), 'api');
}
