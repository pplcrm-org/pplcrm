import { DOCUMENT, computed, inject, signal, Service } from '@angular/core';
import { Router } from '@angular/router';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';

import { CampaignContextService } from '../../../../services/campaign-context.service';
import { EmailsService } from '../emails-service';
import { EmailStateStore } from './email-state.store';
import { ServerEmail, SPECIAL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import type { EmailFolderType } from '../../../../../../../../libs/common/src/lib/models';

/** Rows fetched when a folder is opened or refreshed — the first page. */
const INITIAL_PAGE_SIZE = 50;
/** Rows fetched per infinite-scroll page as the user nears the bottom. */
const NEXT_PAGE_SIZE = 25;
/** The most rows the server returns for one list request (its `limit` maximum). */
const MAX_PAGE_SIZE = 100;

/** How often the open inbox reloads its folder counts and the open folder's list. */
export const AUTO_REFRESH_INTERVAL_MS = 2 * 60 * 1000;
/** The inbox page's route path; auto-refresh stops itself once the user is elsewhere. */
const INBOX_PATH = '/inbox';

export type EmailSortOrder = 'newest' | 'oldest';

@Service()
export class EmailFoldersStore {
  private readonly emailFolders = signal<(EmailFolderType & { email_count?: number })[]>([]);
  private readonly state = inject(EmailStateStore);
  private readonly svc = inject(EmailsService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);

  /** The auto-refresh timer while the inbox is open; see {@link startAutoRefresh}. */
  private autoRefreshTimer: ReturnType<typeof setInterval> | undefined;
  /** True while an auto-refresh is running, so ticks never overlap. */
  private autoRefreshInFlight = false;
  /** A tick fell while the tab was hidden: refresh once when it is visible again. */
  private autoRefreshMissed = false;
  private readonly onVisibilityChange = (): void => {
    if (this.document.visibilityState !== 'visible' || !this.autoRefreshMissed) return;
    this.autoRefreshMissed = false;
    void this.autoRefreshTick();
  };

  private _loading = createLoadingGate();

  public readonly allFolders = computed(() => this.emailFolders());

  /** The campaign the folder counts are for; see {@link assignedOpenCount}. */
  private readonly countedForCampaign = signal<string | null>(null);
  /** Drops folder counts that arrive after a newer request, for instance one for another campaign. */
  private readonly folderCountsGuard = createRequestGuard();

  /** Live "Mine" triage count — open conversations assigned to the current user. Null until
   *  counts have loaded for the selected campaign; recomputes on every refreshFolderCounts
   *  (assign/close/delete), which is what keeps the sidebar Inbox badge in step with
   *  reassignments. */
  public readonly assignedOpenCount = computed<number | null>(() => {
    if (this.countedForCampaign() !== this.campaignContext.activeCampaignId()) return null;
    const mine = this.emailFolders().find((f) => f.id === SPECIAL_FOLDERS.ASSIGNED_TO_ME);
    return mine?.email_count ?? null;
  });

  public readonly currentSelectedFolderId = signal<string | null>(null);

  public isLoading = this._loading.visible;

  /** Ungated fetch-in-flight flag — drives skeleton-vs-empty in the email list. */
  public isFetching = this._loading.active;

  public async loadAllFolders(): Promise<EmailFolderType[]> {
    const folders = (await this.svc.getFolders()) as EmailFolderType[];
    this.emailFolders.set(folders);
    return folders;
  }

  public async loadAllFoldersWithCounts(): Promise<(EmailFolderType & { email_count: number })[]> {
    const isCurrent = this.folderCountsGuard.begin();
    await this.campaignContext.ensureLoaded();
    const campaignId = this.campaignContext.activeCampaignId();
    const folders = (await this.svc.getFoldersWithCounts()) as (EmailFolderType & { email_count: number })[];
    if (!isCurrent()) return folders;
    this.emailFolders.set(folders);
    this.countedForCampaign.set(campaignId);

    // Auto-select default folder if none chosen yet
    if (!this.currentSelectedFolderId() && folders.length > 0) {
      const def = folders.find((f) => f.is_default);
      if (def) this.selectFolder(def);
    }
    return folders;
  }

  public hasMore = signal<boolean>(true);

  /** The order the open folder is listed in. The server sorts, so every loaded page follows it. */
  public readonly sortOrder = signal<EmailSortOrder>('newest');

  /**
   * What the open folder is searched for; empty when it is not. Every list request carries it, so
   * the next page and the automatic refresh keep to the search. Opening a folder ends it.
   */
  public readonly searchText = signal('');

  private readonly _loadingMore = createLoadingGate();

  /**
   * Synchronous re-entrancy guard for {@link loadNextPage}. The gate's `visible`
   * signal is deliberately flicker-delayed (~300ms), so it cannot double as an
   * in-flight check — a fast second scroll event would slip past it.
   */
  private loadingMoreInFlight = false;

  /**
   * Numbers every list request. A response is applied only when no list request was started after
   * it, so an older reload that answers late can never overwrite a newer one, and a response for
   * the previous campaign can never land after a campaign switch.
   */
  private listRequestSeq = 0;

  /** The number of the newest list request while it is running, otherwise null. */
  private runningReload: number | null = null;
  /** The user reached the end of the list during a reload: load the next page when it has ended. */
  private nextPageWanted = false;
  /** What each folder's loaded rows answer; not {@link listQuery} after a reload that failed. */
  private readonly loadedQuery = new Map<string, string>();

  /** The campaign whose mail is in the stores; see {@link enterInbox}. */
  private loadedForCampaign: string | null | undefined = undefined;

  /** Spinner for the load-more row — gated, so sub-300ms pages never flicker it. */
  public readonly isLoadingMore = this._loadingMore.visible;

  /**
   * Opens the folder's first page. Used when a folder is opened and when the sort order changes:
   * both start the list again from the top.
   */
  public async loadEmailsForFolder(folderId: string): Promise<void> {
    await this.loadRows(folderId, INITIAL_PAGE_SIZE);
  }

  /**
   * Reloads the folder after a change, keeping as many rows as are loaded now, so the pages the
   * user had scrolled to are not dropped.
   */
  public async refreshFolder(folderId: string): Promise<void> {
    const loaded = this.state.emailIdsByFolderId()[folderId]?.length ?? 0;
    await this.loadRows(folderId, Math.max(INITIAL_PAGE_SIZE, loaded));
  }

  public async loadNextPage(): Promise<void> {
    const folderId = this.currentSelectedFolderId();
    if (!folderId || this.loadingMoreInFlight || !this.hasMore()) return;
    // The reload decides which rows, and in which order, the next page comes after.
    if (this.runningReload !== null) {
      this.nextPageWanted = true;
      return;
    }

    this.loadingMoreInFlight = true;
    const seq = this.listRequestSeq;
    using _ = this._loadingMore.begin();
    try {
      // A page in the chosen order, or of the search, does not follow rows loaded for another one.
      if ((this.loadedQuery.get(folderId) ?? this.listQuery()) !== this.listQuery()) {
        await this.loadEmailsForFolder(folderId);
        return;
      }
      // Offset = the loaded rows the server still lists in this folder, so the page follows them.
      const offset = this.state.countStillListed(folderId);
      const requestedAt = this.state.listRequestTime();
      const raw = await this.svc.getEmails(folderId, NEXT_PAGE_SIZE, offset, this.sortOrder(), this.searchParam());
      const emailsFromServer: ServerEmail[] = raw.map(normalizeServerEmailRow);

      // Ignore late results if the user switched folders, or the list was reloaded, meanwhile.
      if (folderId === this.currentSelectedFolderId() && seq === this.listRequestSeq) {
        this.state.setEmailsForFolder(folderId, emailsFromServer, true, requestedAt);
        if (emailsFromServer.length < NEXT_PAGE_SIZE) {
          // End of the folder — go quiet: no spinner, no banner, scrolling just stops loading.
          this.hasMore.set(false);
        }
      }
    } catch (e) {
      console.error('Failed to load next page of emails', e);
    } finally {
      this.loadingMoreInFlight = false;
    }
  }

  /** Lists the open folder in another order, starting again from its first page. */
  public async setSortOrder(order: EmailSortOrder): Promise<void> {
    if (order === this.sortOrder()) return;
    this.sortOrder.set(order);
    const folderId = this.currentSelectedFolderId();
    if (folderId) await this.loadEmailsForFolder(folderId);
  }

  /** Lists only the open folder's emails whose sender or subject contains the text; empty lists all. */
  public async setSearch(text: string): Promise<void> {
    const search = text.trim();
    if (search === this.searchText()) return;
    this.searchText.set(search);
    const folderId = this.currentSelectedFolderId();
    if (folderId) await this.loadEmailsForFolder(folderId);
  }

  private searchParam(): string | undefined {
    return this.searchText() || undefined;
  }

  /** The order and the search together, to compare two list requests. */
  private listQuery(): string {
    return `${this.sortOrder()} ${this.searchText()}`;
  }

  /**
   * Called each time the inbox page opens, and when the active campaign changes while it is
   * open. The stores outlive the page, so without this the open folder kept the list from the
   * last visit, and after a campaign switch showed the previous campaign's mail under the new
   * campaign's counts. A campaign switch also clears the loaded mail and the selection.
   */
  public async enterInbox(): Promise<void> {
    await this.campaignContext.ensureLoaded();
    const campaignId = this.campaignContext.activeCampaignId();
    if (this.loadedForCampaign !== undefined && campaignId !== this.loadedForCampaign) {
      this.listRequestSeq++; // drop any response still on its way for the previous campaign
      this.state.clearLoadedMail();
      this.searchText.set('');
    }
    this.loadedForCampaign = campaignId;

    const folderId = this.currentSelectedFolderId();
    this.startAutoRefresh();
    await this.loadAllFoldersWithCounts();
    // A folder that was opened meanwhile, by the user or as the default one, loads its own list.
    if (folderId && folderId === this.currentSelectedFolderId()) await this.loadEmailsForFolder(folderId);
  }

  /**
   * While the inbox page is open, reloads the folder counts and the open folder's list every
   * {@link AUTO_REFRESH_INTERVAL_MS}, so mail synced in the background appears without a page
   * reload. The list keeps every page the user has scrolled to and the selection (see
   * {@link refreshFolder}); nothing is marked read. A tick is skipped while a reload or a page
   * load is already running, and while the browser tab is hidden — then one refresh runs when the
   * tab is visible again. Started by {@link enterInbox}; idempotent. It stops itself on the first
   * tick after the user has left the inbox page, and {@link stopAutoRefresh} stops it at once.
   */
  public startAutoRefresh(): void {
    if (this.autoRefreshTimer !== undefined) return;
    this.autoRefreshMissed = false;
    this.autoRefreshTimer = setInterval(() => void this.autoRefreshTick(), AUTO_REFRESH_INTERVAL_MS);
    this.document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** Stops the auto-refresh timer and its tab-visibility listener. Safe to call when stopped. */
  public stopAutoRefresh(): void {
    if (this.autoRefreshTimer !== undefined) clearInterval(this.autoRefreshTimer);
    this.autoRefreshTimer = undefined;
    this.autoRefreshMissed = false;
    this.document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  private inboxIsOpen(): boolean {
    return this.router.url.split(/[?#]/)[0] === INBOX_PATH;
  }

  private async autoRefreshTick(): Promise<void> {
    if (!this.inboxIsOpen()) {
      this.stopAutoRefresh();
      return;
    }
    if (this.document.visibilityState !== 'visible') {
      this.autoRefreshMissed = true;
      return;
    }
    // A reload or a page load already running would be cut short by another list request.
    if (this.autoRefreshInFlight || this.loadingMoreInFlight || this._loading.active()) return;

    this.autoRefreshInFlight = true;
    try {
      await this.loadAllFoldersWithCounts();
      const folderId = this.currentSelectedFolderId();
      if (folderId) await this.refreshFolder(folderId);
    } catch (e) {
      console.warn('Inbox auto-refresh failed', e);
    } finally {
      this.autoRefreshInFlight = false;
    }
  }

  private async loadRows(folderId: string, count: number): Promise<void> {
    const seq = ++this.listRequestSeq;
    this.runningReload = seq;
    using _ = this._loading.begin();
    if (folderId === this.currentSelectedFolderId()) this.hasMore.set(true);
    let loaded = false;
    try {
      const sort = this.sortOrder();
      const search = this.searchParam();
      const query = this.listQuery();
      const requestedAt = this.state.listRequestTime();
      const rows: ServerEmail[] = [];
      // The server returns at most MAX_PAGE_SIZE rows a request.
      while (rows.length < count) {
        const limit = Math.min(MAX_PAGE_SIZE, count - rows.length);
        const raw = await this.svc.getEmails(folderId, limit, rows.length, sort, search);
        if (seq !== this.listRequestSeq) return; // a newer list request has started
        rows.push(...raw.map(normalizeServerEmailRow));
        if (raw.length < limit) break;
      }

      this.state.setEmailsForFolder(folderId, rows, false, requestedAt);
      this.loadedQuery.set(folderId, query);
      if (folderId === this.currentSelectedFolderId()) {
        this.hasMore.set(rows.length >= count);
      }
      loaded = true;
    } finally {
      if (this.runningReload === seq) {
        this.runningReload = null;
        const wanted = this.nextPageWanted;
        this.nextPageWanted = false;
        // After a failed reload the rows may be in the previous order, which a new page does not follow.
        if (wanted && loaded) void this.loadNextPage();
      }
    }
  }

  public async refreshFolderCounts(): Promise<void> {
    await this.loadAllFoldersWithCounts();
  }

  public selectFolder(folder: EmailFolderType | null): void {
    const id = folder ? String(folder.id) : null;
    this.currentSelectedFolderId.set(id);
    this.state.activeFolderId.set(id);
    this.nextPageWanted = false;
    this.searchText.set('');
    if (id) void this.loadEmailsForFolder(id);
  }
}

type SqlBool = boolean | 0 | 1 | '0' | '1' | 't' | 'f' | 'true' | 'false' | null | undefined;

/** A row of a folder. A draft has only the fields it shares with an email. */
type ServerEmailRow = Pick<ServerEmail, 'updated_at'> &
  Partial<Omit<ServerEmail, 'attachment_count' | 'date_sent' | 'has_attachment' | 'is_read' | 'status'>> & {
    attachment_count?: bigint | boolean | number | string | null;
    date_sent?: Date | string | null;
    has_attachment?: SqlBool;
    is_read?: SqlBool;
    status?: string | null;
  };

function normalizeServerEmailRow(r: ServerEmailRow): ServerEmail {
  // prefer explicit flag; otherwise derive from count
  const hasFlag = toBool(r.has_attachment);
  const countNum = toNum(r.attachment_count);

  return {
    id: String(r.id),
    folder_id: String(r.folder_id),
    updated_at: r.updated_at, // OK if string or Date per your type
    date_sent: r.date_sent ? new Date(r.date_sent) : null,
    is_favourite: !!r.is_favourite,
    status: r.status ?? undefined,
    from_email: r.from_email ?? null,
    from_name: r.from_name ?? null,
    to_email: r.to_email ?? null,
    subject: r.subject ?? null,
    preview: r.preview ?? null,
    preview_text: r.preview_text ?? null,
    assigned_to: r.assigned_to ?? null,

    has_attachment: hasFlag ?? (countNum !== undefined ? countNum > 0 : undefined),
    attachment_count: typeof r.attachment_count === 'boolean' ? undefined : countNum,
    is_read: toBool(r.is_read) ?? false,
    sender_first_name: r.sender_first_name ?? null,
    sender_last_name: r.sender_last_name ?? null,
    replied_at: r.replied_at ?? null,
    replied_by_id: r.replied_by_id ?? null,
    replied_by_name: r.replied_by_name ?? null,
    forwarded_at: r.forwarded_at ?? null,
    forwarded_by_id: r.forwarded_by_id ?? null,
    forwarded_by_name: r.forwarded_by_name ?? null,
  };
}

function toBool(v: SqlBool): boolean | undefined {
  if (v === true || v === 1 || v === '1' || v === 't' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'f' || v === 'false') return false;
  return undefined;
}

function toNum(n: unknown): number | undefined {
  if (n == null) return undefined;
  if (typeof n === 'bigint') return Number(n);
  if (typeof n === 'string') return Number(n) || 0;
  if (typeof n === 'number') return n;
  return undefined;
}
