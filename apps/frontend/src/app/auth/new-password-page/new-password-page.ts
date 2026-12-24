import { Component, ElementRef, OnInit, inject, signal } from '@angular/core';
import { form, minLength, required, submit } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthLayoutComponent } from 'apps/frontend/src/app/auth/auth-layout';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { getServerErrorCode, getUserErrorMessage } from 'apps/frontend/src/app/services/api/user-message';
import { focusFirstInvalidField } from 'apps/frontend/src/app/services/focus-first-invalid-field';

/** The server's code for a reset link that is invalid, expired or already used. */
const DEAD_LINK_ERROR_CODE = 'PRECONDITION_FAILED';
const PASSWORD_MESSAGE = 'Choose a password with at least 8 characters.';

@Component({
  selector: 'pc-new-password',
  imports: [PcInput, RouterLink, AuthLayoutComponent, Icon],
  templateUrl: './new-password-page.html',
})
export class NewPasswordPage implements OnInit {
  private readonly alertSvc = inject(AlertService);
  private readonly authService = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private _loading = createLoadingGate();

  private code: string | null = null;

  protected readonly error = signal(false);
  protected readonly isLoading = this._loading.visible;

  protected success: string | undefined;

  protected readonly payload = signal({
    password: '',
  });

  public readonly form = form(this.payload, (p) => {
    required(p.password, { message: PASSWORD_MESSAGE });
    minLength(p.password, 8, { message: PASSWORD_MESSAGE });
  });

  public ngOnInit() {
    const code = this.route.snapshot.queryParamMap.get('code');

    if (!code) {
      this.error.set(true);
      return;
    }

    this.code = code;
  }

  public async submit(event?: Event) {
    event?.preventDefault();

    // force validation messages to appear
    this.form().markAsTouched();

    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return;
    }

    await submit(this.form, {
      action: async () => {
        const end = this._loading.begin();
        try {
          const passwordVal = this.payload().password;
          await this.authService.resetPassword({
            code: this.code || '',
            password: passwordVal,
          });

          this.alertSvc.showSuccess('Password reset. Sign in with your new password.');
          void this.router.navigateByUrl('signin');
        } catch (err) {
          this.alertSvc.showError(getUserErrorMessage(err, 'Could not reset the password. Please try again.'));
          // Only a dead link needs a new reset email. After any other failure (a password found in
          // a breach, no connection, too many attempts) the form stays so the user can try again.
          if (getServerErrorCode(err) === DEAD_LINK_ERROR_CODE) this.error.set(true);
        } finally {
          end();
        }
        return null;
      },
    });
  }
}
