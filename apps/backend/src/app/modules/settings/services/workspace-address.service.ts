import {
  WORKSPACE_ADDRESS_LIMIT_MESSAGE,
  normFormerWorkspaceAddresses,
  workspaceAddressChangesLeft,
  type FormerWorkspaceAddress,
  type IAuthKeyPayload,
  type WorkspaceAddressCheck,
  type WorkspaceAddressDetail,
} from '../../../../../../../libs/common/src';
import { env } from '../../../../env';
import { ConflictError, NotFoundError, TooManyRequestsError } from '../../../errors/app-errors';
import { sharedSendingAddressFor } from '../../../lib/mail/shared-sending-domain';
import { checkWorkspaceAddress, lockWorkspaceAddresses } from '../../../lib/workspace-address';
import { SettingsService } from './settings-service.base';

const DEFAULT_FROM_KEY = 'communications.default_from_email';

/** Newsletters that have not gone out, and so can still take the workspace's new sender address. */
const UNSENT_NEWSLETTER_STATUSES = ['draft', 'pending', 'scheduled', 'paused'];

/**
 * The workspace's address, `<slug>.pplforms.com` (libs/common/src/lib/workspace-address.ts): what it
 * is, whether another is free, and the change.
 */
export class WorkspaceAddressService extends SettingsService {
  public async getDetail(auth: IAuthKeyPayload): Promise<WorkspaceAddressDetail> {
    const row = await this.tenantRepo.findAddress(auth.tenant_id);
    if (!row?.slug) throw new NotFoundError('This workspace has no address.');
    const former = normFormerWorkspaceAddresses(row.former_slugs);
    return {
      slug: row.slug,
      baseDomain: env.publicBaseDomain,
      former: former.map((entry) => entry.slug).reverse(),
      changesLeft: workspaceAddressChangesLeft(former, new Date()),
    };
  }

  public check(auth: IAuthKeyPayload, address: string): Promise<WorkspaceAddressCheck> {
    return checkWorkspaceAddress(this.getRepo().db, address, auth.tenant_id);
  }

  /**
   * Give the workspace another address. The one it had goes to its former addresses, which keep
   * opening its pages. The sender address on pplCRM's sending domain is made from the address, so the
   * saved default sender and the newsletters not yet sent follow it.
   */
  public async change(auth: IAuthKeyPayload, slug: string): Promise<WorkspaceAddressDetail> {
    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        await lockWorkspaceAddresses(trx);
        const row = await this.tenantRepo.findAddress(auth.tenant_id, trx);
        if (!row?.slug) throw new NotFoundError('This workspace has no address.');

        const answer = await checkWorkspaceAddress(trx, slug, auth.tenant_id);
        if (!answer.available) throw new ConflictError(answer.message);

        const former = normFormerWorkspaceAddresses(row.former_slugs);
        const returning = former.some((entry) => entry.slug === slug);
        // Going back to an address the workspace already holds takes nothing new, so it is not counted.
        if (!returning && workspaceAddressChangesLeft(former, new Date()) === 0) {
          throw new TooManyRequestsError(WORKSPACE_ADDRESS_LIMIT_MESSAGE);
        }

        const kept: FormerWorkspaceAddress[] = [
          ...former.filter((entry) => entry.slug !== slug),
          { slug: row.slug, at: new Date().toISOString() },
        ];
        await this.tenantRepo.setAddress({ tenant_id: auth.tenant_id, slug, former: kept }, trx);

        const oldSender = sharedSendingAddressFor(row.slug);
        const newSender = sharedSendingAddressFor(slug);
        if (oldSender && newSender) {
          const [stored] = await this.getRepo().findByKeys(auth.tenant_id, [DEFAULT_FROM_KEY], trx);
          if (typeof stored?.value === 'string' && stored.value.trim().toLowerCase() === oldSender) {
            await this.getRepo().upsertMany(
              {
                tenant_id: auth.tenant_id,
                user_id: auth.user_id,
                entries: [{ key: DEFAULT_FROM_KEY, value: newSender }],
              },
              trx,
            );
          }
          await trx
            .updateTable('newsletters')
            .set({ from_email: newSender })
            .where('tenant_id', '=', auth.tenant_id)
            .where('from_email', '=', oldSender)
            .where('status', 'in', UNSENT_NEWSLETTER_STATUSES)
            .execute();
        }

        await this.userActivity.log(
          {
            tenant_id: auth.tenant_id,
            user_id: auth.user_id,
            activity: 'update',
            entity: 'settings',
            metadata: { action: 'workspace_address_changed', from: row.slug, to: slug },
          },
          trx,
        );
      });
    return this.getDetail(auth);
  }
}
