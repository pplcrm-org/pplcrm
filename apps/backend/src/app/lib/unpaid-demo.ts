import { getPlanDef } from '@common';

/**
 * Whether a workspace is in demo mode without a paid plan. Such a workspace sends nothing to the people
 * in it. One that has paid sends, also while its demo data is still there.
 */
export function isUnpaidDemo(
  tenant: { demo_mode_at: unknown; subscription_plan: string | null } | null | undefined,
): boolean {
  return tenant?.demo_mode_at != null && getPlanDef(tenant.subscription_plan)?.purchasable !== true;
}
