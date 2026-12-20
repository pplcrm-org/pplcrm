import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { NewslettersService } from '../../services/newsletters-service';
import type { SavedNewsletterTemplate } from '../../services/newsletters-service';
import { errorMessage } from '../newsletter-add.helpers';
import { TEMPLATE_OPTIONS, type TemplatePreset } from '../newsletter-add.model';
import { NewsletterComposeState } from '../newsletter-add.state';
import { compileTemplateHtml } from '../newsletter-templates';
import { TemplateThumbComponent } from '../template-thumb';

/**
 * Step 1 of the newsletter wizard: the four built-in starting templates and the workspace's saved
 * templates. Choosing one overwrites the draft's content and marks the draft as changed; a saved
 * template can also be deleted from here.
 *
 * The selection and the saved-template list live in `NewsletterComposeState`, because the review
 * step shows the selected template's name and the save-as-template dialog adds to the list while
 * this step is not on screen.
 *
 * The host element is `display: contents`, so the step's blocks stay direct flex items of the
 * wizard's form and keep its `gap-6` spacing.
 */
@Component({
  selector: 'pc-newsletter-add-template-step',
  imports: [Icon, RouterLink, TemplateThumbComponent],
  templateUrl: './newsletter-add-template-step.html',
  host: { class: 'contents' },
})
export class NewsletterAddTemplateStepComponent {
  private readonly alertSvc = inject(AlertService);
  private readonly compose = inject(NewsletterComposeState);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  private readonly newslettersSvc = inject(NewslettersService);

  protected readonly selectedTemplate = this.compose.selectedTemplate;
  protected readonly savedTemplates = this.compose.savedTemplates;
  protected readonly templatesLoading = this.compose.templatesLoading;
  protected readonly templateOptions = TEMPLATE_OPTIONS;

  protected selectTemplate(preset: TemplatePreset): void {
    this.compose.applyTemplate(preset);
    this.compose.markDirty();
  }

  protected isPresetSelected(preset: TemplatePreset): boolean {
    const selection = this.selectedTemplate();
    return selection.kind === 'preset' && selection.id === preset;
  }

  protected isSavedSelected(id: string): boolean {
    const selection = this.selectedTemplate();
    return selection.kind === 'saved' && selection.id === id;
  }

  /** Compiled preset previews for the template cards — pure functions, compiled once and cached. */
  private readonly presetPreviewCache = new Map<TemplatePreset, string>();

  protected presetPreviewHtml(preset: TemplatePreset): string {
    const cached = this.presetPreviewCache.get(preset);
    if (cached !== undefined) return cached;
    const compiled = compileTemplateHtml(preset);
    this.presetPreviewCache.set(preset, compiled);
    return compiled;
  }

  // --- Saved templates ("Your templates") -----------------------------------

  /** Applies a saved template's stored content — same overwrite semantics as the presets. */
  protected selectSavedTemplate(template: SavedNewsletterTemplate): void {
    this.selectedTemplate.set({ kind: 'saved', id: template.id });
    this.compose.payload.update((p) => ({
      ...p,
      htmlContent: template.html_content,
      plainTextContent: template.plain_text_content,
    }));
    this.compose.markDirty();
  }

  protected savedTemplateSubtitle(template: SavedNewsletterTemplate): string {
    return template.updated_at ? `Saved ${this.dateFormatter.format(template.updated_at)}` : 'Saved template';
  }

  protected async deleteSavedTemplate(template: SavedNewsletterTemplate): Promise<void> {
    const confirmed = await this.confirmDlg.confirm({
      title: `Delete template "${template.name}"?`,
      message: `"${template.name}" will be removed from your saved templates for everyone in this workspace. Newsletters already created from it keep their content.`,
      variant: 'danger',
      confirmText: 'Delete template',
      cancelText: 'Keep template',
    });
    if (!confirmed) return;
    try {
      await this.newslettersSvc.deleteTemplate(template.id);
      this.savedTemplates.update((list) => list.filter((t) => t.id !== template.id));
      this.alertSvc.showSuccess(`Deleted template "${template.name}"`);
    } catch (err) {
      this.alertSvc.showError(errorMessage(err, 'We could not delete this template. Try again.'));
    }
  }
}
