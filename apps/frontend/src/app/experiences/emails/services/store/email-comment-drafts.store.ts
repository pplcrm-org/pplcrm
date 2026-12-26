import { Service, signal } from '@angular/core';
import { warnBeforeTabCloses } from '@frontend/services/unsaved-changes-guard';

/**
 * Comments typed on an email and not posted yet, one per email. The comment box is taken away when
 * another email is opened, its panel is closed or the inbox is left, so the text is kept here until
 * it is posted or cleared. It lives as long as the page is open; closing the tab asks first.
 */
@Service()
export class EmailCommentDraftsStore {
  private readonly texts = signal<ReadonlyMap<string, string>>(new Map());

  constructor() {
    warnBeforeTabCloses(() => [...this.texts().values()].some((text) => text.trim() !== ''));
  }

  public textFor(emailId: string | undefined): string {
    return (emailId && this.texts().get(emailId)) || '';
  }

  public hasUnposted(emailId: string | undefined): boolean {
    return this.textFor(emailId).trim() !== '';
  }

  public set(emailId: string, text: string): void {
    this.texts.update((texts) => {
      const next = new Map(texts);
      if (text) next.set(emailId, text);
      else next.delete(emailId);
      return next;
    });
  }
}
