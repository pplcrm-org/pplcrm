import { CdkDrag, CdkDragHandle, CdkDragPlaceholder, CdkDropList, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { MERGE_FIELD_NAMES, type MergeFieldName } from '@common';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Notice } from '@uxcommon/components/notice/notice';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { SegmentedChoice, type SegmentedOption } from '@uxcommon/components/segmented-choice/segmented-choice';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { NewsletterImageUploadService } from '../services/newsletter-image-upload.service';
import { InlineBlockText, type CaretTarget } from './parts/inline-block-text';
import { BlockHistory, type HistoryRestore, type RecordOptions } from './newsletter-block-history';
import {
  createBlock,
  insertBlockAt,
  isEmailBlockType,
  moveBlock,
  tryImportHtmlToBlocks,
  type EmailBlockType,
} from './newsletter-block-ops';
import {
  EmailBlock,
  socialSvgPaths,
  getSocialBgColor,
  getSocialIconColor,
  getTemplateBlocks,
  type TemplatePreset,
  compileBlocksToHtml,
  compileBlocksToPlainText,
} from './newsletter-templates';
import {
  escapeHtmlText,
  htmlDocumentPlainText,
  mergeTokenRegex,
  paragraphBlockHtml,
  upgradeParagraphBlock,
} from './newsletter-rich-text';

/**
 * The block-model JSON comment the compiled document embeds. ngOnInit rebuilds the visual design
 * from it, so it must not survive a hand edit of the HTML (the send path strips it as well, in
 * lib/mail/newsletter-render.ts).
 */
const BLOCK_DATA_COMMENT_RE = /<!--\s*PPLCRM_VISUAL_BLOCKS_DATA:[\s\S]*?-->/g;

/** One merge field in the quick-insert panel; clicking the chip drops `{name}` at the caret. */
interface MergeVariable {
  name: MergeFieldName;
  label: string;
}

/** One palette entry: the tile in the Blocks tab and the "+" insert menu both render from this. */
interface PaletteEntry {
  type: EmailBlockType;
  label: string;
  icon: PcIconNameType;
  iconClass: string;
}

@Component({
  selector: 'pc-visual-newsletter-editor',
  imports: [
    Icon,
    TabBar,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    CdkDragPlaceholder,
    CdkScrollable,
    InlineBlockText,
    NgTemplateOutlet,
    Notice,
    SegmentedChoice,
  ],
  templateUrl: './visual-newsletter-editor.html',
  host: { '(document:keydown)': 'onDocumentKeydown($event)' },
})
export class VisualNewsletterEditorComponent implements OnInit {
  public readonly htmlContent = model<string>('');
  public readonly plainTextContent = model<string>('');

  protected readonly blocks = signal<EmailBlock[]>([]);
  protected readonly selectedBlockId = signal<string | null>(null);
  protected readonly previewMode = signal<'desktop' | 'mobile'>('desktop');
  protected readonly previewModes: SegmentedOption<'desktop' | 'mobile'>[] = [
    { id: 'desktop', label: 'Desktop' },
    { id: 'mobile', label: 'Mobile' },
  ];
  protected readonly editorMode = signal<'visual' | 'code'>('visual');
  protected readonly activeTab = signal<'blocks' | 'edit'>('blocks');

  /**
   * Exactly what the code view's textarea holds. Kept separate from `htmlContent` because the
   * saved HTML has the block-data comment stripped out of it (see handleRawHtmlEdit) — binding the
   * textarea to the saved value would rewrite the text under the user's cursor as they type.
   */
  protected readonly rawHtmlDraft = signal<string>('');

  /** True once the HTML has been hand-edited in the code view, so it is no longer the compiled
   * output of `blocks()` and switching back to visual would replace the user's own markup. */
  protected readonly rawHtmlEdited = signal(false);

  /** Undo and Redo for the block list (the toolbar buttons and Ctrl+Z / Ctrl+Shift+Z). */
  private readonly history = new BlockHistory();
  protected readonly canUndo = this.history.canUndo;
  protected readonly canRedo = this.history.canRedo;
  /** "Ctrl+" or "⌘", for the shortcut shown in the Undo and Redo tooltips. */
  protected readonly modKey = IS_MAC ? '⌘' : 'Ctrl+';
  protected readonly undoTip = computed(() => {
    const label = this.history.undoLabel();
    return label ? `Undo ${label} (${this.modKey}Z)` : 'Nothing to undo yet';
  });
  protected readonly redoTip = computed(() => {
    const label = this.history.redoLabel();
    return label ? `Redo ${label} (${this.modKey}Shift+Z)` : 'Nothing to redo';
  });
  /** The block Undo or Redo just changed; it flashes once (as a grid cell does after Undo) so the eye finds it. */
  protected readonly flashedBlockId = signal<string | null>(null);
  private flashTimer: ReturnType<typeof setTimeout> | undefined;

  /** Seam index whose "+" insert picker is open, or null when closed. */
  protected readonly insertMenuIndex = signal<number | null>(null);

  /** The 7 block types: palette tiles and the "+" insert menu share this list. */
  protected readonly paletteTypes: readonly PaletteEntry[] = [
    { type: 'heading', label: 'Heading', icon: 'document-text', iconClass: 'text-primary' },
    { type: 'text', label: 'Paragraph', icon: 'document-text', iconClass: 'text-success' },
    { type: 'image', label: 'Image', icon: 'file-image', iconClass: 'text-warning' },
    { type: 'button', label: 'Button', icon: 'star-filled', iconClass: 'text-info' },
    { type: 'divider', label: 'Divider', icon: 'bars-3', iconClass: 'text-neutral-content' },
    { type: 'spacer', label: 'Spacer', icon: 'arrows-pointing-out', iconClass: '' },
    { type: 'social', label: 'Social links', icon: 'user-group', iconClass: 'text-primary' },
  ];

  protected readonly panelTabs: PcTabOption[] = [
    { id: 'blocks', label: 'Blocks' },
    { id: 'edit', label: 'Customize' },
  ];

  protected setPanelTab(tab: string): void {
    if (tab === 'blocks' || tab === 'edit') this.activeTab.set(tab);
  }

  protected readonly socialSvgPaths = socialSvgPaths;
  protected getSocialBgColor(platform: string, style: string) {
    return getSocialBgColor(platform, style);
  }
  protected getSocialIconColor(platform: string, style: string) {
    return getSocialIconColor(platform, style);
  }

  /** The name of a block, as the palette gives it. */
  protected blockLabel(type: EmailBlock['type']): string {
    return this.paletteTypes.find((entry) => entry.type === type)?.label ?? 'Block';
  }

  protected getMockVariableValue(name: string): string | undefined {
    const mocks: Record<MergeFieldName, string> = {
      FirstName: 'John',
      LastName: 'Doe',
      Name: 'John Doe',
      Email: 'john.doe@example.com',
      Phone: '(555) 123-4567',
    };
    const key = MERGE_FIELD_NAMES.find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? mocks[key] : undefined;
  }

  /** Plain text (a heading or button label) for the canvas, with merge fields shown as sample values. */
  protected resolveVariablesForPreview(text: string | undefined, isButton = false): string {
    if (!text) return '';
    return this.resolveVariablesInHtml(escapeHtmlText(text), isButton);
  }

  /** A paragraph block's sanitized HTML for the canvas, with merge fields shown as sample values. */
  protected paragraphPreviewHtml(block: EmailBlock): string {
    const html = paragraphBlockHtml(block);
    return html ? this.resolveVariablesInHtml(html, false) : '';
  }

  /** Replaces merge tokens in already-safe HTML with highlighted sample values. */
  private resolveVariablesInHtml(html: string, isButton: boolean): string {
    return html.replace(mergeTokenRegex(), (match: string, varName: string, fallback: string | undefined) => {
      const mockValue = this.getMockVariableValue(varName);
      const displayValue = mockValue !== undefined ? mockValue : fallback !== undefined ? fallback : match;
      const title = match.replace(/"/g, '&quot;');
      if (isButton) {
        return `<span class="border-b border-dashed border-current font-semibold" title="Variable: ${title}">${displayValue}</span>`;
      }
      return `<span class="border-b border-dashed border-primary/60 text-primary font-semibold" title="Variable: ${title}">${displayValue}</span>`;
    });
  }

  /** Merge fields offered for heading/paragraph copy. */
  protected readonly textVariables: readonly MergeVariable[] = [
    { name: 'FirstName', label: 'First name' },
    { name: 'LastName', label: 'Last name' },
    { name: 'Email', label: 'Email' },
    { name: 'Phone', label: 'Phone' },
  ];

  /** A CTA label only ever personalises on identity, so buttons get the first three. */
  protected readonly buttonVariables: readonly MergeVariable[] = this.textVariables.slice(0, 3);

  /**
   * The in-place text editor of the selected heading, paragraph or button. Only the selected block
   * has one; every other block shows static HTML.
   */
  private readonly inlineText = viewChild<InlineBlockText>('inlineText');

  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** True for the block types whose text is typed on the email. */
  protected isTextBlock(block: EmailBlock): boolean {
    return block.type === 'heading' || block.type === 'text' || block.type === 'button';
  }

  /**
   * Drops `{Variable}` at the caret in the block's text (replacing any selection). The chips suppress
   * mousedown so the text keeps focus; when the text is not being edited the token goes at the end.
   */
  protected insertVariable(block: EmailBlock, variableName: string): void {
    const token = `{${variableName}}`;
    const editor = this.selectedBlockId() === block.id ? this.inlineText() : undefined;
    if (editor) {
      editor.insertToken(token);
      return;
    }
    this.onInlineTextChange(block, (block.content ?? '') + token);
  }

  /**
   * Selects a text block and puts the caret in its text: where it was clicked, or at the end when
   * editing starts from the keyboard (the block's Edit button, or Edit text in the side panel).
   */
  protected startEditing(block: EmailBlock, event?: MouseEvent): void {
    // A click from the keyboard (Enter on a button) has no pointer position.
    const target: CaretTarget = event && event.detail > 0 ? { x: event.clientX, y: event.clientY } : 'end';
    this.selectBlock(block.id, event);
    afterNextRender(() => this.inlineText()?.focusAt(target), { injector: this.injector });
  }

  /** Stores the text typed on the email. The editor emits it already in its stored form. */
  protected onInlineTextChange(block: EmailBlock, value: string): void {
    block.content = value;
    if (block.type === 'text') block.contentFormat = 'html';
    this.commit('edit text', { mergeKey: `content:${block.id}`, blockId: block.id });
  }

  /** Escape (or Enter in a heading or label) leaves the text; focus returns to the block's Edit button. */
  protected onInlineTextDone(block: EmailBlock): void {
    const button = this.host.nativeElement.querySelector<HTMLElement>(`[data-block-edit="${block.id}"]`);
    button?.focus();
  }

  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly settingsSvc = inject(SettingsService);
  private readonly imageUploads = inject(NewsletterImageUploadService);
  private readonly alerts = inject(AlertService);

  /** The image block whose file is uploading, or null. One upload at a time. */
  protected readonly uploadingBlockId = signal<string | null>(null);
  /**
   * True while an image that still has a place in the design uploads. The page that shows this editor
   * must keep it until then: the finished image is written here, and is lost if the editor is gone.
   */
  public readonly imageUploading = computed(() => {
    const id = this.uploadingBlockId();
    return id !== null && this.blocks().some((block) => block.id === id);
  });
  /** Delayed flag for the canvas placeholder, so a fast upload does not flash it. */
  private readonly _imageUpload = createLoadingGate();
  protected readonly imageUploadVisible = this._imageUpload.visible;

  /** Org name shown in the compliance-footer preview (the server appends the real footer at send time). */
  protected readonly footerOrgName = computed(() => {
    const value = this.settingsSvc.snapshotSignal()['organization.name'];
    return typeof value === 'string' ? value.trim() : '';
  });

  /** Org address shown in the compliance-footer preview (the server appends the real one at send time). */
  protected readonly footerAddress = computed(() => {
    const value = this.settingsSvc.snapshotSignal()['organization.address'];
    return typeof value === 'string' ? value.trim() : '';
  });

  /** Tenant footer disclaimer shown in the compliance-footer preview. */
  protected readonly footerDisclaimer = computed(() => {
    const value = this.settingsSvc.snapshotSignal()['communications.footer_disclaimer'];
    return typeof value === 'string' ? value.trim() : '';
  });

  // Computed signals
  protected readonly selectedBlock = computed(() => {
    const id = this.selectedBlockId();
    if (!id) return null;
    return this.blocks().find((b) => b.id === id) ?? null;
  });

  protected readonly compiledHtml = computed(() => {
    return compileBlocksToHtml(this.blocks());
  });

  public ngOnInit(): void {
    // Best-effort fetch of the address/disclaimer for the compliance-footer preview; the
    // preview falls back to guidance copy when the snapshot is unavailable.
    this.settingsSvc.load().catch(() => undefined);

    // Check if the incoming HTML has our saved JSON blocks comment
    const matched = this.htmlContent().match(/<!-- PPLCRM_VISUAL_BLOCKS_DATA: ([\s\S]*?) -->/);
    if (matched && matched[1]) {
      try {
        const decoded = decodeURIComponent(matched[1].trim());
        const parsed = JSON.parse(decoded);
        if (Array.isArray(parsed)) {
          // Older drafts may carry a removable 'footer' block; the compliance footer is
          // appended server-side at send time now, so drop it from the design.
          // Old plain-text paragraphs are converted so they show the same words in the new format.
          const blockList = parsed.filter((b) => b?.type !== 'footer').map(upgradeParagraphBlock);
          this.blocks.set(blockList);
          this.history.reset(blockList);
          const first = blockList[0];
          if (first) {
            this.selectedBlockId.set(first.id);
            this.activeTab.set('edit');
          }
          return;
        }
      } catch (err) {
        console.error('Failed to parse embedded visual block metadata. Defaulting to template.', err);
      }
    }

    // No embedded block model. The visual editor is the default, so try a best-effort import
    // of simple legacy HTML into blocks; fall back to raw-HTML mode only when the content
    // would not survive the round-trip. Empty content starts from the welcome template.
    const legacyHtml = this.htmlContent().trim();
    if (!legacyHtml) {
      this.loadTemplate('welcome', false);
      return;
    }
    const imported = tryImportHtmlToBlocks(legacyHtml);
    if (imported) {
      this.blocks.set(imported);
      this.history.reset(imported);
      this.selectedBlockId.set(imported[0]?.id ?? null);
      this.activeTab.set('edit');
    } else {
      // Hand-written HTML that does not survive the round-trip: show it as it is, in code view.
      this.rawHtmlDraft.set(this.htmlContent());
      this.rawHtmlEdited.set(true);
      this.editorMode.set('code');
    }
  }

  protected selectBlock(id: string, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    this.insertMenuIndex.set(null);
    // Typing in another block after this is a new undo step, even in a field of the same kind.
    if (this.selectedBlockId() !== id) this.history.breakMerge();
    this.selectedBlockId.set(id);
    this.activeTab.set('edit');
  }

  /** Toggles the "+" insert picker at the given seam index. */
  protected toggleInsertMenu(index: number, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    this.insertMenuIndex.set(this.insertMenuIndex() === index ? null : index);
  }

  protected toggleEditorMode(): void {
    if (this.editorMode() === 'visual') {
      // The code view starts from the HTML that is actually stored, not from a recompile.
      this.rawHtmlDraft.set(this.htmlContent());
      this.editorMode.set('code');
      return;
    }
    // Going back to visual recompiles the HTML from the blocks, which throws away anything typed
    // in the code view. Ask first, and name what is about to be replaced.
    if (this.rawHtmlEdited()) {
      void this.confirmReturnToVisual();
      return;
    }
    this.editorMode.set('visual');
    this.updateBlocks();
  }

  /** Confirms replacing hand-written HTML with the visual design before switching modes. */
  private async confirmReturnToVisual(): Promise<void> {
    const confirmed = await this.confirmDlg.confirm({
      title: 'Replace your HTML with the visual design?',
      message:
        'The HTML you edited by hand will be replaced by the blocks in the visual editor, and your hand-written changes will be lost. Stay in code view to keep them.',
      variant: 'warning',
      confirmText: 'Replace with the visual design',
      cancelText: 'Keep my HTML',
    });
    if (!confirmed) return;
    this.rawHtmlEdited.set(false);
    this.editorMode.set('visual');
    this.updateBlocks();
  }

  // --- Undo / redo ------------------------------------------------------------

  protected undo(): void {
    if (this.editorMode() !== 'visual') return;
    this.restore(this.history.undo());
  }

  protected redo(): void {
    if (this.editorMode() !== 'visual') return;
    this.restore(this.history.redo());
  }

  /**
   * Ctrl+Z / Ctrl+Shift+Z (⌘ on a Mac) outside a text field. In a text field, including the text
   * typed on the email, the key is left to that field's own undo.
   */
  protected onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== 'z' || event.altKey) return;
    if (!(IS_MAC ? event.metaKey : event.ctrlKey)) return;
    if (this.editorMode() !== 'visual' || isTextEntryTarget(event.target)) return;
    // A dialog over the editor owns the keyboard.
    if (event.target instanceof Element && event.target.closest('dialog, [role="dialog"]')) return;
    event.preventDefault();
    if (event.shiftKey) this.redo();
    else this.undo();
  }

  /** Shows a block list that Undo or Redo returned, and selects and flashes the block it changed. */
  private restore(restored: HistoryRestore | null): void {
    if (!restored) return;
    this.insertMenuIndex.set(null);
    this.blocks.set(restored.blocks);
    const ids = new Set(restored.blocks.map((b) => b.id));
    const target = restored.blockId && ids.has(restored.blockId) ? restored.blockId : null;
    const selected = this.selectedBlockId();
    if (target) {
      this.selectedBlockId.set(target);
      this.activeTab.set('edit');
    } else if (selected === null || !ids.has(selected)) {
      this.selectedBlockId.set(restored.blocks[0]?.id ?? null);
    }
    this.flashBlock(target);
    this.propagateChanges();
  }

  private flashBlock(id: string | null): void {
    clearTimeout(this.flashTimer);
    this.flashedBlockId.set(null);
    if (!id) return;
    // Set after a frame so the class is re-added, and the animation runs again, when the same
    // block flashes twice in a row.
    this.flashTimer = setTimeout(() => {
      this.flashedBlockId.set(id);
      this.flashTimer = setTimeout(() => this.flashedBlockId.set(null), FLASH_MS);
    }, 0);
  }

  /** Click-to-add path: inserts after the selected block, or appends when nothing is selected. */
  protected addBlock(type: EmailBlockType): void {
    const selectedId = this.selectedBlockId();
    const selectedIdx = selectedId === null ? -1 : this.blocks().findIndex((b) => b.id === selectedId);
    const index = selectedIdx === -1 ? this.blocks().length : selectedIdx + 1;
    this.addBlockAt(type, index);
  }

  /** Inserts a fresh block of the given type at the given index, selects it, and closes any insert menu. */
  protected addBlockAt(type: EmailBlockType, index: number): void {
    const newBlock = createBlock(type);
    this.blocks.set(insertBlockAt(this.blocks(), newBlock, index));
    this.selectBlock(newBlock.id);
    this.commit('add block', { blockId: newBlock.id });
  }

  /** Handles drops on the canvas: reorder within it, or copy-insert a type dragged from the palette. */
  protected onCanvasDrop(event: CdkDragDrop<EmailBlock[]>): void {
    if (event.previousContainer === event.container) {
      if (event.previousIndex === event.currentIndex) return;
      const moved = this.blocks()[event.previousIndex];
      this.blocks.set(moveBlock(this.blocks(), event.previousIndex, event.currentIndex));
      this.commit('move block', { blockId: moved?.id });
      return;
    }
    // Palette tile dropped onto the canvas: copy semantics — the tile itself stays in the palette.
    const data: unknown = event.item.data;
    if (isEmailBlockType(data)) {
      this.addBlockAt(data, event.currentIndex);
    }
  }

  protected deleteBlock(id: string, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    const filtered = this.blocks().filter((b) => b.id !== id);
    this.blocks.set(filtered);
    if (this.selectedBlockId() === id) {
      this.selectedBlockId.set(filtered[0]?.id ?? null);
    }
    this.commit('delete block', { blockId: id });
  }

  protected duplicateBlock(block: EmailBlock, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    const idx = this.blocks().findIndex((b) => b.id === block.id);
    if (idx === -1) return;

    const id = Math.random().toString(36).substring(2, 9);
    const clone: EmailBlock = JSON.parse(JSON.stringify(block));
    clone.id = id;

    this.blocks.set(insertBlockAt(this.blocks(), clone, idx + 1));
    this.selectBlock(id);
    this.commit('duplicate block', { blockId: id });
  }

  protected moveBlockUp(idx: number, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (idx <= 0) return;
    const moved = this.blocks()[idx];
    this.blocks.set(moveBlock(this.blocks(), idx, idx - 1));
    this.commit('move block', { blockId: moved?.id });
  }

  protected moveBlockDown(idx: number, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (idx >= this.blocks().length - 1) return;
    const moved = this.blocks()[idx];
    this.blocks.set(moveBlock(this.blocks(), idx, idx + 1));
    this.commit('move block', { blockId: moved?.id });
  }

  protected updateBlocks(): void {
    const list = [...this.blocks()];
    // Trigger signal recomputation and propagation
    this.blocks.set(list);
    this.propagateChanges();
  }

  /** Stores a change to the blocks as one undo step (see RecordOptions.mergeKey) and passes it on. */
  private commit(label: string, options: RecordOptions = {}): void {
    this.updateBlocks();
    this.history.record(this.blocks(), label, options);
  }

  // --- Ad-hoc style/content knobs (value + input/change handlers, no forms) ---

  /** Writes a plain-text field of the block (content, urls, footer copy) from a native input/textarea event. */
  protected setBlockText(block: EmailBlock, field: EditableBlockTextField, event: Event): void {
    block[field] = eventValue(event);
    this.commit(field === 'linkUrl' ? 'change link' : 'change image', {
      mergeKey: `${field}:${block.id}`,
      blockId: block.id,
    });
  }

  /**
   * Upload a picked file into an image block. The block keeps its previous image until the upload
   * succeeds; on failure the user is told why and nothing changes. The address written into the
   * block is permanent (it ends up in sent emails), so it is set only once the server confirms it.
   */
  protected async onImageFileSelected(block: EmailBlock, event: Event): Promise<void> {
    const input = event.target instanceof HTMLInputElement ? event.target : null;
    const file = input?.files?.[0];
    if (!input || !file || this.uploadingBlockId() !== null) return;

    this.uploadingBlockId.set(block.id);
    using _ = this._imageUpload.begin();
    try {
      const result = await this.imageUploads.upload(file);
      if (!result.ok) {
        this.alerts.showError(result.message);
        return;
      }
      // The block may have been deleted (or replaced by Undo) while the file uploaded, so write to
      // the block as it is now.
      const live = this.blocks().find((b) => b.id === block.id);
      if (!live) return;
      live.imageUrl = result.url;
      this.commit('upload image', { blockId: live.id });
      this.alerts.showSuccess('Image uploaded');
    } finally {
      this.uploadingBlockId.set(null);
      // Clear the picker so choosing the same file again fires a change event.
      input.value = '';
    }
  }

  /** Writes a string-valued style property (colors, sizes, paddings) from a native control event. */
  protected setBlockStyle(block: EmailBlock, key: StringStyleKey, event: Event): void {
    this.ensureStyles(block)[key] = eventValue(event);
    this.commit('change style', { mergeKey: `style.${key}:${block.id}`, blockId: block.id });
  }

  protected setBlockAlign(block: EmailBlock, event: Event): void {
    const value = eventValue(event);
    if (value === 'left' || value === 'center' || value === 'right') {
      this.ensureStyles(block).textAlign = value;
      this.commit('change alignment', { blockId: block.id });
    }
  }

  protected setSocialIconStyle(block: EmailBlock, event: Event): void {
    const value = eventValue(event);
    if (
      value === 'circular-solid' ||
      value === 'circular-gray' ||
      value === 'simple-color' ||
      value === 'simple-gray'
    ) {
      block.socialIconStyle = value;
      this.commit('change icon style', { blockId: block.id });
    }
  }

  protected setSocialUrl(block: EmailBlock, social: { platform: string; url: string }, event: Event): void {
    social.url = eventValue(event);
    this.commit('change social link', { mergeKey: `social.${social.platform}:${block.id}`, blockId: block.id });
  }

  protected onRawHtmlInput(event: Event): void {
    this.handleRawHtmlEdit(eventValue(event));
  }

  private ensureStyles(block: EmailBlock): NonNullable<EmailBlock['styles']> {
    block.styles ??= {};
    return block.styles;
  }

  protected handleRawHtmlEdit(html: string): void {
    this.rawHtmlDraft.set(html);
    this.rawHtmlEdited.set(true);
    // The compiled document carries the block model in a JSON comment, and ngOnInit rebuilds the
    // design from that comment when the draft is reopened — which would silently discard whatever
    // was typed here. Once the HTML has been edited by hand it is no longer the output of those
    // blocks, so the comment goes with the edit and the draft stays raw HTML from now on.
    this.htmlContent.set(html.replace(BLOCK_DATA_COMMENT_RE, '').trimStart());
    this.plainTextContent.set(htmlDocumentPlainText(html));
  }

  protected loadTemplate(preset: TemplatePreset, triggerPropagate = true): void {
    const tpl = getTemplateBlocks(preset).map(upgradeParagraphBlock);
    this.blocks.set(tpl);
    this.selectedBlockId.set(tpl[0]?.id || null);
    this.activeTab.set('edit');

    if (triggerPropagate) {
      this.propagateChanges();
      this.history.record(tpl, 'load template');
    } else {
      this.history.reset(tpl);
    }
  }

  private propagateChanges(): void {
    const html = this.compiledHtml();
    const text = compileBlocksToPlainText(this.blocks());

    this.htmlContent.set(html);
    this.plainTextContent.set(text);
  }
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * How long an undone or redone block keeps its highlight: the length of the `animate-saved-flash`
 * keyframe (styles.css), the same flash the data grid shows on a cell after Undo.
 */
const FLASH_MS = 1200;

/** True when the key press is going to something the user types in, which has its own undo. */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  // The attribute check as well: some environments (jsdom) do not implement isContentEditable.
  return target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

/** Input types with no text to undo: a key press on them is a shortcut for the editor. */
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'radio',
  'range',
  'submit',
  'reset',
  'file',
  'color',
  'image',
]);

/** Block fields that are edited as free text in the Customize panel (block text is typed on the email). */
type EditableBlockTextField = 'linkUrl' | 'imageUrl' | 'imageAlt' | 'imageWidth';

/** Style keys typed as plain strings on EmailBlock['styles'] (textAlign is handled separately). */
type StringStyleKey =
  | 'color'
  | 'backgroundColor'
  | 'fontSize'
  | 'paddingTop'
  | 'paddingBottom'
  | 'borderRadius'
  | 'borderColor'
  | 'borderWidth'
  | 'height';

/** Safely reads the string value from a native input/textarea/select event target. */
function eventValue(event: Event): string {
  const target = event.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return target.value;
  }
  return '';
}
