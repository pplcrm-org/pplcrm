import { Component, DestroyRef, OnInit, computed, inject, output, signal } from '@angular/core';
import { Icon } from '@uxcommon/components/icons/icon';
import type { PcIconNameType } from '@uxcommon/components/icons/icons.index';
import { Swap } from '@uxcommon/components/swap/swap';
import { TimeAgoPipe } from '@uxcommon/pipes/timeago.pipe';
import { CanWriteDirective } from '@uxcommon/write-access';

import type { EmailFolderType } from '../../../../../../../../libs/common/src/lib/models';
import { EmailsStore } from '../../services/store/emailstore';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

const TRIAGE_COLLAPSED_KEY = 'pc-email-triage-collapsed';

const FOLDERS_WIDTH_KEY = 'pc-email-folders-width';

/** Widths of the open folder list, in pixels. Below the minimum its names and counts no longer fit. */
const DEFAULT_WIDTH = 192;
const MIN_WIDTH = 144;
const MAX_WIDTH = 320;
/** Dragged narrower than this, the list collapses to icons. */
const COLLAPSE_BELOW = 96;
const KEY_STEP = 16;

function clampWidth(width: number): number {
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));
}

function readStoredWidth(): number {
  const stored = Number(localStorage.getItem(FOLDERS_WIDTH_KEY));
  return stored > 0 ? clampWidth(stored) : DEFAULT_WIDTH;
}

/** Pinned open until the user collapses it. */
function readStoredCollapsed(): boolean {
  return localStorage.getItem(TRIAGE_COLLAPSED_KEY) === 'true';
}

@Component({
  selector: 'pc-email-folder-list',
  imports: [LoadingBlock, CanWriteDirective, Swap, Icon, TimeAgoPipe],
  host: {
    // Holds the rail's place in the row. The rail itself lies on top of the email list when it
    // widens on hover, so the list and the email being read do not move under the pointer.
    class: 'relative block h-full w-full shrink-0 md:w-12',
    '[class]': "foldersCollapsed() ? '' : 'xl:w-(--folders-width)'",
    // At most a fifth of the window, so the email being read keeps its room on a smaller screen.
    '[style.--folders-width]': "'min(' + foldersWidth() + 'px, max(12rem, 20vw))'",
  },
  templateUrl: 'email-folder-list.html',
})
export class EmailFolderList implements OnInit {
  protected readonly store = inject(EmailsStore);

  constructor() {
    // Stop the 2-minute inbox refresh as soon as the inbox is left, not at its next tick.
    inject(DestroyRef).onDestroy(() => this.store.stopAutoRefresh());
  }

  protected trackByFolderId = (_: number, f: EmailFolderType) => String(f.id);

  public readonly folderSelected = output<EmailFolderType>();

  public readonly folders = this.store.allFolders;

  /**
   * On wide screens (xl) the rail stays open, with folder names and counts, until the user collapses
   * it; the choice is remembered per browser. On narrower ones it is a strip of icons that widens
   * while the pointer or the keyboard focus is in it.
   */
  public readonly foldersCollapsed = signal(readStoredCollapsed());

  /**
   * True from a choice in the rail until the pointer leaves it. The widened rail covers the start of
   * the list, where the user goes next, so it does not wait for the pointer to go away.
   */
  protected readonly shrunk = signal(false);

  /** Width of the open list. The user drags its right edge; remembered per browser. */
  public readonly foldersWidth = signal(readStoredWidth());
  protected readonly minWidth = MIN_WIDTH;
  protected readonly maxWidth = MAX_WIDTH;

  /** Where the drag began: the pointer's position and the width of the list at that moment. */
  private readonly drag = signal<{ x: number; width: number } | undefined>(undefined);
  protected readonly resizing = computed(() => this.drag() !== undefined);

  protected readonly asideWidthClass = computed(() =>
    [this.foldersCollapsed() ? '' : 'xl:w-(--folders-width)', this.shrunk() ? '' : 'md:hover:w-(--folders-width)'].join(
      ' ',
    ),
  );

  public readonly realFoldersCollapsed = signal(false);

  public readonly newEmail = output<void>();

  public emitNewEmail() {
    this.shrunk.set(true);
    this.newEmail.emit();
  }

  public getEmailCount(folder: EmailFolderType): number {
    return 'email_count' in folder && typeof folder.email_count === 'number' ? folder.email_count : 0;
  }

  public ngOnInit(): void {
    void this.loadOnInit();
  }

  /** The folders are being read for this visit. */
  protected readonly loading = signal(true);

  private async loadOnInit(): Promise<void> {
    try {
      // Also reloads the open folder's list: the stores outlive this page, so a return visit (or
      // a visit after switching campaign) must not show the list from last time.
      await this.store.enterInbox();
    } catch (e) {
      console.error('Failed to load folders with counts', e);
    } finally {
      this.loading.set(false);
    }
  }

  public selectFolder(folder: EmailFolderType): void {
    this.shrunk.set(true);
    this.folderSelected.emit(folder);
  }

  public toggleFolders(): void {
    this.foldersCollapsed.update((v) => !v);
    this.storeLayout();
  }

  protected startResize(event: PointerEvent): void {
    const handle = event.currentTarget;
    if (event.button !== 0 || !(handle instanceof HTMLElement)) return;
    handle.setPointerCapture(event.pointerId);
    const width = handle.parentElement?.getBoundingClientRect().width ?? this.foldersWidth();
    this.drag.set({ x: event.clientX, width });
  }

  protected resize(event: PointerEvent): void {
    const drag = this.drag();
    if (!drag || event.clientX === drag.x) return;
    const width = drag.width + event.clientX - drag.x;
    const collapse = width < COLLAPSE_BELOW;
    this.foldersCollapsed.set(collapse);
    // The pointer is still over the list, which would otherwise widen it again at once.
    this.shrunk.set(collapse);
    if (!collapse) this.foldersWidth.set(clampWidth(width));
  }

  protected endResize(): void {
    this.drag.set(undefined);
    this.storeLayout();
  }

  protected resizeWithKey(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0;
    if (step === 0) return;
    event.preventDefault();
    this.openAt(this.foldersWidth() + step);
  }

  protected resetWidth(): void {
    this.openAt(DEFAULT_WIDTH);
  }

  private openAt(width: number): void {
    this.foldersWidth.set(clampWidth(width));
    this.foldersCollapsed.set(false);
    this.storeLayout();
  }

  private storeLayout(): void {
    localStorage.setItem(TRIAGE_COLLAPSED_KEY, String(this.foldersCollapsed()));
    localStorage.setItem(FOLDERS_WIDTH_KEY, String(this.foldersWidth()));
  }

  public toggleRealFolders(): void {
    this.realFoldersCollapsed.update((v) => !v);
  }

  protected getIcon(folder: EmailFolderType): PcIconNameType {
    return folder.icon as PcIconNameType;
  }

  protected isSelected(folder: EmailFolderType): boolean {
    return String(folder.id) === String(this.store.currentSelectedFolderId());
  }
}
