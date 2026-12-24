import { computed, signal } from '@angular/core';
import type { IAuthUser } from '../../../common/src/lib/auth';

/** A letter, digit, underscore or "@" before the "@": part of a word, as in an email address. */
const NAME_CHAR_BEFORE = /[\p{L}\p{M}\p{N}_@]$/u;
const NAME_TEXT = /^[-\p{L}\p{M}\p{N}_.]+$/u;

/** The same form for names and typed text, so capitals and how an accent was typed do not matter. */
function comparable(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

export class MentionController {
  private getUsers: () => IAuthUser[];

  // reactive state
  public readonly open = signal(false);
  public readonly index = signal(0);
  public readonly query = signal('');

  // ephemeral caret/selection details
  private start = -1; // position of '@'
  private caretPos = 0;

  public readonly candidates = computed<IAuthUser[]>(() => {
    const q = comparable(this.query());
    if (!this.open() || !q) return [];
    const users = this.getUsers() || [];
    const hasSpace = /\s/.test(q);
    const uniq = new Map<string, IAuthUser>();
    for (const u of users) {
      if (!u) continue;
      const name = comparable(u.first_name || '').trim();
      if (hasSpace) {
        if (name.startsWith(q)) uniq.set(u.id, u);
        continue;
      }
      const email = comparable(u.email || '');
      const local = email.split('@')[0] || '';
      if ((name && name.includes(q)) || (local && local.includes(q)) || (email && email.includes(q))) {
        if (!uniq.has(u.id)) uniq.set(u.id, u);
      }
    }
    return Array.from(uniq.values()).slice(0, 8);
  });

  constructor(getUsers: () => IAuthUser[]) {
    this.getUsers = getUsers;
  }

  public updateFromInput(text: string, caretPos: number): void {
    this.caretPos = caretPos;
    const res = this.findMentionAt(text, caretPos);
    if (!res) {
      this.open.set(false);
      this.query.set('');
      this.start = -1;
    } else {
      this.start = res.start;
      this.query.set(res.token);
      this.open.set(true);
      this.index.set(0);
    }
  }

  public handleKeydown(ev: KeyboardEvent, onSelect: (u: IAuthUser) => void): void {
    if (!this.open()) return;
    const list = this.candidates();
    if (!list.length) return;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      this.index.set((this.index() + 1) % list.length);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      this.index.set((this.index() - 1 + list.length) % list.length);
    } else if (ev.key === 'Enter' || ev.key === 'Tab') {
      ev.preventDefault();
      onSelect(list[this.index()]!);
    } else if (ev.key === 'Escape') {
      this.open.set(false);
    }
  }

  public select(user: IAuthUser, text: string): { text: string; caret: number } {
    if (this.start < 0) return { text, caret: this.caretPos };
    const display = user.first_name || user.email.split('@')[0]!;
    let before = text.slice(0, this.start);
    // Collapse any trailing whitespace/newlines immediately before '@' into a single space to keep inline
    before = before.replace(/\s+$/g, ' ');
    const after = text.slice(this.caretPos);
    const inserted = `@${display} `;
    const newText = before + inserted + after;
    const newCaret = before.length + inserted.length;
    this.open.set(false);
    this.index.set(0);
    return { text: newText, caret: newCaret };
  }

  public getStartIndex(): number {
    return this.start;
  }

  public getCaretIndex(): number {
    return this.caretPos;
  }

  private findMentionAt(text: string, pos: number): { start: number; token: string } | null {
    const typed = text.slice(0, pos);
    const start = typed.lastIndexOf('@');
    if (start < 0 || NAME_CHAR_BEFORE.test(typed.slice(Math.max(0, start - 2), start))) return null;
    const token = typed.slice(start + 1);
    if (!NAME_TEXT.test(token) && !this.isStartOfLongerName(token)) return null;
    return { start, token };
  }

  /**
   * True while text that holds a space, as in "Mary A", can still become someone's first name. False
   * just after a complete name and a space: that is what choosing "Mary" leaves behind, and the list
   * must not open again to offer "Mary Ann".
   */
  private isStartOfLongerName(token: string): boolean {
    const typed = comparable(token);
    if (!/\S/.test(typed)) return false;
    const users = this.getUsers() || [];
    const names = users.map((u) => comparable(u?.first_name || '').trim());
    const localParts = users.map((u) => comparable(u?.email || '').split('@')[0] ?? '');
    if (/\s$/.test(typed) && [...names, ...localParts].includes(typed.trim())) return false;
    return names.some((name) => name.length > typed.length && name.startsWith(typed));
  }
}

export function userDisplay(u: IAuthUser): string {
  return u.first_name || u.email.split('@')[0]!;
}
