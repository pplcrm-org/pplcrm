/** What a person can be mentioned by: their first name, or the part of their email before the "@". */
export interface MentionableUser {
  first_name?: string | null;
  email: string;
}

export interface Mention<U extends MentionableUser> {
  /** Index of the "@" in the text. */
  start: number;
  /** Index just after the name. */
  end: number;
  /** Everyone with this name, in the order given, those with it as a first name first. */
  users: U[];
}

const NAME_CHAR_BEFORE = /[\p{L}\p{M}\p{N}_@]$/u;
const NAME_CONTINUES = /^[._-]?[\p{L}\p{M}\p{N}]/u;

/**
 * The @mentions of `users` in a comment, in order. The server uses this to decide who to notify and
 * the pages use it to highlight names, so both agree.
 *
 * At each "@" the longest name that ends there wins: "@Mary Ann" is Mary Ann and not Mary, and
 * "@sarah.jones" is never Sarah. A full stop, dash or underscore after the name ends it unless a
 * letter or digit follows directly. An "@" inside a word, as in an email address, is no mention.
 *
 * Capitals are ignored. Accents are compared in Unicode's composed form (NFC), so pass text that is
 * already `normalize('NFC')`-ed when the positions matter.
 */
export function findMentions<U extends MentionableUser>(text: string, users: readonly U[]): Mention<U>[] {
  const comment = text.normalize('NFC');
  const names = [
    ...users.map((user) => ({ user, name: user.first_name ?? '' })),
    ...users.map((user) => ({ user, name: user.email.split('@')[0] ?? '' })),
  ]
    .map(({ user, name }) => ({ user, name: name.normalize('NFC').trim().toLowerCase() }))
    .filter(({ name }) => name !== '');

  const mentions: Mention<U>[] = [];
  let at = comment.indexOf('@');
  while (at !== -1) {
    const nameStart = at + 1;
    let next = nameStart;
    if (!NAME_CHAR_BEFORE.test(comment.slice(Math.max(0, at - 2), at))) {
      const fitting = names.filter(({ name }) => {
        const end = nameStart + name.length;
        return (
          comment.slice(nameStart, end).toLowerCase() === name && !NAME_CONTINUES.test(comment.slice(end, end + 3))
        );
      });
      const longest = Math.max(0, ...fitting.map(({ name }) => name.length));
      if (longest > 0) {
        next = nameStart + longest;
        const mentioned = new Set(fitting.filter(({ name }) => name.length === longest).map(({ user }) => user));
        mentions.push({ start: at, end: next, users: [...mentioned] });
      }
    }
    at = comment.indexOf('@', next);
  }
  return mentions;
}
