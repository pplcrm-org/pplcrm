import { Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import type { FieldTree } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { AuthService } from '../../../../auth/auth-service';
import { NewslettersService } from '../../services/newsletters-service';
import { getUserErrorMessage } from '../../../../services/api/user-message';
import { COMMS_SETTINGS_LINK, DEMO_SEND_TOOLTIP, type RegularNewsletterPayload } from '../newsletter-add.model';
import { NewsletterComposeState } from '../newsletter-add.state';
import { VisualNewsletterEditorComponent } from '../visual-newsletter-editor';

/**
 * Step 2 of the newsletter wizard: the visual editor and the toolbar above it.
 *
 * Editor output is written into the wizard's one form, passed in as `form`, and a change to the
 * HTML marks the draft as changed in `NewsletterComposeState`. The test send is this step's own
 * action. Saving as a template and checking deliverability belong to the wizard (other steps use
 * them too), so for those two this component only reports the click.
 *
 * The host element is `display: contents`, so the step's block stays a direct flex item of the
 * wizard's form.
 */
@Component({
  selector: 'pc-newsletter-add-content-step',
  imports: [Icon, RouterLink, VisualNewsletterEditorComponent],
  templateUrl: './newsletter-add-content-step.html',
  host: { class: 'contents' },
})
export class NewsletterAddContentStepComponent {
  private readonly alertSvc = inject(AlertService);
  private readonly authSvc = inject(AuthService);
  private readonly compose = inject(NewsletterComposeState);
  private readonly newslettersSvc = inject(NewslettersService);

  /** The wizard's one form. This step writes the editor's HTML and plain text into it. */
  public readonly form = input.required<FieldTree<RegularNewsletterPayload>>();
  /** True while a full deliverability check is running; disables its button. */
  public readonly preflightRunning = input.required<boolean>();
  /** True while the workspace holds demo data, when test sends are blocked. */
  public readonly isDemo = input.required<boolean>();

  /** "Save as template" was clicked. */
  public readonly saveAsTemplate = output<void>();
  /** "Check deliverability" was clicked. */
  public readonly checkDeliverability = output<void>();

  private readonly editor = viewChild(VisualNewsletterEditorComponent);
  /** True while the editor uploads an image; the wizard must not leave this step until it ends. */
  public readonly imageUploading = computed(() => this.editor()?.imageUploading() ?? false);

  protected readonly regularPayload = this.compose.payload;
  protected readonly demoSendTooltip = DEMO_SEND_TOOLTIP;
  protected readonly commsSettingsLink = COMMS_SETTINGS_LINK;
  /**
   * Rendered literally in the content-step helper; kept as a constant so Angular doesn't parse the
   * braces. Must be a token the send-time renderer actually substitutes: single braces, one of the
   * editor's own field names, with an optional "|fallback" after the name (see
   * lib/mail/newsletter-render.ts). The old `{{first_name}}` matched neither the field list nor the
   * single-brace pattern, so it reached recipients as the literal text "{}".
   */
  protected readonly mergeFieldExample = '{FirstName|there}';

  protected onEditorHtmlChange(html: string): void {
    this.form().htmlContent().value.set(html);
    this.compose.markDirty();
  }

  protected onEditorTextChange(text: string): void {
    this.form().plainTextContent().value.set(text);
  }

  // --- Test send ------------------------------------------------------------

  protected readonly sendingTest = signal(false);

  protected async sendTestEmail(): Promise<void> {
    if (this.sendingTest()) return;
    const raw = this.regularPayload();
    const to = this.authSvc.getUser()?.email;
    if (!to) {
      this.alertSvc.showError('We could not find your email address for the test send.');
      return;
    }
    const subject = raw.subject || 'Your newsletter';
    this.sendingTest.set(true);
    try {
      await this.newslettersSvc.sendTest({
        subject,
        html: raw.htmlContent,
        text: raw.plainTextContent,
        to,
        // Left out while nothing is chosen, so that the server uses the workspace default.
        fromName: raw.fromName || undefined,
        fromEmail: raw.fromAddress || undefined,
      });
      this.alertSvc.showSuccess(`Sent a test of "${subject}" to ${to}`);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We could not send the test email. Try again.'));
    } finally {
      this.sendingTest.set(false);
    }
  }
}
