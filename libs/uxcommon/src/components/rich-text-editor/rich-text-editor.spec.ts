import { Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { upgradeQuillHtml } from './legacy-quill-html';
import { RichTextEditor } from './rich-text-editor';
import { Video, normalizeLinkUrl, videoEmbedUrl } from './rich-text-extensions';

describe('upgradeQuillHtml', () => {
  it('returns HTML with no Quill class unchanged', () => {
    const html = '<p class="note">Hello <strong>there</strong></p>';
    expect(upgradeQuillHtml(html)).toBe(html);
  });

  it('turns Quill alignment, size, font, direction and indent classes into styles the editor reads', () => {
    const html =
      '<p class="ql-align-center ql-direction-rtl">a</p>' +
      '<p class="ql-indent-2">b</p>' +
      '<p><span class="ql-size-large ql-font-serif">c</span></p>';

    const doc = new DOMParser().parseFromString(upgradeQuillHtml(html), 'text/html');
    const [first, second] = Array.from(doc.querySelectorAll('p'));
    const span = doc.querySelector('span');

    expect(first?.style.textAlign).toBe('center');
    expect(first?.getAttribute('dir')).toBe('rtl');
    expect(second?.style.paddingLeft).toBe('6em');
    expect(span?.style.fontSize).toBe('1.5em');
    expect(span?.style.fontFamily).toContain('Georgia');
    expect(doc.querySelector('[class]')).toBeNull(); // the ql- classes are gone
  });

  it('keeps classes that are not Quill classes', () => {
    const doc = new DOMParser().parseFromString(upgradeQuillHtml('<p class="ql-align-right keep">x</p>'), 'text/html');
    expect(doc.querySelector('p')?.className).toBe('keep');
  });
});

describe('normalizeLinkUrl', () => {
  it.each([
    ['example.org', 'https://example.org'],
    ['  https://example.org/a?b=1 ', 'https://example.org/a?b=1'],
    ['http://example.org', 'http://example.org'],
    ['mailto:ada@example.org', 'mailto:ada@example.org'],
    ['tel:+15555550100', 'tel:+15555550100'],
    ['sms:+15555550100', 'sms:+15555550100'],
  ])('accepts %s', (raw, expected) => {
    expect(normalizeLinkUrl(raw)).toBe(expected);
  });

  it.each(['', '   ', 'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'two words'])(
    'refuses %s',
    (raw) => {
      expect(normalizeLinkUrl(raw)).toBeNull();
    },
  );
});

describe('videoEmbedUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abc_123', 'https://www.youtube.com/embed/abc_123?showinfo=0'],
    ['youtube.com/watch?feature=x&v=abc', 'https://www.youtube.com/embed/abc?showinfo=0'],
    ['https://youtu.be/abc', 'https://www.youtube.com/embed/abc?showinfo=0'],
    ['https://vimeo.com/12345', 'https://player.vimeo.com/video/12345/'],
    ['https://www.youtube.com/shorts/abc_123?feature=share', 'https://www.youtube.com/embed/abc_123?showinfo=0'],
    ['m.youtube.com/live/abc-123', 'https://www.youtube.com/embed/abc-123?showinfo=0'],
    ['https://www.youtube.com/embed/abc?start=30', 'https://www.youtube.com/embed/abc?start=30'],
  ])('turns %s into an embed address', (raw, expected) => {
    expect(videoEmbedUrl(raw)).toBe(expected);
  });

  // G4-7: sanitizeHtml removes every other player when the text is shown, so the video would be lost.
  it.each([
    'mailto:ada@example.org',
    'javascript:alert(1)',
    '',
    'https://example.org/embed/7',
    'https://www.loom.com/embed/0123456789abcdef',
    'https://www.youtube.com/@channel',
  ])('refuses %s', (raw) => {
    expect(videoEmbedUrl(raw)).toBeNull();
  });
});

describe('a video that is pasted or read from saved HTML', () => {
  const read = (src: string): string => {
    const editor = new Editor({
      extensions: [StarterKit, Video],
      content: `<p>a</p><iframe src="${src}"></iframe><p>b</p>`,
    });
    const html = editor.getHTML();
    editor.destroy();
    return html;
  };

  it('keeps a YouTube player', () => {
    expect(read('https://www.youtube.com/embed/abc')).toContain('src="https://www.youtube.com/embed/abc"');
  });

  it('leaves out a player that would disappear after saving', () => {
    expect(read('https://www.loom.com/embed/0123456789abcdef')).toBe('<p>a</p><p>b</p>');
  });
});

@Component({
  imports: [RichTextEditor],
  template: `<pc-rich-text-editor
    [toolbar]="toolbar()"
    placeholder="Write here"
    [value]="html()"
    (valueChange)="emitted.push($event)"
  ></pc-rich-text-editor>`,
})
class Host {
  public readonly html = signal('<p>Hello</p>');
  public readonly toolbar = signal<'email' | 'full'>('full');
  public readonly emitted: string[] = [];
}

describe('RichTextEditor', () => {
  let fixture: ComponentFixture<Host>;
  let host: HTMLElement;

  const content = (): HTMLElement => {
    const el = host.querySelector<HTMLElement>('.tiptap');
    if (!el) throw new Error('editor not mounted');
    return el;
  };
  const button = (label: string): HTMLButtonElement => {
    const el = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!el) throw new Error(`no ${label} button`);
    return el;
  };
  /** Tiptap puts the Editor on its editing element as `editor`. */
  const editor = (): Editor => {
    const el: unknown = content();
    if (el instanceof HTMLElement && 'editor' in el && el.editor instanceof Editor) return el.editor;
    throw new Error('no Tiptap editor on the editing element');
  };
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
  };

  beforeEach(async () => {
    TestBed.resetTestingModule();
    fixture = TestBed.createComponent(Host);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  });

  it('shows the initial HTML without reporting it as an edit', () => {
    expect(content().innerHTML).toContain('Hello');
    expect(fixture.componentInstance.emitted).toEqual([]);
  });

  it('replaces the content when the host sets new HTML, without reporting it as an edit', async () => {
    fixture.componentInstance.html.set('<p>Loaded <em>draft</em></p>');
    await settle();

    expect(content().querySelector('em')?.textContent).toBe('draft');
    expect(fixture.componentInstance.emitted).toEqual([]);
  });

  it('opens Quill-era HTML with its formatting', async () => {
    fixture.componentInstance.html.set('<p class="ql-align-center">Centered</p>');
    await settle();

    expect(content().querySelector('p')?.style.textAlign).toBe('center');
  });

  it('opens a stored Quill value with every format intact, and saves it back as inline styles', async () => {
    // What Quill 2's getSemanticHTML() stored (via ngx-quill) for a formatted task description.
    const stored =
      '<h2 class="ql-align-center">Door&nbsp;knock&nbsp;plan</h2>' +
      '<p class="ql-indent-1">Meet&nbsp;at&nbsp;<span class="ql-size-large ql-font-serif">9&nbsp;am</span>' +
      '&nbsp;<strong>sharp</strong>&nbsp;—&nbsp;<a href="https://example.org/map" rel="noopener noreferrer" target="_blank">map</a></p>' +
      '<ul><li>Bring&nbsp;<span style="color: rgb(230, 0, 0);">signs</span><ul><li>and&nbsp;flyers</li></ul></li></ul>' +
      '<p class="ql-direction-rtl ql-align-right">שלום</p>' +
      '<pre data-language="plain">\ncode line\n</pre>' +
      '<iframe class="ql-video" frameborder="0" allowfullscreen="true" src="https://www.youtube.com/embed/abc?showinfo=0"></iframe>';
    fixture.componentInstance.html.set(stored);
    await settle();

    const shown = content();
    expect(shown.querySelector('h2')?.style.textAlign).toBe('center');
    expect(shown.querySelector('p')?.style.paddingLeft).toBe('3em');
    const span = shown.querySelector('p span');
    expect(span instanceof HTMLElement ? span.style.fontSize : '').toBe('1.5em');
    expect(span instanceof HTMLElement ? span.style.fontFamily : '').toContain('Georgia');
    expect(shown.querySelector('a')?.getAttribute('href')).toBe('https://example.org/map');
    expect(shown.querySelector('ul ul li')?.textContent).toContain('flyers');
    expect(shown.querySelector('p[dir="rtl"]')?.textContent).toBe('שלום');
    expect(shown.querySelector('pre')?.textContent).toContain('code line');
    expect(shown.querySelector('iframe')?.getAttribute('src')).toContain('youtube.com/embed/abc');
    expect(shown.textContent).toContain('Door\u00a0knock\u00a0plan'); // Quill's &nbsp; spaces survive as text
    expect(fixture.componentInstance.emitted).toEqual([]); // opening it is not an edit

    // The first edit writes the whole value back with inline styles and no ql- classes.
    editor().commands.insertContentAt(1, 'X');
    await settle();
    const saved = fixture.componentInstance.emitted.at(-1) ?? '';
    expect(saved).not.toContain('ql-');
    expect(saved).toContain('text-align: center');
    expect(saved).toContain('padding-left: 3em');
    expect(saved).toContain('font-size: 1.5em');
    expect(saved).toContain('dir="rtl"');
    expect(saved).toContain('<iframe class="pc-video"');
  });

  it('reports a formatting change made with the toolbar as HTML', async () => {
    fixture.componentInstance.html.set('<p>Bold me</p>');
    await settle();
    editor().commands.selectAll();
    button('Bold').click();
    await settle();

    expect(fixture.componentInstance.emitted.at(-1)).toBe('<p><strong>Bold me</strong></p>');
  });

  it('writes alignment as an inline style, so it shows outside the editor', async () => {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Align"]');
    if (!select) throw new Error('no Align select');
    select.value = 'center';
    select.dispatchEvent(new Event('change'));
    await settle();

    expect(fixture.componentInstance.emitted.at(-1)).toContain('text-align: center');
  });

  it('reports an empty editor as an empty string', async () => {
    editor().commands.clearContent(true);
    await settle();

    expect(fixture.componentInstance.emitted.at(-1)).toBe('');
  });

  it('undoes a user edit but not a load from the host', async () => {
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, ' world');
    await settle();
    expect(content().textContent).toBe('Hello world');

    button('Bold').click(); // any toolbar use; then undo twice
    editor().commands.undo();
    editor().commands.undo();
    await settle();

    expect(content().textContent).toBe('Hello'); // the host's HTML stays; it was never an undo step
  });

  it('refuses a javascript: link and says what it accepts', async () => {
    button('Insert link').click();
    await settle();
    const input = host.querySelector<HTMLInputElement>('#pc-rte-url');
    if (!input) throw new Error('no link address field');
    input.value = 'javascript:alert(1)';
    input.dispatchEvent(new Event('input'));
    await settle();
    Array.from(host.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Save')
      ?.click();
    await settle();

    expect(host.querySelector('#pc-rte-url-error')?.textContent).toContain('web address');
    expect(content().querySelector('a')).toBeNull();
  });

  it('shows the compose controls in the email toolbar, including the host slot position', async () => {
    fixture.componentInstance.toolbar.set('email');
    await settle();

    for (const label of ['Undo', 'Redo', 'Font', 'Size', 'Bold', 'Quote', 'Text color', 'Align', 'Insert image']) {
      expect(host.querySelector(`[aria-label="${label}"]`), label).not.toBeNull();
    }
    expect(host.querySelector('[aria-label="Insert video"]')).toBeNull();
  });

  it('shows every control in the full toolbar', () => {
    for (const label of [
      'Bold',
      'Italic',
      'Underline',
      'Strikethrough',
      'Quote',
      'Code block',
      'Heading 1',
      'Heading 2',
      'Numbered list',
      'Bulleted list',
      'Subscript',
      'Superscript',
      'Decrease indent',
      'Increase indent',
      'Right-to-left text',
      'Size',
      'Paragraph style',
      'Text color',
      'Highlight color',
      'Font',
      'Align',
      'Clear formatting',
      'Insert link',
      'Insert image',
      'Insert video',
      'Insert table',
    ]) {
      expect(host.querySelector(`[aria-label="${label}"]`), label).not.toBeNull();
    }
  });
});

/**
 * Every toolbar control, pressed once, and the HTML it produces. This is the list of formats the
 * Quill toolbars offered, so a missing or broken replacement shows up here.
 */
describe('RichTextEditor toolbar controls', () => {
  let fixture: ComponentFixture<Host>;
  let host: HTMLElement;

  const content = (): HTMLElement => {
    const el = host.querySelector<HTMLElement>('.tiptap');
    if (!el) throw new Error('editor not mounted');
    return el;
  };
  const editor = (): Editor => {
    const el: unknown = content();
    if (el instanceof HTMLElement && 'editor' in el && el.editor instanceof Editor) return el.editor;
    throw new Error('no Tiptap editor on the editing element');
  };
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const press = async (label: string): Promise<void> => {
    const el = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!el) throw new Error(`no ${label} button`);
    el.click();
    await settle();
  };
  const choose = async (label: string, value: string): Promise<void> => {
    const el = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
    if (!el) throw new Error(`no ${label} select`);
    el.value = value;
    el.dispatchEvent(new Event('change'));
    await settle();
  };
  const buttonByText = (text: string): HTMLButtonElement => {
    const el = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
    if (!el) throw new Error(`no "${text}" button`);
    return el;
  };
  const typeUrl = async (value: string): Promise<void> => {
    const input = host.querySelector<HTMLInputElement>('#pc-rte-url');
    if (!input) throw new Error('no address field');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const html = (): string => fixture.componentInstance.emitted.at(-1) ?? '';
  /** Loads `start` and selects all of it, ready for one toolbar press. */
  const load = async (start: string): Promise<void> => {
    fixture.componentInstance.html.set(start);
    await settle();
    editor().commands.selectAll();
  };

  beforeEach(async () => {
    TestBed.resetTestingModule();
    fixture = TestBed.createComponent(Host);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  });

  it.each([
    ['Bold', '<strong>'],
    ['Italic', '<em>'],
    ['Underline', '<u>'],
    ['Strikethrough', '<s>'],
    ['Subscript', '<sub>'],
    ['Superscript', '<sup>'],
    ['Quote', '<blockquote>'],
    ['Code block', '<pre>'],
    ['Heading 1', '<h1>'],
    ['Heading 2', '<h2>'],
    ['Numbered list', '<ol>'],
    ['Bulleted list', '<ul>'],
  ])('%s produces %s', async (label, tag) => {
    await load('<p>Text</p>');
    await press(label);
    expect(html()).toContain(tag);
  });

  it.each([
    ['Font', 'serif', 'font-family: Georgia'],
    ['Font', 'monospace', 'font-family: Monaco'],
    ['Size', 'small', 'font-size: 0.75em'],
    ['Size', 'large', 'font-size: 1.5em'],
    ['Size', 'huge', 'font-size: 2.5em'],
    ['Paragraph style', '3', '<h3>'],
    ['Align', 'right', 'text-align: right'],
    ['Align', 'justify', 'text-align: justify'],
  ])('%s → %s writes %s', async (label, value, expected) => {
    await load('<p>Text</p>');
    await choose(label, value);
    expect(html()).toContain(expected);
  });

  it('resets font, size, heading and alignment back to the defaults', async () => {
    await load(
      '<h2 style="text-align: center"><span style="font-family: Georgia, &quot;Times New Roman&quot;, serif; font-size: 1.5em">Text</span></h2>',
    );
    await choose('Font', '');
    await choose('Size', '');
    await choose('Paragraph style', '0');
    await choose('Align', 'left');
    expect(html()).toBe('<p>Text</p>');
  });

  it('applies and removes a text color and a highlight color', async () => {
    await load('<p>Text</p>');
    (host.querySelector('[aria-label="Text color #e60000"]') as HTMLButtonElement | null)?.click();
    await settle();
    expect(html()).toMatch(/[^-]color: (#e60000|rgb\(230, 0, 0\))/); // jsdom writes colors as rgb()
    editor().commands.selectAll();
    (host.querySelector('[aria-label="Highlight color #ffff00"]') as HTMLButtonElement | null)?.click();
    await settle();
    expect(html()).toMatch(/background-color: (#ffff00|rgb\(255, 255, 0\))/);

    editor().commands.selectAll();
    buttonByText('Default color').click();
    editor().commands.selectAll();
    buttonByText('No highlight').click();
    await settle();
    expect(html()).toBe('<p>Text</p>');
  });

  it('indents and outdents a paragraph, and nests and un-nests a list item', async () => {
    await load('<p>Text</p>');
    await press('Increase indent');
    await press('Increase indent');
    expect(html()).toContain('padding-left: 6em');
    await press('Decrease indent');
    expect(html()).toContain('padding-left: 3em');

    await load('<ul><li><p>one</p></li><li><p>two</p></li></ul>');
    editor().commands.setTextSelection(editor().state.doc.content.size - 3);
    await press('Increase indent');
    expect(html()).toBe('<ul><li><p>one</p><ul><li><p>two</p></li></ul></li></ul>');
    await press('Decrease indent');
    expect(html()).toBe('<ul><li><p>one</p></li><li><p>two</p></li></ul>');
  });

  it('switches a paragraph to right-to-left (aligned right) and back', async () => {
    await load('<p>Text</p>');
    await press('Right-to-left text');
    expect(html()).toContain('dir="rtl"');
    expect(html()).toContain('text-align: right');
    await press('Right-to-left text');
    expect(html()).toBe('<p>Text</p>');
  });

  it('clears every format from the selection', async () => {
    await load('<h1 style="text-align: center; padding-left: 3em" dir="rtl"><strong><em>Text</em></strong></h1>');
    await press('Clear formatting');
    expect(html()).toBe('<p>Text</p>');
  });

  it('adds a link to selected text, edits it, and removes it', async () => {
    await load('<p>Text</p>');
    await press('Insert link');
    await typeUrl('example.org');
    buttonByText('Save').click();
    await settle();
    expect(html()).toContain('href="https://example.org"');

    editor().commands.setTextSelection(2);
    await press('Insert link');
    const field = host.querySelector<HTMLInputElement>('#pc-rte-url');
    expect(field?.value).toBe('https://example.org'); // opens with the current address
    buttonByText('Remove link').click();
    await settle();
    expect(html()).toBe('<p>Text</p>');
  });

  it('inserts the address as linked text when nothing is selected, and Enter saves', async () => {
    await load('<p></p>');
    editor().commands.setTextSelection(1);
    await press('Insert link');
    await typeUrl('mailto:ada@example.org');
    host.querySelector('#pc-rte-url')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(html()).toContain('<a ');
    expect(html()).toContain('>mailto:ada@example.org</a>');
  });

  it('closes the address field with Escape or Cancel without changing anything', async () => {
    await load('<p>Text</p>');
    await press('Insert link');
    host.querySelector('#pc-rte-url')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(host.querySelector('#pc-rte-url')).toBeNull();
    await press('Insert video');
    buttonByText('Cancel').click();
    await settle();
    expect(host.querySelector('#pc-rte-url')).toBeNull();
    expect(fixture.componentInstance.emitted).toEqual([]);
  });

  it('opens the link field with Ctrl+K, and the key does not reach the app’s own Ctrl+K', async () => {
    await load('<p>Text</p>');
    let reachedWindow = false;
    const onWindow = (): void => {
      reachedWindow = true;
    };
    window.addEventListener('keydown', onWindow);
    content().dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    window.removeEventListener('keydown', onWindow);
    await settle();
    expect(host.querySelector('#pc-rte-url')).not.toBeNull();
    expect(reachedWindow).toBe(false);
  });

  it('embeds a YouTube video from its page address, and refuses an address that is not a web address', async () => {
    await load('<p>Text</p>');
    await press('Insert video');
    await typeUrl('mailto:ada@example.org');
    buttonByText('Save').click();
    await settle();
    expect(host.querySelector('#pc-rte-url-error')?.textContent).toContain('YouTube');

    await typeUrl('https://www.youtube.com/watch?v=abc');
    buttonByText('Save').click();
    await settle();
    expect(html()).toContain('<iframe class="pc-video"');
    expect(html()).toContain('src="https://www.youtube.com/embed/abc?showinfo=0"');
  });

  it('inserts a table, then adds and deletes rows and columns, then deletes it', async () => {
    await load('<p>Text</p>');
    editor().commands.setTextSelection(1);
    await press('Insert table');
    expect(content().querySelectorAll('tr')).toHaveLength(3);
    await press('Add row below');
    expect(content().querySelectorAll('tr')).toHaveLength(4);
    await press('Add column right');
    expect(content().querySelector('tr')?.children).toHaveLength(4);
    await press('Delete column');
    expect(content().querySelector('tr')?.children).toHaveLength(3);
    await press('Delete row');
    expect(content().querySelectorAll('tr')).toHaveLength(3);
    await press('Delete table');
    expect(content().querySelector('table')).toBeNull();
  });

  it('inserts a chosen image inline as a data address', async () => {
    await load('<p>Text</p>');
    const input = host.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('no image file input');
    const clicked = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    await press('Insert image');
    expect(clicked).toHaveBeenCalled();

    const file = new File([new Uint8Array([137, 80, 78, 71])], 'logo.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(html()).toContain('<img src="data:image/png;base64,'));
    expect(html()).toContain('alt="logo.png"');
  });

  it('inserts a pasted image, and leaves a pasted non-image file to the browser', () => {
    const view = editor().view;
    const pasted = (files: File[]): boolean => {
      const event = new Event('paste');
      Object.defineProperty(event, 'clipboardData', { value: { files, getData: (): string => '' } });
      return view.someProp('handlePaste', (f) => f(view, event as ClipboardEvent, view.state.doc.slice(0))) ?? false;
    };
    expect(pasted([new File(['x'], 'notes.txt', { type: 'text/plain' })])).toBe(false);
    expect(pasted([new File(['x'], 'a.jpg', { type: 'image/jpeg' })])).toBe(true);
  });

  // shared2-1: a program such as Excel puts a picture of the copied cells beside their HTML. The
  // picture was inserted and the text was lost.
  it.each([
    ['cells with a picture of them', { 'text/html': '<table><tr><td>Ada</td></tr></table>' }, false],
    ['an empty table with a picture of it', { 'text/html': '<table><tr><td></td></tr></table>' }, false],
    ['text beside an image', { 'text/html': '<p>Hi <img src="x"></p>' }, false],
    ['one image copied in a browser', { 'text/html': '<meta charset="utf-8"><img src="x">' }, true],
    [
      'one image wrapped in clipboard comments',
      { 'text/html': '<!--StartFragment--><img src="x"><!--EndFragment-->' },
      true,
    ],
    ['one image copied in a word processor', { 'text/html': '<p><span><img src="file:///x"></span></p>' }, true],
    ['an image file with its name as plain text', { 'text/plain': 'photo.png' }, true],
  ])(
    'pastes %s: takes the picture only when it is the whole content',
    (_label, data: Record<string, string>, taken) => {
      const view = editor().view;
      const event = new Event('paste');
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [new File(['x'], 'image.png', { type: 'image/png' })],
          getData: (type: string): string => data[type] ?? '',
        },
      });
      expect(
        view.someProp('handlePaste', (f) => f(view, event as ClipboardEvent, view.state.doc.slice(0))) ?? false,
      ).toBe(taken);
    },
  );

  it('undo and redo buttons in the email toolbar step through edits', async () => {
    fixture.componentInstance.toolbar.set('email');
    await load('<p>Text</p>');
    await press('Bold');
    expect(html()).toContain('<strong>');
    await press('Undo');
    expect(html()).toBe('<p>Text</p>');
    await press('Redo');
    expect(html()).toContain('<strong>');
  });

  it('marks the pressed state of active formats', async () => {
    await load('<p><strong>Text</strong></p>');
    editor().commands.setTextSelection(2);
    await settle();
    expect(host.querySelector('button[aria-label="Bold"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('button[aria-label="Italic"]')?.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('RichTextEditor focus', () => {
  it('keeps focus in the editor when a toolbar button is pressed, also one that opens or belongs to a color menu', async () => {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const mousedown = (el: Element | null): boolean => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      // Press on the button's inner content when it has some, as a real click would.
      const target = el?.querySelector('*') ?? el;
      target?.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(mousedown(host.querySelector('button[aria-label="Insert link"]'))).toBe(true);
    expect(mousedown(host.querySelector('button[aria-label="Text color"]'))).toBe(true);
    expect(mousedown(host.querySelector('button[aria-label="Text color #e60000"]'))).toBe(true);
    expect(mousedown(host.querySelector('select[aria-label="Font"]'))).toBe(false);
  });
});
