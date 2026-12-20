import type { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { SettingsTenantRepo } from '../repositories/settings-tenant.repo';
import type { SettingsRepo } from '../repositories/settings.repo';

/** The repositories every settings service works with; the controller builds one set. */
export interface SettingsDeps {
  repo: SettingsRepo;
  tenantRepo: SettingsTenantRepo;
  userActivity: UserActivityRepo;
}

/** Base of the settings services: holds the shared dependencies under the names the code uses. */
export abstract class SettingsService {
  protected readonly tenantRepo: SettingsTenantRepo;
  protected readonly userActivity: UserActivityRepo;
  private readonly repo: SettingsRepo;

  constructor(deps: SettingsDeps) {
    this.repo = deps.repo;
    this.tenantRepo = deps.tenantRepo;
    this.userActivity = deps.userActivity;
  }

  protected getRepo(): SettingsRepo {
    return this.repo;
  }
}
