import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  ViewEncapsulation,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Editor, type ChainedCommands } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { TableKit } from '@tiptap/extension-table';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyleKit } from '@tiptap/extension-text-style';
import { Placeholder } from '@tiptap/extensions';
import StarterKit from '@tiptap/starter-kit';
import type { EditorView } from '@tiptap/pm/view';

import { Icon } from '@icons/icon';

import { upgradeQuillHtml } from './legacy-quill-html';
import {
  BlockFormat,
  FONT_FAMILIES,
  FONT_SIZES,
  LINK_PROTOCOLS,
  Video,
  normalizeLinkUrl,
  videoEmbedUrl,
  type FontChoice,
  type SizeChoice,
} from './rich-text-extensions';
import { RteGlyph } from './rte-glyph';

/**
 * Which controls the toolbar shows.
 *  - `email`: the compose window's single row (undo/redo, font, size, marks, quote, color, align,
 *    lists, link, image, clear) with a slot for the host's own buttons (Attach).
 *  - `full`: every control (the set Quill's default toolbar had), wrapping onto several rows.
 */
export type RichTextToolbar = 'email' | 'full';

type Align = 'left' | 'center' | 'right' | 'justify';

/** The address prompt under the toolbar, for a link or a video. */
type UrlPrompt = { kind: 'link' | 'video'; value: string; error: string | null };

/** Quill's text and highlight colors, so the same choices stay available. */
export const EDITOR_COLORS = [
  '#000000', '#e60000', '#ff9900', '#ffff00', '#008a00', '#0066cc', '#9933ff',
  '#ffffff', '#facccc', '#ffebcc', '#ffffcc', '#cce8cc', '#cce0f5', '#ebd6ff',
  '#bbbbbb', '#f06666', '#ffc266', '#ffff66', '#66b966', '#66a3e0', '#c285ff',
  '#888888', '#a10000', '#b26b00', '#b2b200', '#006100', '#0047b2', '#6b24b2',
  '#444444', '#5c0000', '#663d00', '#666600', '#003700', '#002966', '#3d1466',
] as const; // prettier-ignore

/** Image types the Insert-image button and paste/drop accept (the types Quill accepted). */
const IMAGE_TYPES: readonly string[] = ['image/png', 'image/gif', 'image/jpeg', 'image/bmp', 'image/x-icon'];

/** True when the editor puts this file into the text itself when it is dropped or pasted there. */
export function isInlineImageFile(file: File): boolean {
  return IMAGE_TYPES.includes(file.type);
}

/**
 * True when a drag event happened over the editable text area of a rich-text editor. A drop
 * there is handled by the editor first: it inserts the files {@link isInlineImageFile} accepts.
 * The toolbar is not part of the text area.
 */
export function isOverEditorBody(event: Event): boolean {
  return event.target instanceof Element && event.target.closest('.ProseMirror') !== null;
}

/**
 * True when pasted HTML holds anything besides one picture. A program such as Excel puts a picture
 * of the copied cells beside their HTML; the HTML is then what the user means to paste. Plain text
 * is not looked at: copying an image file can put its name there.
 */
function hasContentBesidesOneImage(html: string): boolean {
  if (!html) return false;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  if (body.textContent.trim() !== '' || body.querySelector('table')) return true;
  return body.querySelectorAll('img').length !== 1;
}

const UNDO_DEPTH = 200;
const UNDO_GROUP_DELAY_MS = 500;
const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
type HeadingLevel = (typeof HEADING_LEVELS)[number];

const LINK_ERROR = 'Enter a web address (https://…), an email link (mailto:…) or a phone link (tel:…).';
const VIDEO_ERROR =
  'Enter the address of a YouTube or Vimeo video. For a video on another site, add a link to it instead.';

/** Toolbar state read from the editor after each change; drives pressed buttons and select values. */
interface FormatState {
  align: Align;
  background: string | null;
  blockquote: boolean;
  bold: boolean;
  bulletList: boolean;
  codeBlock: boolean;
  color: string | null;
  font: FontChoice | '';
  heading: HeadingLevel | 0;
  inTable: boolean;
  italic: boolean;
  link: boolean;
  orderedList: boolean;
  rtl: boolean;
  size: SizeChoice | '';
  strike: boolean;
  subscript: boolean;
  superscript: boolean;
  underline: boolean;
}

const EMPTY_STATE: FormatState = {
  align: 'left',
  background: null,
  blockquote: false,
  bold: false,
  bulletList: false,
  codeBlock: false,
  color: null,
  font: '',
  heading: 0,
  inTable: false,
  italic: false,
  link: false,
  orderedList: false,
  rtl: false,
  size: '',
  strike: false,
  subscript: false,
  superscript: false,
  underline: false,
};

function isHeadingLevel(value: unknown): value is HeadingLevel {
  return typeof value === 'number' && (HEADING_LEVELS as readonly number[]).includes(value);
}

function isKeyOf<T extends object>(record: T, key: string): key is Extract<keyof T, string> {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** The key whose value equals `value`, or '' when none does. */
function keyForValue<T extends Record<string, string>>(record: T, value: unknown): Extract<keyof T, string> | '' {
  const found = Object.keys(record).find((k) => record[k] === value);
  return found !== undefined && isKeyOf(record, found) ? found : '';
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('unreadable'));
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsDataURL(file);
  });
}

/**
 * A rich-text editor (Tiptap) with a formatting toolbar. It reads and writes HTML.
 *
 * `value` is the HTML to show; `valueChange` emits the HTML after each edit by the user ('' when
 * the editor is empty). A new `value` from the host replaces the content without adding an undo
 * step and without emitting `valueChange`; the HTML this editor emitted itself is not reloaded.
 */
@Component({
  selector: 'pc-rich-text-editor',
  imports: [Icon, NgTemplateOutlet, RteGlyph],
  templateUrl: './rich-text-editor.html',
  styleUrl: './rich-text-editor.css',
  // ProseMirror builds the editing area's DOM itself, outside Angular's templates, so the
  // styles are global and every selector is scoped under `.pc-rte`.
  encapsulation: ViewEncapsulation.None,
  host: { class: 'pc-rte flex min-h-0 flex-col' },
})
export class RichTextEditor {
  public readonly value = input<string>('');
  public readonly valueChange = output<string>();
  public readonly placeholder = input<string>('');
  public readonly toolbar = input<RichTextToolbar>('full');
  /** Shows the font and size pickers (email toolbar only; the compose window hides them when its header is collapsed). */
  public readonly showFontControls = input<boolean>(true);
  /** Fixed height of the editing area (e.g. '220px'); by default it fills the host. */
  public readonly height = input<string | undefined>(undefined);
  /** Accessible name of the editing area. */
  public readonly label = input<string>('Text editor');

  protected readonly colors = EDITOR_COLORS;
  protected readonly headingLevels = HEADING_LEVELS;
  protected readonly imageAccept = IMAGE_TYPES.join(',');
  protected readonly urlPrompt = signal<UrlPrompt | null>(null);

  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly imageInput = viewChild<ElementRef<HTMLInputElement>>('imageInput');
  private readonly urlInput = viewChild<ElementRef<HTMLInputElement>>('urlInput');
  private readonly editor = signal<Editor | null>(null);
  /** Bumped on every editor transaction so `format` re-reads the editor. */
  private readonly revision = signal(0);
  /** The last HTML loaded into, or emitted by, the editor; a `value` equal to it is not reloaded. */
  private lastHtml: string | undefined;

  protected readonly isEmailToolbar = computed(() => this.toolbar() === 'email');

  protected readonly format = computed<FormatState>(() => {
    this.revision();
    const e = this.editor();
    return e ? this.readFormat(e) : EMPTY_STATE;
  });

  constructor() {
    afterNextRender(() => this.createEditor());
    inject(DestroyRef).onDestroy(() => this.editor()?.destroy());

    effect(() => {
      const html = this.value() ?? '';
      const e = this.editor();
      if (!e || html === this.lastHtml) return;
      this.lastHtml = html;
      e.chain().setMeta('addToHistory', false).setContent(upgradeQuillHtml(html), { emitUpdate: false }).run();
    });

    // Move focus into the address field when the prompt opens.
    effect(() => {
      if (this.urlPrompt()) queueMicrotask(() => this.urlInput()?.nativeElement.focus());
    });
  }

  /**
   * A toolbar button pressed with the mouse would take focus from the editor, and Tiptap gives
   * it back a frame later, so keys typed in between were lost. Cancelling the mouse-down keeps
   * focus (and the selection) in the editor. Selects, and the buttons that open a color menu
   * (the menu opens while its button has focus), still take focus.
   */
  protected keepEditorFocus(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('button');
    if (button && !button.hasAttribute('data-rte-menu')) event.preventDefault();
  }

  protected colorLabel(kind: 'color' | 'background'): string {
    return kind === 'color' ? 'Text color' : 'Highlight color';
  }

  protected colorValue(kind: 'color' | 'background'): string | null {
    return kind === 'color' ? this.format().color : this.format().background;
  }

  // ---- toolbar actions -------------------------------------------------------------------

  // One-step commands the template passes to run().
  protected readonly toggleBold = (c: ChainedCommands): ChainedCommands => c.toggleBold();
  protected readonly toggleItalic = (c: ChainedCommands): ChainedCommands => c.toggleItalic();
  protected readonly toggleUnderline = (c: ChainedCommands): ChainedCommands => c.toggleUnderline();
  protected readonly toggleStrike = (c: ChainedCommands): ChainedCommands => c.toggleStrike();
  protected readonly toggleBlockquote = (c: ChainedCommands): ChainedCommands => c.toggleBlockquote();
  protected readonly toggleCodeBlock = (c: ChainedCommands): ChainedCommands => c.toggleCodeBlock();
  protected readonly toggleOrderedList = (c: ChainedCommands): ChainedCommands => c.toggleOrderedList();
  protected readonly toggleBulletList = (c: ChainedCommands): ChainedCommands => c.toggleBulletList();
  protected readonly toggleSubscript = (c: ChainedCommands): ChainedCommands => c.toggleSubscript();
  protected readonly toggleSuperscript = (c: ChainedCommands): ChainedCommands => c.toggleSuperscript();
  protected readonly indent = (c: ChainedCommands): ChainedCommands => c.indent();
  protected readonly outdent = (c: ChainedCommands): ChainedCommands => c.outdent();
  protected readonly addRow = (c: ChainedCommands): ChainedCommands => c.addRowAfter();
  protected readonly addColumn = (c: ChainedCommands): ChainedCommands => c.addColumnAfter();
  protected readonly deleteRow = (c: ChainedCommands): ChainedCommands => c.deleteRow();
  protected readonly deleteColumn = (c: ChainedCommands): ChainedCommands => c.deleteColumn();
  protected readonly deleteTable = (c: ChainedCommands): ChainedCommands => c.deleteTable();

  protected run(command: (chain: ChainedCommands) => ChainedCommands): void {
    const e = this.editor();
    if (e) command(e.chain().focus()).run();
  }

  protected undo(): void {
    this.run((c) => c.undo());
  }

  protected redo(): void {
    this.run((c) => c.redo());
  }

  protected setHeading(raw: string): void {
    const level = Number(raw);
    this.run((c) => (isHeadingLevel(level) ? c.setHeading({ level }) : c.setParagraph()));
  }

  protected toggleHeading(level: HeadingLevel): void {
    this.run((c) => c.toggleHeading({ level }));
  }

  protected setFont(choice: string): void {
    const family = isKeyOf(FONT_FAMILIES, choice) ? FONT_FAMILIES[choice] : null;
    this.run((c) => (family ? c.setFontFamily(family) : c.unsetFontFamily()));
  }

  protected setSize(choice: string): void {
    const size = isKeyOf(FONT_SIZES, choice) ? FONT_SIZES[choice] : null;
    this.run((c) => (size ? c.setFontSize(size) : c.unsetFontSize()));
  }

  protected setAlign(align: string): void {
    this.run((c) =>
      align === 'center' || align === 'right' || align === 'justify' ? c.setTextAlign(align) : c.unsetTextAlign(),
    );
  }

  protected setColor(color: string | null): void {
    this.run((c) => (color ? c.setColor(color) : c.unsetColor()));
  }

  protected setBackground(color: string | null): void {
    this.run((c) => (color ? c.setBackgroundColor(color) : c.unsetBackgroundColor()));
  }

  /** Right-to-left, as Quill's button did it: also aligns right, and switching off removes that alignment. */
  protected toggleRtl(): void {
    const { rtl, align } = this.format();
    this.run((c) => {
      if (rtl) return align === 'right' ? c.setBlockDirection(null).unsetTextAlign() : c.setBlockDirection(null);
      return align === 'left' ? c.setBlockDirection('rtl').setTextAlign('right') : c.setBlockDirection('rtl');
    });
  }

  /** Removes every format from the selection: marks, headings/lists/quotes, alignment, indent and direction. */
  protected clearFormatting(): void {
    this.run((c) => c.unsetAllMarks().clearNodes().unsetTextAlign().unsetIndent().setBlockDirection(null));
  }

  protected insertTable(): void {
    this.run((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: false }));
  }

  protected openLinkPrompt(): void {
    const e = this.editor();
    if (!e) return;
    const href: unknown = e.getAttributes('link')['href'];
    this.urlPrompt.set({ kind: 'link', value: typeof href === 'string' ? href : '', error: null });
  }

  protected openVideoPrompt(): void {
    this.urlPrompt.set({ kind: 'video', value: '', error: null });
  }

  protected onUrlInput(value: string): void {
    this.urlPrompt.update((p) => (p ? { ...p, value, error: null } : p));
  }

  protected onUrlKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.saveUrl();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.closeUrlPrompt();
    }
  }

  protected saveUrl(): void {
    const prompt = this.urlPrompt();
    const e = this.editor();
    if (!prompt || !e) return;
    if (prompt.kind === 'video') {
      const src = videoEmbedUrl(prompt.value);
      if (!src) {
        this.urlPrompt.set({ ...prompt, error: VIDEO_ERROR });
        return;
      }
      this.run((c) => c.setVideo(src));
    } else {
      const href = normalizeLinkUrl(prompt.value);
      if (!href) {
        this.urlPrompt.set({ ...prompt, error: LINK_ERROR });
        return;
      }
      const { empty } = e.state.selection;
      this.run((c) =>
        empty && !e.isActive('link')
          ? c.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] })
          : c.extendMarkRange('link').setLink({ href }),
      );
    }
    this.urlPrompt.set(null);
  }

  protected removeLink(): void {
    this.run((c) => c.extendMarkRange('link').unsetLink());
    this.urlPrompt.set(null);
  }

  protected closeUrlPrompt(): void {
    this.urlPrompt.set(null);
    this.editor()?.commands.focus();
  }

  protected chooseImage(): void {
    this.imageInput()?.nativeElement.click();
  }

  protected async onImageChosen(event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const files = Array.from(target.files ?? []);
    target.value = '';
    await this.insertImages(files);
  }

  // ---- editor setup ----------------------------------------------------------------------

  private createEditor(): void {
    const initial = this.value() ?? '';
    this.lastHtml = initial;
    const editor = new Editor({
      element: this.content().nativeElement,
      content: upgradeQuillHtml(initial),
      extensions: [
        StarterKit.configure({
          // No automatic empty paragraph after a final heading, list or table: Quill added none,
          // and it would add a blank line to every sent email and saved description.
          trailingNode: false,
          undoRedo: { depth: UNDO_DEPTH, newGroupDelay: UNDO_GROUP_DELAY_MS },
          link: {
            openOnClick: false,
            autolink: true,
            defaultProtocol: 'https',
            protocols: [...LINK_PROTOCOLS],
            isAllowedUri: (url) => normalizeLinkUrl(url) !== null,
          },
        }),
        TextStyleKit.configure({ lineHeight: false }),
        TextAlign.configure({ types: ['heading', 'paragraph'] }),
        Subscript,
        Superscript,
        Image.configure({ inline: true, allowBase64: true }),
        TableKit.configure({ table: { resizable: false } }),
        Video,
        BlockFormat,
        Placeholder.configure({ placeholder: () => this.placeholder() }),
      ],
      editorProps: {
        attributes: { 'aria-label': this.label(), 'aria-multiline': 'true', role: 'textbox' },
        handleKeyDown: (_view: EditorView, event: KeyboardEvent) => {
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
            // Inside the editor Ctrl/Cmd+K adds a link; it must not also reach the app's
            // window-level Ctrl/Cmd+K (search).
            event.preventDefault();
            event.stopPropagation();
            this.openLinkPrompt();
            return true;
          }
          return false;
        },
        handlePaste: (_view: EditorView, event: ClipboardEvent) =>
          !hasContentBesidesOneImage(event.clipboardData?.getData('text/html') ?? '') &&
          this.takeImageFiles(Array.from(event.clipboardData?.files ?? [])),
        handleDrop: (_view: EditorView, event: DragEvent) =>
          this.takeImageFiles(Array.from(event.dataTransfer?.files ?? [])),
      },
      onTransaction: () => this.revision.update((n) => n + 1),
      onUpdate: ({ editor: e }) => {
        const html = e.isEmpty ? '' : e.getHTML();
        this.lastHtml = html;
        this.valueChange.emit(html);
      },
    });
    this.editor.set(editor);
  }

  /** Inserts dropped or pasted image files inline (as Quill did). Returns true when it handled the event. */
  private takeImageFiles(files: File[]): boolean {
    const images = files.filter(isInlineImageFile);
    if (images.length === 0) return false;
    void this.insertImages(images);
    return true;
  }

  private async insertImages(files: File[]): Promise<void> {
    for (const file of files.filter(isInlineImageFile)) {
      try {
        const src = await readAsDataUrl(file);
        this.run((c) => c.setImage({ src, alt: file.name }));
      } catch {
        // An unreadable file is skipped; the other files are still inserted.
      }
    }
  }

  private readFormat(e: Editor): FormatState {
    const style = e.getAttributes('textStyle');
    const heading: unknown = e.getAttributes('heading')['level'];
    // The first paragraph/heading in the selection. A select-all's parent is the document itself.
    const { from, to } = e.state.selection;
    let blockDir: unknown = null;
    let found = false;
    e.state.doc.nodesBetween(from, to, (node) => {
      if (found) return false;
      if (!node.isTextblock) return true;
      blockDir = node.attrs['dir'];
      found = true;
      return false;
    });
    const align = (['center', 'right', 'justify'] as const).find((a) => e.isActive({ textAlign: a })) ?? 'left';
    return {
      align,
      background: typeof style['backgroundColor'] === 'string' ? style['backgroundColor'] : null,
      blockquote: e.isActive('blockquote'),
      bold: e.isActive('bold'),
      bulletList: e.isActive('bulletList'),
      codeBlock: e.isActive('codeBlock'),
      color: typeof style['color'] === 'string' ? style['color'] : null,
      font: keyForValue(FONT_FAMILIES, style['fontFamily']),
      heading: e.isActive('heading') && isHeadingLevel(heading) ? heading : 0,
      inTable: e.isActive('table'),
      italic: e.isActive('italic'),
      link: e.isActive('link'),
      orderedList: e.isActive('orderedList'),
      rtl: blockDir === 'rtl',
      size: keyForValue(FONT_SIZES, style['fontSize']),
      strike: e.isActive('strike'),
      subscript: e.isActive('subscript'),
      superscript: e.isActive('superscript'),
      underline: e.isActive('underline'),
    };
  }
}
