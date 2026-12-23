import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { form, submit, required, email, FormField } from '@angular/forms/signals';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { AuthLayoutComponent } from '../auth-layout';
import { getUserErrorMessage } from '../../services/api/user-message';

@Component({
  selector: 'pc-reset-password',
  imports: [FormField, RouterLink, AuthLayoutComponent],
  templateUrl: './reset-password-page.html',
})
export class ResetPasswordPage {
  private _loading = createLoadingGate();
  private alertSvc = inject(AlertService);
  private authService = inject(AuthService);
  private router = inject(Router);

  protected readonly isLoading = this._loading.visible;

  protected emailSent = signal(false);

  protected success: string | undefined;

  protected readonly payload = signal({
    email: '',
  });

  public readonly form = form(this.payload, (p) => {
    required(p.email);
    email(p.email);
  });

  public get email() {
    return this.form.email();
  }

  public async submit(event?: Event) {
    event?.preventDefault();

    const rawEmail = this.payload().email;
    const emailVal = rawEmail.trim().toLowerCase();

    if (rawEmail !== emailVal) {
      this.form.email().value.set(emailVal);
    }

    // force validation messages to appear
    this.form().markAsTouched();

    await submit(this.form, {
      action: async () => {
        const end = this._loading.begin();
        try {
          await this.authService.sendPasswordResetEmail({ email: emailVal });
          this.alertSvc.showSuccess(
            'If you have an account with this email address, you’ll get a reset link. Check your spam folder too.',
          );
          this.emailSent.set(true);
          void this.router.navigateByUrl('signin');
        } catch (err) {
          this.alertSvc.showError(getUserErrorMessage(err, 'Could not send the reset email. Please try again.'));
        } finally {
          end();
        }
        return null;
      },
      onInvalid: () => {
        this.alertSvc.showError('Enter a valid email address.');
      },
    });
  }
}
