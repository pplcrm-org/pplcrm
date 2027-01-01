import { Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { email, form, required } from '@angular/forms/signals';
import { type AuthRole, DEFAULT_AUTH_ROLE, isAuthRole, planDisplayName } from '@common';

import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Notice } from '@uxcommon/components/notice/notice';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { Select as PcSelect } from '@uxcommon/components/select/select';
import { countOf } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { SettingsService } from '../../settings/services/settings-service';
import { UserAdminService } from '../services/useradmin-service';
import { getUserErrorMessage } from '../../../services/api/user-message';

export interface SeatUsage {
  plan: string;
  seatLimit: number;
  seatsUsed: number;
  /** What one more user costs, e.g. "$20 a month". Null while a seat is free, or when none can be bought. */
  nextSeatCost: string | null;
}

/** Matches the role the backend falls back to when no default is configured. */
const DEFAULT_ROLE: AuthRole = DEFAULT_AUTH_ROLE;

/** `campaign_id` (Campaigns §15): '' = the office context; an id = an election campaign. */
const EMPTY_INVITATION = { email: '', first_name: '', last_name: '', role: DEFAULT_ROLE, campaign_id: '' };

/**
 * "Invite a user" dialog — the only way to add a staff login. Collects email, first and last
 * name, and a role, narrates seat usage honestly (an invitation holds a seat immediately), and
 * sends the invitation email on submit.
 */
@Component({
  selector: 'pc-invite-user-dialog',
  imports: [Icon, ModalShell, Notice, PcInput, PcNumberPipe, PcSelect],
  templateUrl: './invite-user-dialog.html',
})
export class InviteUserDialog {
  private readonly users = inject(UserAdminService);
  private readonly auth = inject(AuthService);
  private readonly settings = inject(SettingsService);
  private readonly alerts = inject(AlertService);
  private readonly campaignContext = inject(CampaignContextService);

  private readonly dlgRef = viewChild.required<ModalShell>('dlg');

  public readonly seatUsage = input<SeatUsage | null>(null);
  public readonly saved = output<void>();

  protected readonly countOf = countOf;
  protected readonly submitting = signal(false);

  protected readonly currentUserRole = computed(() => this.auth.getUser()?.role ?? null);

  protected readonly payload = signal({ ...EMPTY_INVITATION });
  /** What the window was opened with; the configured default role arrives a moment later. */
  private readonly initial = signal({ ...EMPTY_INVITATION });
  protected readonly changed = computed(() => JSON.stringify(this.payload()) !== JSON.stringify(this.initial()));

  /** Active contexts the invitee can be assigned to; the picker shows only when an election exists. */
  protected readonly assignableCampaigns = computed(() =>
    this.campaignContext.campaigns().filter((c) => c.status === 'active'),
  );
  protected readonly showCampaignPicker = computed(() => this.assignableCampaigns().length > 1);
  /** Admins/owners can work in every campaign, so an assignment wouldn't scope them. */
  protected readonly roleIsCampaignScoped = computed(() => {
    const role = this.payload().role;
    return role !== 'admin' && role !== 'owner';
  });

  protected readonly form = form(this.payload, (p) => {
    required(p.email);
    email(p.email);
    required(p.first_name);
    required(p.last_name);
  });

  protected readonly hasSeatLimit = computed(() => Number.isFinite(this.seatUsage()?.seatLimit));
  protected readonly seatsRemaining = computed(() => {
    const usage = this.seatUsage();
    return usage ? Math.max(0, usage.seatLimit - usage.seatsUsed) : null;
  });

  /** All seats are in use, and this invitation buys one more. */
  protected readonly extraCost = computed(() => this.seatUsage()?.nextSeatCost ?? null);

  protected readonly planLabel = computed(() => {
    const usage = this.seatUsage();
    return usage ? planDisplayName(usage.plan) : '';
  });

  public open(): void {
    this.payload.set({ ...EMPTY_INVITATION });
    this.initial.set({ ...EMPTY_INVITATION });
    this.form().reset();
    void this.prefillDefaultRole();
    void this.campaignContext.ensureLoaded();
    this.dlgRef().show();
  }

  public close(): void {
    this.dlgRef().close();
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();

    this.form().markAsTouched();
    if (this.form().invalid()) return;

    this.submitting.set(true);
    try {
      const raw = this.payload();
      await this.users.add({
        email: raw.email.trim(),
        first_name: raw.first_name.trim(),
        last_name: raw.last_name.trim(),
        role: raw.role,
        campaign_id: this.roleIsCampaignScoped() && raw.campaign_id ? raw.campaign_id : null,
        ...(this.extraCost() ? { confirm_extra_seat: true } : {}),
      });
      this.alerts.showSuccess(`Invitation sent to ${raw.email.trim()}`);
      this.saved.emit();
      this.close();
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t send the invitation. Try again.');
      this.alerts.showError(message);
    } finally {
      this.submitting.set(false);
    }
  }

  /** Prefill the role with the tenant's configured default invite role (best-effort). */
  private async prefillDefaultRole(): Promise<void> {
    try {
      await this.settings.load();
      const defaultRole = this.settings.getValue<string>('access.default_role')?.trim();
      // Only honour a recognised role — mirrors the backend guard in AuthController.inviteUser.
      // An unknown value would select nothing in the picker and then be sent as the role.
      if (isAuthRole(defaultRole)) {
        // A role the user picked meanwhile stays.
        const untouched = this.payload().role === this.initial().role;
        this.initial.update((p) => ({ ...p, role: defaultRole }));
        if (untouched) this.payload.update((p) => ({ ...p, role: defaultRole }));
      }
    } catch {
      // Ignore — keep the built-in default role.
    }
  }
}
