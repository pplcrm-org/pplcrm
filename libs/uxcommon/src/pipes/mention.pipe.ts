import { Pipe, PipeTransform } from '@angular/core';

import type { IAuthUser } from '../../../common/src/lib/auth';
import { findMentions } from '../../../common/src/lib/mentions';

@Pipe({ name: 'mentionify', standalone: true })
export class MentionifyPipe implements PipeTransform {
  public transform(text: string | null | undefined, users: IAuthUser[] | null | undefined): string {
    if (!text) return '';
    // Normalize Windows newlines and collapse any whitespace/newlines immediately before a mention into a single space
    // This prevents mentions from starting on a new line when users select from autocomplete
    const normalized = text
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      // collapse runs like "  \n   @john" -> " @john"
      .replace(/[^\S\r\n]*\n+[^\S\r\n]*(?=@[\p{L}\p{N}._-])/gu, ' ')
      // also collapse leading newlines before a mention at the very start
      .replace(/^\s*\n+\s*(?=@[\p{L}\p{N}._-])/u, '');

    // The comment is plain text the author typed. Every part of it is escaped before it goes into the
    // result: that passes through sanitizeHtml, which keeps <img>, <a> and style attributes, so an
    // unescaped comment could load remote images or draw a fake link in a colleague's view.
    // Mentions are found before escaping, because a name such as O'Brien changes when escaped.
    let replaced = '';
    let done = 0;
    for (const { start, end, users: mentioned } of findMentions(normalized, users ?? [])) {
      const user = mentioned[0];
      if (!user) continue;
      // Display prefers first_name; fallback to the email name as it was typed
      const display = user.first_name || normalized.slice(start + 1, end);
      // Use utility classes for styling; sanitized later by sanitizeHtml pipe
      // Mark with data-mention for CSS targeting to enforce inline layout
      replaced += `${escapeHtml(normalized.slice(done, start))}<span data-mention="1" class="inline font-bold hover:cursor-pointer">@${escapeHtml(display)}</span>`;
      done = end;
    }
    replaced += escapeHtml(normalized.slice(done));

    // Convert newlines to <br>
    return replaced.replace(/\n/g, '<br>');
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
