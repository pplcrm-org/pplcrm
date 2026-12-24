import { Extension, Node, mergeAttributes } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';

import { isAllowedVideoEmbed } from '../../pipes/sanitize-html.pipe';

/**
 * Font, size and indent values. They are the values the Quill editor used for the same choices,
 * so text keeps its look; they are written as inline styles so the look survives outside the
 * editor (in a sent email, on a saved task description).
 */
export const FONT_FAMILIES = {
  serif: 'Georgia, "Times New Roman", serif',
  monospace: 'Monaco, "Courier New", monospace',
} as const;
export type FontChoice = keyof typeof FONT_FAMILIES;

export const FONT_SIZES = { small: '0.75em', large: '1.5em', huge: '2.5em' } as const;
export type SizeChoice = keyof typeof FONT_SIZES;

/** Quill indented a block by 3em per level and allowed eight levels. */
export const INDENT_STEP_EM = 3;
export const MAX_INDENT = 8;

/** The block types that can be indented and given a right-to-left direction. */
const BLOCK_TYPES = ['paragraph', 'heading', 'codeBlock'];

/** Link schemes a user may enter. The same list Quill accepted. */
export const LINK_PROTOCOLS = ['http', 'https', 'mailto', 'tel', 'sms'] as const;

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockFormat: {
      /** Inside a list: nest the item one level deeper. Elsewhere: indent the block one level. */
      indent: () => ReturnType;
      /** Inside a list: move the item up one level. Elsewhere: remove one level of indent. */
      outdent: () => ReturnType;
      /** Removes every level of indent from the selected blocks. */
      unsetIndent: () => ReturnType;
      /** Sets (or, with null, removes) the writing direction of the selected blocks. */
      setBlockDirection: (direction: 'rtl' | null) => ReturnType;
    };
    video: {
      /** Inserts an embedded video player for an embed address. */
      setVideo: (src: string) => ReturnType;
    };
  }
}

/** Reads an indent level from a `padding-left` written in em, as this editor writes it. */
function indentFromElement(element: HTMLElement): number {
  const match = /^([\d.]+)em$/.exec(element.style.paddingLeft.trim());
  if (!match) return 0;
  const level = Math.round(Number(match[1]) / INDENT_STEP_EM);
  return Math.min(MAX_INDENT, Math.max(0, level));
}

/** Sets one attribute on every block of BLOCK_TYPES in the selection. Returns true when one changed. */
function updateBlocks(
  state: EditorState,
  tr: Transaction,
  dispatch: unknown,
  next: (attrs: Record<string, unknown>) => Record<string, unknown> | null,
): boolean {
  const { from, to } = state.selection;
  let changed = false;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!BLOCK_TYPES.includes(node.type.name)) return true;
    const attrs = next(node.attrs);
    if (attrs) {
      changed = true;
      if (dispatch) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs });
    }
    return false;
  });
  return changed;
}

function shiftIndent(attrs: Record<string, unknown>, delta: number): Record<string, unknown> | null {
  const current = typeof attrs['indent'] === 'number' ? attrs['indent'] : 0;
  const level = Math.min(MAX_INDENT, Math.max(0, current + delta));
  return level === current ? null : { indent: level };
}

/** Indent and right-to-left direction for paragraphs, headings and code blocks. */
export const BlockFormat = Extension.create({
  name: 'blockFormat',

  addGlobalAttributes() {
    return [
      {
        types: BLOCK_TYPES,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element: HTMLElement) => indentFromElement(element),
            renderHTML: (attributes: Record<string, unknown>) => {
              const level = attributes['indent'];
              return typeof level === 'number' && level > 0
                ? { style: `padding-left: ${level * INDENT_STEP_EM}em` }
                : {};
            },
          },
          dir: {
            default: null,
            parseHTML: (element: HTMLElement) => (element.getAttribute('dir') === 'rtl' ? 'rtl' : null),
            renderHTML: (attributes: Record<string, unknown>) => (attributes['dir'] === 'rtl' ? { dir: 'rtl' } : {}),
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      indent:
        () =>
        ({ editor, commands, state, tr, dispatch }) => {
          if (editor.isActive('listItem')) return commands.sinkListItem('listItem');
          return updateBlocks(state, tr, dispatch, (attrs) => shiftIndent(attrs, 1));
        },
      outdent:
        () =>
        ({ editor, commands, state, tr, dispatch }) => {
          if (editor.isActive('listItem')) return commands.liftListItem('listItem');
          return updateBlocks(state, tr, dispatch, (attrs) => shiftIndent(attrs, -1));
        },
      unsetIndent:
        () =>
        ({ state, tr, dispatch }) =>
          updateBlocks(state, tr, dispatch, (attrs) => (attrs['indent'] ? { indent: 0 } : null)),
      setBlockDirection:
        (direction) =>
        ({ state, tr, dispatch }) =>
          updateBlocks(state, tr, dispatch, (attrs) => (attrs['dir'] === direction ? null : { dir: direction })),
    };
  },
});

/**
 * An embedded video player (an iframe), as Quill's video button made. Only the players that
 * SanitizeHtmlPipe keeps are read from pasted or saved HTML; any other would disappear after saving.
 */
export const Video = Node.create({
  name: 'video',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return { src: { default: null } };
  },

  parseHTML() {
    return [
      {
        tag: 'iframe[src]',
        getAttrs: (element: HTMLElement) => {
          const src = element.getAttribute('src');
          return isAllowedVideoEmbed(src) ? { src } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'iframe',
      mergeAttributes({ class: 'pc-video', frameborder: '0', allowfullscreen: 'true' }, HTMLAttributes),
    ];
  },

  addCommands() {
    return {
      setVideo:
        (src) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { src } }),
    };
  },
});

/**
 * Turns what the user typed into a link address, or null when it is not one they may use.
 * An address with no scheme ("example.org") becomes https; only LINK_PROTOCOLS are allowed,
 * so `javascript:` and `data:` addresses are refused.
 */
export function normalizeLinkUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  if (!scheme) return value.includes(' ') ? null : `https://${value}`;
  return (LINK_PROTOCOLS as readonly string[]).includes(scheme) ? value : null;
}

/**
 * Turns the address of a YouTube or Vimeo video into that site's player address. A player address is
 * used as given. Returns null for anything else: SanitizeHtmlPipe removes every other player when the
 * text is shown, so the video would disappear after saving.
 */
export function videoEmbedUrl(raw: string): string | null {
  const value = raw.trim();
  const youtube =
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/watch.*[?&]v=([a-zA-Z0-9_-]+)/.exec(value) ??
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/(?:shorts|live)\/([a-zA-Z0-9_-]+)/.exec(value) ??
    /^(?:https?:\/\/)?(?:www\.)?youtu\.be\/([a-zA-Z0-9_-]+)/.exec(value);
  if (youtube) return `https://www.youtube.com/embed/${youtube[1]}?showinfo=0`;
  const vimeo = /^(?:https?:\/\/)?(?:www\.)?vimeo\.com\/(\d+)/.exec(value);
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}/`;
  const url = normalizeLinkUrl(value);
  return isAllowedVideoEmbed(url) ? url : null;
}
