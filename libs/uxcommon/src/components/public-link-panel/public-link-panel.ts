import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { HelpLink } from '../../directives/help-link.directive';
import { AlertService } from '../alerts/alert-service';
import { Icon } from '../icons/icon';
import { Section } from '../section/section';
import { SegmentedChoice } from '../segmented-choice/segmented-choice';

/** One code that puts the public page on another website. */
export interface EmbedCode {
  /** What the code is, on the button that chooses it. Shown only when there is more than one code. */
  label: string;
  code: string;
  /** One line about what the code does. */
  hint?: string;
}

/**
 * The one panel for the address of a public page: Copy, Open and, where it exists, the code for another
 * website. Forms, events, shifts and donation pages all use it.
 *
 * Inputs:
 * - `url` (required): the address. '' while there is none yet; then only `unavailable` is shown.
 * - `label`: the title, for example "Public signup link".
 * - `subtitle`: one line about what people can do at the address. Not shown when `compact`.
 * - `unavailable`: why the page is not live, for example "Publish the form to get a live page." While it is
 *   set, the reason stands under the address and the buttons do nothing.
 * - `embed`: the codes for another website, each `{ label, code, hint? }`. With one or more, a button shows them
 *   under the address, with Copy code and a link to the help article that says where to paste the code in
 *   each website builder. With two or more, the reader chooses between them by `label`.
 * - `compact`: one row without a title above it, for the bar over a preview.
 *
 * Text between the tags stands below the address, for example a `pc-notice` about a draft.
 */
@Component({
  selector: 'pc-public-link-panel',
  imports: [HelpLink, Icon, NgTemplateOutlet, Section, SegmentedChoice],
  // The separating line and space of a pc-section: the one inside is an only child, so it has neither.
  host: {
    '[class]': "compact() ? 'block' : 'block border-b border-line py-5 first:pt-0 last:border-b-0 last:pb-0'",
  },
  templateUrl: './public-link-panel.html',
})
export class PublicLinkPanel {
  public readonly url = input.required<string>();
  public readonly label = input<string>('Public link');
  public readonly subtitle = input<string>('Share this link so people can sign up.');
  public readonly unavailable = input<string>('');
  public readonly embed = input<readonly EmbedCode[]>([]);
  public readonly compact = input(false);

  private readonly alertSvc = inject(AlertService);

  protected readonly showsCode = signal(false);
  protected readonly codeIndex = signal(0);
  protected readonly code = computed(() => this.embed()[this.codeIndex()] ?? this.embed()[0]);

  protected readonly codeKinds = computed(() => this.embed().map(({ label }, id) => ({ id, label })));

  protected copyUrl(): Promise<void> {
    return this.copy(this.url(), 'Link copied', 'We couldn’t copy the link. Select it and copy it manually.');
  }

  protected copyCode(): Promise<void> {
    const code = this.code()?.code ?? '';
    return this.copy(code, 'Code copied', 'We couldn’t copy the code. Select it and copy it manually.');
  }

  private async copy(text: string, done: string, failed: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.alertSvc.showSuccess(done);
    } catch {
      this.alertSvc.showError(failed);
    }
  }
}
