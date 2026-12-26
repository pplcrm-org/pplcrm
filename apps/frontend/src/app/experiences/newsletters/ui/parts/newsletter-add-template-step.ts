import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { NewslettersService } from '../../services/newsletters-service';
import type { SavedNewsletterTemplate } from '../../services/newsletters-service';
import { getUserErrorMessage } from '../../../../services/api/user-message';
import { TEMPLATE_OPTIONS, type TemplatePreset } from '../newsletter-add.model';
import { NewsletterComposeState } from '../newsletter-add.state';
import { compileTemplateHtml } from '../newsletter-templates';
import { TemplateThumbComponent } from '../template-thumb';
import { DateFormatService } from '../../../../shared/services/date-format.service';

/**
 * Step 1 of the newsletter wizard: the built-in starting templates and the workspace's saved
 * templates. Choosing one overwrites the draft's content and marks the draft as changed, after a
 * question when the draft holds written content; a saved template can also be deleted from here.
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
  private readonly dates = inject(DateFormatService);
  private readonly alertSvc = inject(AlertService);
  private readonly compose = inject(NewsletterComposeState);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly newslettersSvc = inject(NewslettersService);

  protected readonly selectedTemplate = this.compose.selectedTemplate;
  protected readonly savedTemplates = this.compose.savedTemplates;
  protected readonly templatesLoading = this.compose.templatesLoading;
  protected readonly templateOptions = TEMPLATE_OPTIONS;

  protected async selectTemplate(preset: TemplatePreset): Promise<void> {
    const name = TEMPLATE_OPTIONS.find((t) => t.id === preset)?.name ?? 'template';
    if (this.compose.hasWrittenContent() && !(await this.confirmReplace(name))) return;
    this.compose.applyTemplate(preset);
    this.compose.markDirty();
  }

  /** Autosave stores the replaced content within seconds, so this is the last moment to keep it. */
  private confirmReplace(templateName: string): Promise<boolean> {
    return this.confirmDlg.confirm({
      title: 'Replace the content of this newsletter?',
      message: `Choosing “${templateName}” replaces everything in the email design. Your subject and audience stay the same. You can’t undo this.`,
      variant: 'warning',
      confirmText: 'Replace content',
      cancelText: 'Keep my content',
      emphasizeCancel: true,
    });
  }

  protected isPresetSelected(preset: TemplatePreset): boolean {
    const selection = this.selectedTemplate();
    return selection?.kind === 'preset' && selection.id === preset;
  }

  protected isSavedSelected(id: string): boolean {
    const selection = this.selectedTemplate();
    return selection?.kind === 'saved' && selection.id === id;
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
  protected async selectSavedTemplate(template: SavedNewsletterTemplate): Promise<void> {
    if (this.compose.hasWrittenContent() && !(await this.confirmReplace(template.name))) return;
    this.compose.applySavedTemplate(template);
    this.compose.markDirty();
  }

  protected savedTemplateSubtitle(template: SavedNewsletterTemplate): string {
    return template.updated_at ? `Saved ${this.dates.format(template.updated_at, 'compact')}` : 'Saved template';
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
      this.alertSvc.showError(getUserErrorMessage(err, 'We could not delete this template. Try again.'));
    }
  }
}
