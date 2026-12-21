import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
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
import { Editor, Extension, type JSONContent } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { RemoveMarkStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Mark, Node as PmNode } from '@tiptap/pm/model';
import { Placeholder } from '@tiptap/extensions';
import StarterKit from '@tiptap/starter-kit';
import { Icon } from '@icons/icon';
import { RteGlyph } from '@uxcommon/components/rich-text-editor/rte-glyph';

import {
  legacyTextToParagraphHtml,
  mergeTokenRegex,
  normalizeNewsletterLinkUrl,
  sanitizeParagraphHtml,
} from '../newsletter-rich-text';

/** 'rich': a paragraph (bold, italic, links, line breaks). 'plain': a heading or button label. */
export type InlineTextMode = 'rich' | 'plain';

/** Where to put the caret when editing starts: at a screen point (a click), or at the end. */
export type CaretTarget = { x: number; y: number } | 'end';

/** The address row under the paragraph, while it is open. */
interface LinkRow {
  value: string;
  error: string | null;
}

const LINK_ERROR =
  'Enter a web address (example.org), an email address, or a phone link (tel:…). Addresses cannot contain spaces.';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

/** One merge token's place in a text block: document positions and the marks of each character. */
interface TokenRange {
  from: number;
  to: number;
  marks: (readonly Mark[])[];
}

/** Finds every merge token in every text block, with the marks on each of its characters. */
function findTokens(doc: PmNode): TokenRange[] {
  const ranges: TokenRange[] = [];
  doc.descendants((block, blockPos) => {
    if (!block.isTextblock) return true;
    let text = '';
    const positions: number[] = [];
    const marks: (readonly Mark[])[] = [];
    block.forEach((child, offset) => {
      const start = blockPos + 1 + offset;
      if (child.isText) {
        const value = child.text ?? '';
        for (let i = 0; i < value.length; i++) {
          positions.push(start + i);
          marks.push(child.marks);
        }
        text += value;
      } else {
        // A line break or other inline node: never part of a token.
        positions.push(start);
        marks.push([]);
        text += '\n';
      }
    });
    for (const match of text.matchAll(mergeTokenRegex())) {
      const index = match.index ?? 0;
      const end = index + match[0].length;
      const from = positions[index];
      const last = positions[end - 1];
      if (from === undefined || last === undefined) continue;
      ranges.push({ from, to: last + 1, marks: marks.slice(index, end) });
    }
    return false;
  });
  return ranges;
}

/** Every distinct mark on any character of the token. A later link replaces an earlier one. */
function unionOf(range: TokenRange): Mark[] {
  let set: readonly Mark[] = [];
  for (const marks of range.marks) for (const mark of marks) set = mark.addToSet(set);
  return [...set];
}

/** The marks every character of the token has. */
function intersectionOf(range: TokenRange): Mark[] {
  const [first = [], ...rest] = range.marks;
  return first.filter((mark) => rest.every((marks) => mark.isInSet(marks)));
}

/** True when every character of the token has the same marks as its first. */
function isUniform(range: TokenRange): boolean {
  const [first, ...rest] = range.marks;
  if (first === undefined) return true;
  return rest.every((m) => m.length === first.length && m.every((mark) => mark.isInSet(first)));
}

const MERGE_TOKEN_KEY = new PluginKey('pcMergeTokens');

/**
 * Keeps each merge token formatted as one piece and highlights it. Formatting only part of a token
 * (`{First<strong>Name}</strong>`) would split it across tags, the server would no longer recognise
 * it, and the recipient would see the braces. So after any change, a token whose characters differ
 * is made even again: removing formatting from part of a token removes it from all of it, and any
 * other change (bold on part of it, typing inside it) gives the whole token every format any part has.
 */
const MergeTokens = Extension.create({
  name: 'pcMergeTokens',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: MERGE_TOKEN_KEY,
        appendTransaction(transactions: readonly Transaction[], _old: EditorState, state: EditorState) {
          if (!transactions.some((t) => t.docChanged)) return null;
          const uneven = findTokens(state.doc).filter((r) => !isUniform(r));
          if (uneven.length === 0) return null;
          const removing = transactions.some((t) => t.steps.some((step) => step instanceof RemoveMarkStep));
          const tr = state.tr;
          for (const range of uneven) {
            const marks = removing ? intersectionOf(range) : unionOf(range);
            tr.removeMark(range.from, range.to);
            for (const mark of marks) tr.addMark(range.from, range.to, mark);
          }
          return tr;
        },
        props: {
          decorations(state: EditorState) {
            const decorations = findTokens(state.doc).map((r) =>
              Decoration.inline(r.from, r.to, { class: 'pc-merge-token' }),
            );
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

/**
 * The text of a heading, paragraph or button block, edited in place on the email. Paragraphs get a
 * small toolbar (bold, italic, link) while being edited; headings and button labels take plain text.
 *
 * `value` is the stored content (paragraph HTML, or plain text); `valueChange` emits it after each
 * edit, already in its stored form, so the host can store it as is. A `value` equal to the last one
 * emitted is not reloaded, so typing never moves the caret.
 */
@Component({
  selector: 'pc-inline-block-text',
  imports: [Icon, RteGlyph],
  templateUrl: './inline-block-text.html',
  styleUrl: './inline-block-text.css',
  // ProseMirror builds the editing area's DOM itself, outside Angular's templates, so the styles are
  // global and every selector is scoped under `.pc-inline-text`.
  encapsulation: ViewEncapsulation.None,
  host: { class: 'pc-inline-text block' },
})
export class InlineBlockText {
  public readonly mode = input.required<InlineTextMode>();
  public readonly value = input<string>('');
  /** Accessible name of the editing area, e.g. "Paragraph text". */
  public readonly label = input<string>('Text');
  public readonly placeholder = input<string>('');
  public readonly valueChange = output<string>();
  /** Escape was pressed (or Enter in a heading or button label): the host moves focus off the text. */
  public readonly done = output<void>();

  protected readonly modKey = MOD;
  protected readonly linkRow = signal<LinkRow | null>(null);
  protected readonly focused = signal(false);
  /** Bumped on every editor transaction so the toolbar re-reads the formatting at the caret. */
  private readonly revision = signal(0);
  private readonly editor = signal<Editor | null>(null);
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly linkInput = viewChild<ElementRef<HTMLInputElement>>('linkInput');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /** The last value loaded into, or emitted by, the editor. */
  private lastValue: string | undefined;
  /** A caret request that arrived before the editor existed. */
  private pendingCaret: CaretTarget | null = null;

  protected readonly isRich = computed(() => this.mode() === 'rich');
  protected readonly showToolbar = computed(() => this.isRich() && (this.focused() || this.linkRow() !== null));

  protected readonly active = computed(() => {
    this.revision();
    const e = this.editor();
    return {
      bold: e?.isActive('bold') ?? false,
      italic: e?.isActive('italic') ?? false,
      link: e?.isActive('link') ?? false,
    };
  });

  /** The address the link will use, shown under the field so the user sees what https:// adds. */
  protected readonly resolvedLink = computed(() => {
    const row = this.linkRow();
    return row ? normalizeNewsletterLinkUrl(row.value) : null;
  });

  constructor() {
    afterNextRender(() => this.createEditor());
    inject(DestroyRef).onDestroy(() => this.editor()?.destroy());

    effect(() => {
      const value = this.value() ?? '';
      const e = this.editor();
      if (!e || value === this.lastValue) return;
      this.lastValue = value;
      e.chain().setMeta('addToHistory', false).setContent(this.toDoc(value), { emitUpdate: false }).run();
    });
  }

  /** Puts the caret in the text: where the user clicked, or at the end. */
  public focusAt(target: CaretTarget): void {
    const e = this.editor();
    if (!e) {
      this.pendingCaret = target;
      return;
    }
    if (target !== 'end') {
      try {
        const hit = e.view.posAtCoords({ left: target.x, top: target.y });
        if (hit) {
          e.chain().focus().setTextSelection(hit.pos).run();
          return;
        }
      } catch {
        // No layout to measure (tests) or a point outside the text: fall through to the end.
      }
    }
    e.chain().focus('end').run();
  }

  /**
   * Inserts a merge token at the caret, replacing any selection. When the text is not being edited
   * the token goes at the end, the same as the side panel's chips always did.
   */
  public insertToken(token: string): void {
    const e = this.editor();
    if (!e) return;
    // `focused` (not `e.isFocused`): the chips cancel mousedown, so the text keeps its focus state.
    const chain = this.focused() ? e.chain().focus() : e.chain().focus('end');
    chain.insertContent({ type: 'text', text: token }).run();
  }

  // ---- toolbar ---------------------------------------------------------------------------

  /** Keeps focus (and the selection) in the text when a toolbar button is pressed with the mouse. */
  protected keepFocus(event: MouseEvent): void {
    event.preventDefault();
  }

  protected toggleBold(): void {
    this.editor()?.chain().focus().toggleBold().run();
  }

  protected toggleItalic(): void {
    this.editor()?.chain().focus().toggleItalic().run();
  }

  protected openLinkRow(): void {
    const e = this.editor();
    if (!e || !this.isRich()) return;
    const href: unknown = e.getAttributes('link')['href'];
    this.linkRow.set({ value: typeof href === 'string' ? href : '', error: null });
    // The address field exists only after the next render.
    afterNextRender(() => this.linkInput()?.nativeElement.focus(), { injector: this.injector });
  }

  protected setLinkValue(event: Event): void {
    const value = event.target instanceof HTMLInputElement ? event.target.value : '';
    this.linkRow.update((row) => (row ? { value, error: null } : row));
  }

  protected applyLink(): void {
    const row = this.linkRow();
    const e = this.editor();
    if (!row || !e) return;
    const href = normalizeNewsletterLinkUrl(row.value);
    if (href === null) {
      this.linkRow.set({ ...row, error: LINK_ERROR });
      return;
    }
    const { empty } = e.state.selection;
    if (empty && !e.isActive('link')) {
      // Nothing selected: the address itself becomes the linked text.
      e.chain()
        .focus()
        .insertContent({ type: 'text', text: row.value.trim(), marks: [{ type: 'link', attrs: { href } }] })
        .run();
    } else {
      e.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    this.linkRow.set(null);
  }

  protected removeLink(): void {
    this.editor()?.chain().focus().extendMarkRange('link').unsetLink().run();
    this.linkRow.set(null);
  }

  protected cancelLink(): void {
    this.linkRow.set(null);
    this.editor()?.commands.focus();
  }

  protected onLinkKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.applyLink();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancelLink();
    }
  }

  /** Focus left the editing area. Moving into this component's own toolbar or link row is not leaving. */
  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && this.host.nativeElement.contains(next)) return;
    this.focused.set(false);
    this.linkRow.set(null);
  }

  // ---- editor setup ----------------------------------------------------------------------

  /** The editor document for a stored value. */
  private toDoc(value: string): string | JSONContent {
    if (this.isRich()) return value;
    return { type: 'doc', content: [{ type: 'paragraph', content: value ? [{ type: 'text', text: value }] : [] }] };
  }

  /** The stored value of the editor's content. */
  private fromEditor(e: Editor): string {
    return this.isRich() ? sanitizeParagraphHtml(e.getHTML()) : e.getText({ blockSeparator: ' ' });
  }

  private createEditor(): void {
    const rich = this.isRich();
    const initial = this.value() ?? '';
    this.lastValue = initial;

    const keys = Extension.create({
      name: 'pcInlineKeys',
      priority: 1000,
      addKeyboardShortcuts: () => ({
        // A paragraph takes a line break, like the text box it replaces; a heading or label is one line.
        Enter: ({ editor }) => {
          if (rich) return editor.commands.setHardBreak();
          this.done.emit();
          return true;
        },
        Escape: () => {
          this.done.emit();
          return true;
        },
      }),
    });

    const editor = new Editor({
      element: this.content().nativeElement,
      content: this.toDoc(initial),
      // Typed asterisks and underscores stay as typed: no markdown shortcuts.
      enableInputRules: false,
      enablePasteRules: false,
      extensions: [
        StarterKit.configure({
          blockquote: false,
          bulletList: false,
          code: false,
          codeBlock: false,
          dropcursor: false,
          gapcursor: false,
          heading: false,
          horizontalRule: false,
          listItem: false,
          listKeymap: false,
          orderedList: false,
          strike: false,
          underline: false,
          trailingNode: false,
          bold: rich ? {} : false,
          italic: rich ? {} : false,
          hardBreak: rich ? {} : false,
          link: rich
            ? {
                openOnClick: false,
                autolink: false,
                linkOnPaste: false,
                HTMLAttributes: { target: null, rel: null, class: null },
                isAllowedUri: (url) => normalizeNewsletterLinkUrl(url) !== null,
              }
            : false,
        }),
        Placeholder.configure({ placeholder: () => this.placeholder() }),
        MergeTokens,
        keys,
      ],
      editorProps: {
        attributes: {
          'aria-label': this.label(),
          'aria-multiline': rich ? 'true' : 'false',
          role: 'textbox',
          class: 'pc-inline-text-area',
        },
        handleKeyDown: (_view, event) => {
          if (rich && (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
            // Ctrl/Cmd+K adds a link here; it must not also reach the app's window-level Ctrl/Cmd+K (search).
            event.preventDefault();
            event.stopPropagation();
            this.openLinkRow();
            return true;
          }
          return false;
        },
        // Pasted HTML is reduced to the paragraph allow-list before the editor reads it.
        transformPastedHTML: (html) => (rich ? sanitizeParagraphHtml(html) : html),
        handlePaste: (_view, event) => {
          const data = event.clipboardData;
          if (!data) return false;
          const text = data.getData('text/plain');
          if (!rich) {
            // One line: pasted line breaks become spaces, and any formatting is dropped.
            editor.commands.insertContent({ type: 'text', text: text.replace(/\s*[\r\n]+\s*/g, ' ') });
            return true;
          }
          if (data.getData('text/html')) return false;
          if (!text) return false;
          editor.commands.insertContent(legacyTextToParagraphHtml(text));
          return true;
        },
      },
      onTransaction: () => this.revision.update((n) => n + 1),
      onFocus: () => this.focused.set(true),
      onUpdate: ({ editor: e }) => {
        const value = this.fromEditor(e);
        if (value === this.lastValue) return;
        this.lastValue = value;
        this.valueChange.emit(value);
      },
    });
    this.editor.set(editor);

    if (this.pendingCaret !== null) {
      const target = this.pendingCaret;
      this.pendingCaret = null;
      this.focusAt(target);
    }
  }
}
