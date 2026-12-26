import { Component, inject, signal } from '@angular/core';
import { Icon } from '@icons/icon';
import { AuthLayoutComponent } from '../auth-layout';
import { TRPCService } from '../../services/api/trpc-service';
import { AuthService } from '../auth-service';
import { PcDateTimePipe } from '../../shared/pipes/pc-date-time.pipe';
import { getUserErrorMessage } from '../../services/api/user-message';

@Component({
  selector: 'pc-resume-account-page',
  imports: [AuthLayoutComponent, Icon, PcDateTimePipe],
  templateUrl: './resume-account-page.html',
})
export class ResumeAccountPage extends TRPCService<any> {
  protected readonly auth = inject(AuthService);

  protected readonly actionPending = signal(false);
  protected readonly errorMessage = signal('');

  protected readonly loggedInUser = this.auth.getUserSignal();

  protected get canResume(): boolean {
    const role = this.loggedInUser()?.role;
    return role === 'admin' || role === 'owner';
  }

  protected get pausedDate(): Date | null {
    const d = this.loggedInUser()?.tenant_paused_at;
    return d ? new Date(d) : null;
  }

  protected async resumeAccount() {
    this.actionPending.set(true);
    this.errorMessage.set('');
    try {
      await this.api.auth.resumeTenant.mutate();
      await this.auth.getCurrentUser();
      void this.router.navigate(['/']);
    } catch (err) {
      this.errorMessage.set(getUserErrorMessage(err, 'We couldn’t reactivate your account. Try again.'));
    } finally {
      this.actionPending.set(false);
    }
  }
}
