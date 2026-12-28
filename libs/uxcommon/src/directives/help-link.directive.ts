import { Directive, computed, input } from '@angular/core';
import { helpUrl } from '@common';
import type { HelpArticleId } from '@common/help-index';

/**
 * A link to a help article's page on the website, in a new tab so that the reader keeps their place in the app:
 * `<a pcHelpLink="import">`. Without an article id it opens the list of articles.
 */
@Directive({
  selector: 'a[pcHelpLink]',
  host: {
    '[href]': 'href()',
    target: '_blank',
    rel: 'noopener',
  },
})
export class HelpLink {
  public readonly pcHelpLink = input.required<HelpArticleId | ''>();

  protected readonly href = computed<string>(() => helpUrl(this.pcHelpLink()));
}
