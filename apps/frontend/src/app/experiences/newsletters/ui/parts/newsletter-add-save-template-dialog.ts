import { Component, inject, signal } from '@angular/core';
import { form, required } from '@angular/forms/signals';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Input } from '@uxcommon/components/input/input';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';

import { NewslettersService } from '../../services/newsletters-service';
import { getUserErrorMessage } from '../../../../services/api/user-message';
import { NewsletterComposeState } from '../newsletter-add.state';

/**
 * The "Save as template" dialog of the newsletter wizard: one name field, and a save that stores
 * the draft's current HTML and plain text under that name.
 *
 * It owns its open state and its own small form for the template name (the newsletter itself stays
 * in the wizard's one form). The content it saves is read from `NewsletterComposeState` at the
 * moment of saving, and the stored template is added to the saved-template list there. The wizard
 * opens it with `open()`.
 *
 * The host element is `display: contents`, so the modal shell stays a direct child of the wizard's
 * page layout, as it was before this was its own component.
 */
@Component({
  selector: 'pc-newsletter-add-save-template-dialog',
  imports: [Input, ModalShell],
  templateUrl: './newsletter-add-save-template-dialog.html',
  host: { class: 'contents' },
})
export class NewsletterAddSaveTemplateDialogComponent {
  private readonly alertSvc = inject(AlertService);
  private readonly compose = inject(NewsletterComposeState);
  private readonly newslettersSvc = inject(NewslettersService);

  protected readonly saveTemplateOpen = signal(false);
  protected readonly savingTemplate = signal(false);
  protected readonly templateNamePayload = signal({ name: '' });
  protected readonly templateNameForm = form(this.templateNamePayload, (p) => {
    required(p.name, { message: 'Give the template a name so that you can find it later.' });
  });

  /** Clears the name field and shows the dialog. */
  public open(): void {
    this.templateNamePayload.set({ name: '' });
    this.templateNameForm().reset();
    this.saveTemplateOpen.set(true);
  }

  protected closeSaveTemplate(): void {
    this.saveTemplateOpen.set(false);
  }

  /** Saves the wizard's current html/plain content verbatim under the chosen name. */
  protected async saveAsTemplate(): Promise<void> {
    if (this.savingTemplate()) return;
    this.templateNameForm().markAsTouched();
    if (this.templateNameForm().invalid()) return;
    const name = this.templateNamePayload().name.trim();
    const raw = this.compose.payload();
    this.savingTemplate.set(true);
    try {
      const created = await this.newslettersSvc.saveTemplate({
        name,
        html_content: raw.htmlContent,
        plain_text_content: raw.plainTextContent,
      });
      this.compose.savedTemplates.update((list) =>
        [...list.filter((t) => t.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)),
      );
      this.saveTemplateOpen.set(false);
      this.alertSvc.showSuccess('Template saved');
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t save this template. Try again.'));
    } finally {
      this.savingTemplate.set(false);
    }
  }
}
