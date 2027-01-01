import { toWorkspaceCurrency } from '@common';

import { BadRequestError } from '../../errors/app-errors';
import { DEMO_MANIFEST_SETTINGS_KEY, DemoSeedManifestObj } from '../../lib/demo-manifest';
import { WORKSPACE_CURRENCY_SETTING } from '../../lib/workspace-currency';
import type { SettingsRepo } from '../settings/repositories/settings.repo';
import { DonationsRepo } from './repositories/donations.repo';
import { DonationPledgesRepo } from './repositories/pledges.repo';

/**
 * A workspace accepts gifts in one currency (owner decision, 2026-12-23). So `organization.currency`
 * cannot change while the workspace has gifts or monthly gifts in the present one: the limit and the
 * totals would leave them out. Saving the currency it already has is not a change.
 *
 * The sample gifts of a new workspace do not count. They are in the default currency, are deleted with
 * the sample data, and must not stop a workspace from choosing its own currency first.
 */
export async function assertGiftCurrencyMayChange(
  settings: SettingsRepo,
  tenantId: string,
  requested: unknown,
): Promise<void> {
  const rows = await settings.findByKeys(tenantId, [WORKSPACE_CURRENCY_SETTING, DEMO_MANIFEST_SETTINGS_KEY]);
  const valueOf = (key: string): unknown => rows.find((row) => row.key === key)?.value;
  const present = toWorkspaceCurrency(valueOf(WORKSPACE_CURRENCY_SETTING));
  const next = toWorkspaceCurrency(requested);
  if (next === present) return;

  const manifest = DemoSeedManifestObj.safeParse(valueOf(DEMO_MANIFEST_SETTINGS_KEY)).data;
  const hasGifts =
    (await new DonationsRepo().hasAnyInWorkspaceCurrency(tenantId, manifest?.donations ?? [])) ||
    (await new DonationPledgesRepo().hasAnyInWorkspaceCurrency(tenantId, manifest?.donation_pledges ?? []));
  if (!hasGifts) return;
  throw new BadRequestError(
    `The currency cannot be changed from ${present} to ${next}, because this workspace already has gifts or monthly gifts in ${present}. A workspace accepts gifts in one currency.`,
  );
}
