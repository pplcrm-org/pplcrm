import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { normWorkspaceAddress, type WorkspaceAddressDetail } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Input } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { HelpLink } from '@uxcommon/directives/help-link.directive';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from '../../../auth/auth-service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { createWorkspaceAddressChecker } from '../../../shared/workspace-address-check';
import { SettingsService } from '../services/settings-service';

/**
 * The workspace's web address, `<address>.pplforms.com`, in the Organization section of Workspace
 * settings: shows it and changes it to another that is free. Self-contained, like the phone
 * verification block: it loads and saves on its own, apart from the section's Save button.
 */
@Component({
  selector: 'pc-workspace-address',
  imports: [FormField, HelpLink, Input, LoadFailed, LoadingBlock],
  template: `
    <div class="space-y-1">
      <h3 class="text-xs font-semibold text-base-content/90">Web address</h3>
      <p class="text-xs text-faint">
        Your website, forms, event and shift pages, donation pages and the unsubscribe links in your email are at this
        address.
        <a pcHelpLink="settings" class="link text-primary">How changing it works</a>
      </p>
    </div>

    @if (detail(); as address) {
      <div class="mt-3 flex max-w-xl flex-col gap-3 sm:flex-row sm:items-start">
        <pc-input
          class="flex-1"
          ariaLabel="Web address"
          autocomplete="off"
          [formField]="addressField"
          (input)="onTyped()"
        >
          <span pc-suffix class="text-base-content/70">.{{ address.baseDomain }}</span>
        </pc-input>
        <button type="button" class="btn btn-primary" [disabled]="busy() || !canChange()" (click)="change()">
          @if (busy()) {
            <span class="loading loading-spinner loading-xs"></span>
          } @else {
            Change address
          }
        </button>
      </div>

      <p class="mt-1 min-h-4 text-xs" role="status" data-testid="address-status">
        @switch (state().kind) {
          @case ('checking') {
            <span class="text-base-content/70">Checking…</span>
          }
          @case ('free') {
            <span class="text-success">This address is available.</span>
          }
          @case ('invalid') {
            <span class="text-error">{{ problem() }}</span>
          }
          @case ('taken') {
            <span class="text-error">{{ problem() }}</span>
          }
        }
      </p>

      @if (address.former.length) {
        <p class="mt-2 text-xs text-faint" data-testid="former-addresses">
          Links to {{ formerText() }} still work, and you can go back to
          {{ address.former.length === 1 ? 'it' : 'one' }}
          at any time.
        </p>
      }
      @if (address.changesLeft === 0) {
        <p class="mt-2 text-xs text-faint" data-testid="address-limit">
          You have changed your address as often as is allowed for now. You can still go back to one you used before.
        </p>
      }
    } @else if (gate.failed()) {
      <pc-load-failed
        message="We couldn’t load your web address."
        [compact]="true"
        [reason]="gate.failedReason()"
        [busy]="gate.active()"
        (retry)="load()"
      />
    } @else {
      <pc-loading-block label="Loading your web address" [count]="1" />
    }
  `,
})
export class WorkspaceAddress implements OnInit {
  private readonly settingsSvc = inject(SettingsService);
  private readonly auth = inject(AuthService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly gate = createLoadingGate();
  protected readonly detail = signal<WorkspaceAddressDetail | null>(null);
  protected readonly address = signal('');
  protected readonly addressField = form(this.address);
  protected readonly busy = signal(false);

  private readonly checker = createWorkspaceAddressChecker((slug) => this.settingsSvc.checkWorkspaceAddress(slug));
  protected readonly state = this.checker.state;

  protected readonly problem = computed(() => {
    const state = this.state();
    return state.kind === 'invalid' || state.kind === 'taken' ? state.message : '';
  });

  /** Another address than the one in use, and nothing known to be wrong with it. */
  protected readonly canChange = computed(() => {
    const kind = this.state().kind;
    return kind === 'free' || kind === 'checking' || kind === 'unknown';
  });

  protected readonly formerText = computed(() => {
    const detail = this.detail();
    return detail ? detail.former.map((slug) => `${slug}.${detail.baseDomain}`).join(', ') : '';
  });

  public ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    using _ = this.gate.begin();
    try {
      this.show(await this.settingsSvc.getWorkspaceAddress({ skipErrorHandler: true }));
    } catch (err) {
      console.error('Failed to load the workspace address', err);
      this.gate.fail(loadFailureReason(err));
    }
  }

  protected onTyped(): void {
    this.checker.look(this.address(), this.detail()?.slug);
  }

  protected async change(): Promise<void> {
    const detail = this.detail();
    if (!detail) return;
    await this.checker.settle();
    const state = this.state();
    // The answer that just arrived says no: the line under the box already tells why.
    if (state.kind === 'invalid' || state.kind === 'taken' || state.kind === 'idle') return;

    const slug = normWorkspaceAddress(this.address());
    const confirmed = await this.dialogs.confirm({
      title: `Change your address to ${slug}.${detail.baseDomain}?`,
      message:
        `Your website, forms and other public pages move to the new address. Links to ${detail.slug}.${detail.baseDomain} ` +
        'that you have already shared keep working. If you send email from your pplCRM address, that address changes to match.',
      confirmText: 'Change address',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    this.busy.set(true);
    try {
      const changed = await this.settingsSvc.changeWorkspaceAddress(slug);
      this.show(changed);
      this.alerts.showSuccess(`Your address is now ${changed.slug}.${changed.baseDomain}.`);
      // The links that the app shows are built from the signed-in user's copy of the address, and the
      // sender address among the settings is made from it too.
      await Promise.all([
        this.auth.getCurrentUser({ silent: true }),
        this.settingsSvc.refresh({ skipErrorHandler: true }).catch((err: unknown) => {
          console.error('Failed to reload the settings after the address changed', err);
        }),
      ]);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change your address. Try again.'));
      this.onTyped();
    } finally {
      this.busy.set(false);
    }
  }

  private show(detail: WorkspaceAddressDetail): void {
    this.detail.set(detail);
    this.address.set(detail.slug);
    this.checker.look(detail.slug, detail.slug);
  }
}
