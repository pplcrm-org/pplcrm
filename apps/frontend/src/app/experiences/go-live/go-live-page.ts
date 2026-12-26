import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { form, FormField } from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Input } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { Stepper, type StepperStep } from '@uxcommon/components/stepper/stepper';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

import { ORG_MODE_LABELS, type SettingsEntryType } from '@common';

import { AuthService } from '../../auth/auth-service';
import { OrgModeService } from '../../services/org-mode.service';
import { getUserErrorMessage } from '../../services/api/user-message';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { SETUP_RETURN_PARAM } from '../../layout/setup-return-bar';
import { DemoService } from '../summary/services/demo.service';
import { PhoneVerification } from '../settings/phone/phone-verification';
import { SettingsService } from '../settings/services/settings-service';
import { GoLiveService, type GoLiveStepId } from './go-live.service';

interface DemoSummaryItem {
  label: string;
  count: number;
}

/**
 * Removing the demo data comes first: every billing mutation is refused while the sample records
 * are in place (demo mode already unlocks every feature, so there is nothing to buy), and a plan
 * chosen against a demo workspace would be priced on sample people. Everything after that needs a
 * settled plan — sender, domain and phone verification all do.
 */
const STEP_ORDER: GoLiveStepId[] = ['demo', 'plan', 'organization', 'phone', 'sending', 'people', 'team'];

const STEP_LABELS: Record<GoLiveStepId, string> = {
  demo: 'Remove demo data',
  plan: 'Choose a plan',
  organization: 'Your organization',
  phone: 'Verify your mobile',
  sending: 'Sending email',
  people: 'Your people',
  team: 'Your team',
};

/**
 * The go-live wizard: the path from a demo workspace to a real one.
 *
 * Deliberately a ROUTE, not a modal. It is resumable, deep-linkable, back-button honest, and the
 * sidebar stays visible so the user never loses the "where am I" answer. A seven-step flow held
 * in a dialog is a dialog pretending to be a page.
 *
 * Equally deliberately, it is dismissible. A tenant that stops at step two still has a working
 * CRM (just no sending), and forcing the flow would mean trapping an admin who signed in to do
 * one urgent thing. Whatever is left lands on the dashboard checklist instead of being lost.
 */
@Component({
  selector: 'pc-go-live-page',
  imports: [
    FormField,
    Icon,
    Input,
    LoadFailed,
    LoadingBlock,
    Notice,
    PcNumberPipe,
    PhoneVerification,
    RouterLink,
    Stepper,
    Textarea,
  ],
  templateUrl: './go-live-page.html',
})
export class GoLivePage implements OnInit {
  private readonly orgModeSvc = inject(OrgModeService);

  /** Read-only echo of the type chosen at signup; changed in Workspace → Modules. */
  protected readonly orgModeLabel = computed(() => ORG_MODE_LABELS[this.orgModeSvc.mode()]);

  private readonly goLive = inject(GoLiveService);
  private readonly settings = inject(SettingsService);
  private readonly auth = inject(AuthService);
  private readonly demo = inject(DemoService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly router = inject(Router);

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly hasLoaded = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);

  protected readonly state = this.goLive.state;
  protected readonly done = this.goLive.isDone;
  protected readonly contactCount = this.goLive.contactCount;
  protected readonly usingPlatformAddress = this.goLive.usingPlatformAddress;

  protected readonly currentId = computed(() => this.state().step);
  protected readonly demoSummary = signal<DemoSummaryItem[]>([]);

  /** "Step 3 of 7" derived from the order rather than typed into each panel — the numbers were
   * hand-written per step and silently went wrong the first time the order changed. */
  protected readonly stepCount = STEP_ORDER.length;
  protected readonly stepNumber = computed(() => STEP_ORDER.indexOf(this.currentId()) + 1);

  /** Stamped on every link that leaves the wizard for a real page, so that page shows the way
   * back (see `SetupReturnBar`). */
  protected readonly setupParam = { [SETUP_RETURN_PARAM]: 1 };
  protected readonly importPeopleParams = { ...this.setupParam, type: 'people' };

  /** Verification is refused server-side until a plan is settled, so the step says so instead of
   * offering a control that only produces an error toast. */
  protected readonly planLocked = computed(() => !this.done()['plan']);

  /** Billing itself is refused while the demo data is in place, so the plan step explains that
   * rather than showing plan buttons that would only produce an error toast. */
  protected readonly demoStillPresent = computed(() => !this.done()['demo']);

  /** Organization fields are edited locally and saved on continue, so a half-typed address is
   * never persisted as if it were a decision. */
  protected readonly orgName = signal('');
  protected readonly orgEmail = signal('');
  protected readonly orgAddress = signal('');
  protected readonly orgNameField = form(this.orgName);
  protected readonly orgEmailField = form(this.orgEmail);
  protected readonly orgAddressField = form(this.orgAddress);
  protected readonly countOf = countOf;
  /** The email and address as they were read, to tell which of them the user changed. */
  private storedOrg = { email: '', address: '' };

  protected readonly platformAddress = computed(
    () => (this.settings.snapshotSignal()['communications.platform_from_email'] as string) ?? '',
  );
  protected readonly fromAddress = computed(
    () => (this.settings.snapshotSignal()['communications.default_from_email'] as string) ?? '',
  );
  protected readonly replyTo = computed(
    () => (this.settings.snapshotSignal()['communications.reply_to'] as string) ?? '',
  );

  protected readonly steps = computed<StepperStep[]>(() => {
    const done = this.done();
    const locked = this.goLive.lockedReason();
    const deferred = this.state().deferred;
    const sendingSkipped = !this.goLive.sendingSetUp() && this.state().sendsEmail === false;

    return STEP_ORDER.map((id) => ({
      id,
      label: STEP_LABELS[id],
      note: this.noteFor(id),
      locked: !!locked[id],
      lockedReason: locked[id],
      // "Not yet" also counts as done, so it is tested first. A step saved for later can be done since.
      state:
        id === 'sending' && sendingSkipped
          ? ('skipped' as const)
          : done[id]
            ? ('done' as const)
            : deferred.includes(id)
              ? ('deferred' as const)
              : undefined,
    }));
  });

  /** Everything still outstanding when the user lands on the final step. */
  protected readonly outstandingLabels = computed(() =>
    this.goLive.outstanding().map((id) => ({ id, label: STEP_LABELS[id] })),
  );

  protected readonly allEssentialsDone = computed(() => this.goLive.outstanding().length === 0);

  public ngOnInit(): void {
    void this.init();
  }

  /** Also the failed page's Try again. */
  protected async init(): Promise<void> {
    using _ = this._loading.begin();
    this.busy.set(true);
    try {
      await this.goLive.load();
      // Without the settings the fields and the progress would be empty, and saving would store that.
      this.loadFailed.set(!this.goLive.settingsRead());
      if (this.loadFailed()) return;
      this.storedOrg = {
        email: this.settings.getValue<string>('organization.contact_email', ''),
        address: this.settings.getValue<string>('organization.address', ''),
      };
      this.orgName.set(this.settings.getValue<string>('organization.name', ''));
      this.orgEmail.set(this.storedOrg.email);
      this.orgAddress.set(this.storedOrg.address);
      if (this.state().step === 'demo' && !this.demoSummary().length) await this.loadDemoSummary();
      this.hasLoaded.set(true);
    } finally {
      this.busy.set(false);
    }
  }

  protected async selectStep(id: string): Promise<void> {
    await this.goLive.goTo(id as GoLiveStepId);
    if (id === 'demo') await this.loadDemoSummary();
  }

  protected async next(): Promise<void> {
    const index = STEP_ORDER.indexOf(this.currentId());
    const nextId = STEP_ORDER[Math.min(index + 1, STEP_ORDER.length - 1)];
    if (nextId) await this.selectStep(nextId);
  }

  protected async back(): Promise<void> {
    const index = STEP_ORDER.indexOf(this.currentId());
    const prevId = STEP_ORDER[Math.max(index - 1, 0)];
    if (prevId) await this.selectStep(prevId);
  }

  /** Put a step off without losing it: it stays on the dashboard checklist until it is done. */
  protected async deferStep(id: GoLiveStepId): Promise<void> {
    await this.goLive.defer(id);
    this.alerts.showInfo(`Saved for later. "${STEP_LABELS[id]}" is waiting on your dashboard.`);
    await this.next();
  }

  // --- Plan -----------------------------------------------------------------

  protected async continueOnFree(): Promise<void> {
    this.busy.set(true);
    try {
      await this.goLive.selectFreePlan();
      this.alerts.showSuccess('You’re on the Free plan. You can upgrade whenever you need to.');
      await this.next();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t switch to the Free plan. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  // --- Phone ----------------------------------------------------------------

  /** The step's own truth comes from the tenant, not from the wizard's memory of the click. */
  protected onPhoneVerified(): void {
    this.goLive.setPhoneVerified(true);
  }

  // --- Organization ---------------------------------------------------------

  protected async saveOrganization(): Promise<void> {
    if (!this.hasLoaded()) return;
    const email = this.orgEmail().trim();
    const address = this.orgAddress().trim();
    // The name is always sent: the one shown can be the workspace name from signup, which newsletters
    // print only once it is stored here. The others only when changed, because another admin can have
    // changed them since they were read.
    const entries: SettingsEntryType[] = [{ key: 'organization.name', value: this.orgName().trim() }];
    if (email !== this.storedOrg.email) entries.push({ key: 'organization.contact_email', value: email });
    if (address !== this.storedOrg.address) entries.push({ key: 'organization.address', value: address });
    this.busy.set(true);
    try {
      await this.settings.upsert(entries);
      this.storedOrg = { email, address };
      await this.next();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save your organization details. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  // --- Sending --------------------------------------------------------------

  protected async answerSendsEmail(sendsEmail: boolean): Promise<void> {
    await this.goLive.setSendsEmail(sendsEmail);
    if (!sendsEmail) await this.next();
  }

  protected async usePlatformAddress(): Promise<void> {
    const address = this.platformAddress();
    if (!address) return;
    this.busy.set(true);
    try {
      await this.settings.upsert([{ key: 'communications.default_from_email', value: address }]);
      this.alerts.showSuccess(`You’ll send from ${address}.`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t set your sending address. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  // --- Demo data ------------------------------------------------------------

  private async loadDemoSummary(): Promise<void> {
    if (this.done()['demo']) return;
    try {
      const summary = await this.demo.getSummary();
      this.demoSummary.set(summary.items);
    } catch {
      // The confirm still works without counts; it just falls back to naming categories.
      this.demoSummary.set([]);
    }
  }

  protected async removeDemoData(): Promise<void> {
    const items = this.demoSummary();
    const detail = items.length
      ? items.map((i) => `${formatNumber(i.count)} ${i.label}`).join(' · ')
      : 'Everything the demo created';

    const confirmed = await this.dialogs.confirm({
      title: 'Remove all demo data?',
      message:
        `Permanently deleted: ${detail}.\n\n` +
        'Kept: your All Subscribers and All Volunteers lists, your starter forms, the built-in tags and ' +
        'issues, your workspace settings, and everything you created yourself. Anyone you marked as a ' +
        'volunteer stays a volunteer.',
      variant: 'danger',
      confirmText: 'Remove demo data',
    });
    if (!confirmed) return;

    this.busy.set(true);
    try {
      await this.demo.exitDemo();
      await this.auth.getCurrentUser();
      await this.goLive.refreshContacts();
      this.alerts.showSuccess('Demo data removed. Choose a plan to continue.');
      await this.next();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t remove the demo data. Try again.'));
    } finally {
      this.busy.set(false);
    }
  }

  // --- Finish ---------------------------------------------------------------

  protected async finish(): Promise<void> {
    await this.goLive.markComplete();
    await this.router.navigate(['/dashboard']);
  }

  protected async close(): Promise<void> {
    await this.router.navigate(['/dashboard']);
  }

  /** Evidence under a rail item — numbers before clicks, and proof the step really landed. */
  private noteFor(id: GoLiveStepId): string | undefined {
    switch (id) {
      case 'people': {
        const count = this.contactCount();
        return count ? `${formatNumber(count)} in your workspace` : undefined;
      }
      case 'sending':
        if (this.goLive.sendingSetUp()) return this.fromAddress();
        return this.state().sendsEmail === false ? 'Not yet' : this.fromAddress() || undefined;
      case 'organization':
        return this.done()['organization'] ? undefined : 'Address required to send';
      default:
        return undefined;
    }
  }
}
