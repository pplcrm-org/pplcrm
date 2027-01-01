import { computed, signal, Service, linkedSignal } from '@angular/core';

import { ALL_FOLDERS, SPECIAL_FOLDERS, ServerEmail } from '../../../../../../../../libs/common/src/lib/emails';
import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { answerFieldsOf } from '../answer-marker';
import { type EmailPatch, type LocalChange, LocalEmailChanges } from './local-email-changes';

const PERSON_RAIL_COLLAPSED_KEY = 'pc-email-person-rail-collapsed';

/** From this width on, the email, its list and the open person panel fit side by side. */
const PERSON_RAIL_FITS = '(min-width: 1536px)';

/** The user's last choice; before there is one, open only where the email keeps enough room. */
function personRailStartsCollapsed(): boolean {
  const stored = localStorage.getItem(PERSON_RAIL_COLLAPSED_KEY);
  if (stored !== null) return stored === 'true';
  return typeof window.matchMedia === 'function' && !window.matchMedia(PERSON_RAIL_FITS).matches;
}

@Service()
export class EmailStateStore {
  public readonly activeFolderId = signal<string | null>(null);

  public readonly currentSelectedEmailId = linkedSignal<string | null, string | null>({
    source: () => this.activeFolderId(),
    computation: () => null,
  });

  /**
   * The selected id when it names an email; null while the Drafts folder is open.
   *
   * In Drafts the selection is a DRAFT id, and drafts are numbered apart from emails, so draft 5
   * and email 5 are different records. Anything that loads, marks or shows an email reads this
   * instead of `currentSelectedEmailId`: sending a draft's id to an email endpoint marked an
   * unrelated email as read, or failed with "Email not found". A draft is opened in the compose
   * window, which loads it with `getDraft`.
   */
  public readonly selectedMailId = computed(() =>
    this.activeFolderId() === ALL_FOLDERS.DRAFTS ? null : this.currentSelectedEmailId(),
  );

  public readonly emailsById = signal<Record<string, EmailType>>({});

  /**
   * The email the user chose (clicked, moved to with the keyboard, or opened from a link). Only
   * this one is marked as read after it has been open for a moment; an email the list selects on
   * its own (the first row of a folder, or the next row after a delete) stays unread.
   */
  public readonly chosenEmailId = signal<string | null>(null);

  public readonly currentSelectedEmail = computed(() => {
    const id = this.selectedMailId();
    return id ? (this.emailsById()[id] ?? null) : null;
  });

  public readonly emailIdsByFolderId = signal<Record<string, string[]>>({});

  public readonly hasAttachmentByEmailId = signal<Record<string, boolean | undefined>>({});

  public readonly isBodyExpanded = signal<boolean>(false);

  /** Person context rail (§5): collapsed = 48px identity strip, expanded = 236px card. */
  public readonly personRailCollapsed = signal<boolean>(personRailStartsCollapsed());

  public readonly mobilePanelView = signal<'folders' | 'list' | 'detail'>('folders');

  /** The user's changes that the server has not answered, or saved after a list was requested. */
  private readonly changes = new LocalEmailChanges();

  /** Who each email was assigned to when a list last named it. */
  private readonly listedAssignee = new Map<string, string | undefined>();

  public togglePersonRail(): void {
    this.personRailCollapsed.update((v) => !v);
    localStorage.setItem(PERSON_RAIL_COLLAPSED_KEY, String(this.personRailCollapsed()));
  }

  public clearHasAttachment(emailId: string) {
    this.hasAttachmentByEmailId.update((m) => {
      const next = { ...m };
      delete next[emailId];
      return next;
    });
  }

  public emailsInFolderWithFlags(folderId: string) {
    return computed(() => {
      const ids = this.emailIdsByFolderId()[folderId] ?? [];
      const emailsMap = this.emailsById();
      const flags = this.hasAttachmentByEmailId();
      return ids
        .map((id) => emailsMap[id])
        .filter(Boolean)
        .map((e) => ({ ...e!, has_attachment: flags[e!.id] ?? false }));
    });
  }

  public hasAttachment(emailId: string) {
    return computed<boolean | undefined>(() => this.hasAttachmentByEmailId()[emailId]);
  }

  public mergeHasRows(rows: Array<{ email_id: string; has: boolean }>, fillFalseForIds?: string[]) {
    const map: Record<string, boolean> = {};
    for (const r of rows) map[String(r.email_id)] = !!r.has;

    // Optional: mark any requested ids that didn't come back as false
    if (fillFalseForIds?.length) {
      for (const id of fillFalseForIds) if (!(id in map)) map[id] = false;
    }

    this.setManyHasAttachment(map);
  }

  public patchEmail(emailKey: string, patch: Partial<EmailType>): EmailType | undefined {
    const prev = this.readEmail(emailKey);
    if (!prev) return undefined;
    this.emailsById.update((m) => ({ ...m, [emailKey]: { ...prev, ...patch } }));
    return prev;
  }

  /** Shows a change of the user at once. Undefined when the email is not loaded. */
  public beginChange(emailKey: string, patch: EmailPatch): LocalChange | undefined {
    const before = this.readEmail(emailKey);
    if (!before) return undefined;
    const change = this.changes.begin(before, patch);
    this.patchEmail(emailKey, patch);
    return change;
  }

  /** Records the server's answer to a change. A refused change takes back only its own value. */
  public settleChange(change: LocalChange, accepted: boolean): void {
    const show = this.changes.settle(change, accepted);
    if (Object.keys(show).length > 0) this.patchEmail(change.emailId, show);
  }

  /** Read this before requesting a list, and pass it to {@link setEmailsForFolder} with the rows. */
  public listRequestTime(): number {
    return this.changes.now();
  }

  /**
   * How many of the folder's loaded emails the server still lists there. An email the user has just
   * assigned, for example, stays on screen in Unassigned, but the server no longer counts it, so the
   * next page starts that much earlier.
   */
  public countStillListed(folderId: string): number {
    const byAssignee = folderId === SPECIAL_FOLDERS.UNASSIGNED || folderId === SPECIAL_FOLDERS.ASSIGNED_TO_ME;
    const emails = this.emailsById();
    return (this.emailIdsByFolderId()[folderId] ?? []).filter((id) => {
      const email = emails[id];
      if (!email || !statusFitsFolder(email, folderId)) return false;
      return !byAssignee || email.assigned_to === this.listedAssignee.get(id);
    }).length;
  }

  /**
   * True when the selected email stays open although the open folder no longer lists it: it was
   * assigned, or it changed in the mailbox or in another browser, while the user was reading it. An
   * email the user closed, reopened or unstarred out of the folder is finished there, and one that
   * was deleted or moved is no longer loaded.
   */
  public staysOpenUnlisted(emailKey: string): boolean {
    const folderId = this.activeFolderId();
    // In Drafts the id names a draft, and a draft that is not listed any more has been sent or deleted.
    if (!folderId || folderId === ALL_FOLDERS.DRAFTS) return false;
    const email = this.readEmail(emailKey);
    return !!email && statusFitsFolder(email, folderId);
  }

  public readEmail(emailKey: string): EmailType | undefined {
    return this.emailsById()[emailKey];
  }

  public removeEmail(emailId: string): void {
    // Remove from normalized map
    this.emailsById.update((m) => {
      const next = { ...m };
      delete next[emailId];
      return next;
    });

    // Remove from folder lists
    this.emailIdsByFolderId.update((map) => {
      const next: Record<string, string[]> = {};
      for (const [fid, ids] of Object.entries(map)) {
        next[fid] = ids.filter((id) => id !== emailId);
      }
      return next;
    });

    // Clear attachment flag
    this.clearHasAttachment(emailId);
  }

  public replaceEmail(emailKey: string, value: EmailType): void {
    this.emailsById.update((m) => ({ ...m, [emailKey]: value }));
  }

  /** @param opts.chosen true when the user picked this email, so it may be marked as read. */
  public selectEmail(email: EmailType | { id: EmailId } | null, opts?: { chosen?: boolean }): void {
    const id = email ? String(email.id) : null;
    this.currentSelectedEmailId.set(id);
    this.chosenEmailId.set(opts?.chosen ? id : null);
  }

  /** Forgets every loaded email and the selection; used when the active campaign changes. */
  public clearLoadedMail(): void {
    this.emailsById.set({});
    this.emailIdsByFolderId.set({});
    this.hasAttachmentByEmailId.set({});
    this.selectEmail(null);
  }

  /**
   * @param requestedAt {@link listRequestTime} from before the request. A field the user changed
   * after it keeps its value on screen: the server read the row before that change.
   */
  public setEmailsForFolder(
    folderId: string,
    serverEmails: ServerEmail[],
    append = false,
    requestedAt = this.listRequestTime(),
  ): void {
    const ids: string[] = [];
    const flagsMap: Record<string, boolean> = {}; // collect booleans while we normalize rows

    this.emailsById.update((map) => {
      const next = { ...map };
      for (const s of serverEmails) {
        const id = String(s.id);
        ids.push(id);

        // reuse your existing helper; prefer hasMap[id] when provided
        const { has, count } = deriveHasAndCount(s);
        flagsMap[id] = has;

        const e: EmailType = {
          id,
          folder_id: String(s.folder_id),
          updated_at: new Date(s.updated_at),
          date_sent: s.date_sent ? new Date(s.date_sent) : undefined,
          is_favourite: !!s.is_favourite,
          attachment_count: count,
          status: s.status === 'closed' ? 'closed' : 'open',
          from_email: s.from_email ?? undefined,
          from_name: s.from_name ?? undefined,
          to_email: s.to_email ?? undefined,
          subject: s.subject ?? undefined,
          preview: s.preview ?? undefined,
          preview_text: s.preview_text ?? undefined,
          assigned_to: s.assigned_to ?? undefined,
          has_attachment: has, // keep in the normalized email too
          is_read: !!s.is_read,
          sender_first_name: s.sender_first_name ?? undefined,
          sender_last_name: s.sender_last_name ?? undefined,
          ...answerFieldsOf(s),
        };

        this.listedAssignee.set(id, e.assigned_to);
        const onScreen = map[id];
        next[id] = onScreen ? { ...e, ...this.changes.keepNewer(onScreen, requestedAt) } : e;
      }
      return next;
    });

    this.emailIdsByFolderId.update((m) => {
      const existing = append ? (m[folderId] ?? []) : [];
      const combined = [...existing];
      for (const id of ids) {
        if (!combined.includes(id)) {
          combined.push(id);
        }
      }
      return { ...m, [folderId]: combined };
    });

    // seed/refresh the per-id flags cache
    this.setManyHasAttachment(flagsMap);
  }

  public setHasAttachment(emailId: string, hasAttachment: boolean | undefined) {
    this.hasAttachmentByEmailId.update((m) => ({ ...m, [emailId]: hasAttachment }));
  }

  public setManyHasAttachment(map: Record<string, boolean | undefined>) {
    this.hasAttachmentByEmailId.update((prev) => ({ ...prev, ...map }));
  }

  public toggleBodyExpanded(): void {
    this.isBodyExpanded.update((v) => !v);
  }
}

export type EmailId = string | number;

/**
 * Whether an email's status and star fit a triage folder (the server's `buildFolderPredicate`). A
 * folder that is not named here lists every email filed in it.
 */
function statusFitsFolder(email: EmailType, folderId: string): boolean {
  switch (folderId) {
    case SPECIAL_FOLDERS.CLOSED:
      return email.status === 'closed';
    case SPECIAL_FOLDERS.FAVOURITES:
      return email.status === 'open' && email.is_favourite;
    case SPECIAL_FOLDERS.ALL_OPEN:
    case SPECIAL_FOLDERS.ASSIGNED_TO_ME:
    case SPECIAL_FOLDERS.UNASSIGNED:
      return email.status === 'open';
    default:
      return true;
  }
}

function deriveHasAndCount(s: ServerEmail): { has: boolean; count: number } {
  if (typeof s.has_attachment === 'boolean') {
    const n = toNum(s.attachment_count);
    // if backend didn’t send a count, synthesize a minimal one
    return { has: s.has_attachment, count: n ?? (s.has_attachment ? 1 : 0) };
  }
  const count = toNum(s.attachment_count);
  return { has: count > 0, count };
}

function toNum(n: unknown): number {
  if (typeof n === 'bigint') return Number(n);
  if (typeof n === 'string') return Number(n) || 0;
  if (typeof n === 'number') return n;
  return 0;
}
