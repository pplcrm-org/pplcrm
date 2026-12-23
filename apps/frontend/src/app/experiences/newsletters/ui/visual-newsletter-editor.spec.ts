import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Editor } from '@tiptap/core';
import { MERGE_FIELD_NAMES } from '@common';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { SettingsService } from '../../settings/services/settings-service';
import { NewsletterImageUploadService } from '../services/newsletter-image-upload.service';
import { VisualNewsletterEditorComponent } from './visual-newsletter-editor';
import { getTemplateBlocks, type EmailBlock } from './newsletter-templates';

describe('VisualNewsletterEditorComponent', () => {
  let component: VisualNewsletterEditorComponent;
  let fixture: ComponentFixture<VisualNewsletterEditorComponent>;
  const snapshotSignal = signal<Record<string, unknown>>({});
  const mockSettingsSvc = {
    snapshotSignal,
    load: vi.fn().mockResolvedValue({}),
  };
  const mockImageUploads = { upload: vi.fn() };
  const mockAlerts = { showError: vi.fn(), showSuccess: vi.fn() };

  async function createComponent(htmlContent = ''): Promise<void> {
    snapshotSignal.set({});
    await TestBed.configureTestingModule({
      imports: [VisualNewsletterEditorComponent],
      providers: [
        { provide: SettingsService, useValue: mockSettingsSvc },
        { provide: NewsletterImageUploadService, useValue: mockImageUploads },
        { provide: AlertService, useValue: mockAlerts },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VisualNewsletterEditorComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('htmlContent', htmlContent);
    fixture.detectChanges();
  }

  describe('ngOnInit', () => {
    it('should load the default welcome template without propagating changes when content is empty', async () => {
      await createComponent('');

      expect(component['blocks']()).toHaveLength(getTemplateBlocks('welcome').length);
      expect(component['activeTab']()).toBe('edit');
      // loadTemplate is called with triggerPropagate=false on init, so the
      // model outputs should remain untouched.
      expect(component.htmlContent()).toBe('');
    });

    it('should restore blocks embedded as JSON metadata in existing HTML', async () => {
      const blocks: EmailBlock[] = [
        { id: 'custom-1', type: 'heading', content: 'Restored', styles: { textAlign: 'left' } },
      ];
      const encoded = encodeURIComponent(JSON.stringify(blocks));
      const html = `<html><body>...<!-- PPLCRM_VISUAL_BLOCKS_DATA: ${encoded} --></body></html>`;

      await createComponent(html);

      expect(component['blocks']()).toEqual(blocks);
      expect(component['selectedBlockId']()).toBe('custom-1');
      expect(component['activeTab']()).toBe('edit');
    });

    it('should open an old plain-text paragraph with the same words and without writing the draft', async () => {
      const blocks: EmailBlock[] = [
        { id: 'old-1', type: 'text', content: 'Hi {FirstName|there},\n\nTom & Ann <3 our <b> tag' },
      ];
      const html = `<html><body><!-- PPLCRM_VISUAL_BLOCKS_DATA: ${encodeURIComponent(JSON.stringify(blocks))} --></body></html>`;

      await createComponent(html);
      fixture.detectChanges();
      await fixture.whenStable();

      const restored = component['blocks']()[0];
      expect(restored?.contentFormat).toBe('html');
      expect(restored?.content).toBe('Hi {FirstName|there},<br><br>Tom &amp; Ann &lt;3 our &lt;b&gt; tag');
      const editing: HTMLElement | null = fixture.nativeElement.querySelector('pc-inline-block-text .tiptap');
      expect(editing?.innerText ?? editing?.textContent).toContain('Tom & Ann <3 our <b> tag');
      // Loading never writes: the stored draft changes only on the user's next edit.
      expect(component.htmlContent()).toBe(html);
    });

    it('should import simple legacy HTML into blocks and stay in visual mode', async () => {
      const legacyHtml = '<h1>June update</h1><p>Canvass season opens Saturday.</p><p>Survey results are in.</p>';

      await createComponent(legacyHtml);

      expect(component['editorMode']()).toBe('visual');
      expect(component['blocks']().map((b) => b.type)).toEqual(['heading', 'text', 'text']);
      expect(component['blocks']()[0]?.content).toBe('June update');
    });

    it('should switch to code mode only when legacy HTML cannot survive the block round-trip', async () => {
      const legacyHtml = `<html><body>${'<p>See <span style="color:red">this</span></p>'.repeat(5)}</body></html>`;

      await createComponent(legacyHtml);

      expect(component['editorMode']()).toBe('code');
    });
  });

  describe('block management', () => {
    beforeEach(async () => {
      await createComponent('');
    });

    it('should add a new heading block right after the selected block and select it', () => {
      const before = component['blocks']().length;
      // ngOnInit selected the first template block, so the insert lands at index 1.
      expect(component['selectedBlockId']()).toBe(component['blocks']()[0]?.id);

      component['addBlock']('heading');

      const blocks = component['blocks']();
      expect(blocks).toHaveLength(before + 1);
      const added = blocks.at(1);
      expect(added?.type).toBe('heading');
      expect(added?.content).toBe('Heading Title');
      expect(component['selectedBlockId']()).toBe(added?.id);
    });

    it('should append the new block when no block is selected', () => {
      const before = component['blocks']().length;
      component['selectedBlockId'].set(null);

      component['addBlock']('button');

      const blocks = component['blocks']();
      expect(blocks).toHaveLength(before + 1);
      expect(blocks.at(-1)?.type).toBe('button');
      expect(component['selectedBlockId']()).toBe(blocks.at(-1)?.id);
    });

    it('should insert a block at an explicit index, select it, and close the insert menu', () => {
      const before = component['blocks']().map((b) => b.id);
      component['insertMenuIndex'].set(1);

      component['addBlockAt']('divider', 1);

      const blocks = component['blocks']();
      expect(blocks).toHaveLength(before.length + 1);
      expect(blocks.at(1)?.type).toBe('divider');
      expect(component['selectedBlockId']()).toBe(blocks.at(1)?.id);
      expect(component['insertMenuIndex']()).toBeNull();
      // Neighbors are untouched.
      expect(blocks.at(0)?.id).toBe(before[0]);
      expect(blocks.at(2)?.id).toBe(before[1]);
    });

    it('should delete a block and select the first remaining block if the deleted one was selected', () => {
      const [firstBlock] = component['blocks']();
      if (!firstBlock) throw new Error('Expected the welcome template to seed at least one block');
      const firstId = firstBlock.id;
      component['selectBlock'](firstId);

      component['deleteBlock'](firstId);

      expect(component['blocks']().find((b) => b.id === firstId)).toBeUndefined();
      expect(component['selectedBlockId']()).toBe(component['blocks']()[0]?.id ?? null);
    });

    it('should set selectedBlockId to null when the last block is deleted', () => {
      component['blocks'].set([{ id: 'only', type: 'text', content: 'x' }]);
      component['selectBlock']('only');

      component['deleteBlock']('only');

      expect(component['blocks']()).toEqual([]);
      expect(component['selectedBlockId']()).toBeNull();
    });

    it('should duplicate a block with a new id, inserted right after the original', () => {
      const [original] = component['blocks']();
      if (!original) throw new Error('Expected the welcome template to seed at least one block');

      component['duplicateBlock'](original);

      const blocks = component['blocks']();
      expect(blocks).toHaveLength(getTemplateBlocks('welcome').length + 1);
      expect(blocks[1]?.type).toBe(original.type);
      expect(blocks[1]?.id).not.toBe(original.id);
      expect(component['selectedBlockId']()).toBe(blocks[1]?.id);
    });

    it('should move a block up and down within the list', () => {
      const [first, second] = component['blocks']();
      if (!first || !second) throw new Error('Expected the welcome template to seed at least two blocks');

      component['moveBlockDown'](0);
      expect(component['blocks']()[0]?.id).toBe(second.id);
      expect(component['blocks']()[1]?.id).toBe(first.id);

      component['moveBlockUp'](1);
      expect(component['blocks']()[0]?.id).toBe(first.id);
      expect(component['blocks']()[1]?.id).toBe(second.id);
    });

    it('should not move the first block up or the last block down', () => {
      const before = component['blocks']().map((b) => b.id);

      component['moveBlockUp'](0);
      component['moveBlockDown'](before.length - 1);

      expect(component['blocks']().map((b) => b.id)).toEqual(before);
    });

    it('should select a block and switch the active tab to edit', () => {
      component['activeTab'].set('blocks');
      const thirdBlock = component['blocks']().at(2);
      if (!thirdBlock) throw new Error('Expected the welcome template to seed at least three blocks');
      const targetId = thirdBlock.id;

      component['selectBlock'](targetId);

      expect(component['selectedBlockId']()).toBe(targetId);
      expect(component['activeTab']()).toBe('edit');
      expect(component['selectedBlock']()?.id).toBe(targetId);
    });

    it('should close the insert menu when a block is selected', () => {
      const firstBlock = component['blocks']().at(0);
      if (!firstBlock) throw new Error('Expected the welcome template to seed at least one block');
      component['insertMenuIndex'].set(2);

      component['selectBlock'](firstBlock.id);

      expect(component['insertMenuIndex']()).toBeNull();
    });
  });

  describe('onCanvasDrop', () => {
    beforeEach(async () => {
      await createComponent('');
    });

    /** Hand-built CdkDragDrop stand-in: jsdom has no layout, so real drags cannot be simulated. */
    function fakeDrop(overrides: Record<string, unknown>): CdkDragDrop<EmailBlock[]> {
      return overrides as unknown as CdkDragDrop<EmailBlock[]>;
    }

    it('should reorder blocks when the drop stays within the canvas container', () => {
      const before = component['blocks']().map((b) => b.id);
      const container = { id: 'pc-canvas-drop-list' };

      component['onCanvasDrop'](
        fakeDrop({
          previousContainer: container,
          container,
          previousIndex: 0,
          currentIndex: 2,
          item: { data: component['blocks']().at(0) },
        }),
      );

      const after = component['blocks']().map((b) => b.id);
      expect(after).toHaveLength(before.length);
      expect(after.at(2)).toBe(before.at(0));
      expect(after.at(0)).toBe(before.at(1));
      // The reorder propagated to the compiled output.
      expect(component.htmlContent()).toContain('PPLCRM_VISUAL_BLOCKS_DATA');
    });

    it('should leave the list untouched when dropped back on the same index', () => {
      const before = component['blocks']().map((b) => b.id);
      const container = { id: 'pc-canvas-drop-list' };

      component['onCanvasDrop'](
        fakeDrop({
          previousContainer: container,
          container,
          previousIndex: 1,
          currentIndex: 1,
          item: { data: component['blocks']().at(1) },
        }),
      );

      expect(component['blocks']().map((b) => b.id)).toEqual(before);
    });

    it('should copy-insert a new block when a palette type is dropped from another container', () => {
      const before = component['blocks']().length;

      component['onCanvasDrop'](
        fakeDrop({
          previousContainer: { id: 'palette' },
          container: { id: 'pc-canvas-drop-list' },
          previousIndex: 0,
          currentIndex: 1,
          item: { data: 'button' },
        }),
      );

      const blocks = component['blocks']();
      expect(blocks).toHaveLength(before + 1);
      expect(blocks.at(1)?.type).toBe('button');
      expect(component['selectedBlockId']()).toBe(blocks.at(1)?.id);
    });

    it('should ignore cross-container drops whose drag data is not a block type', () => {
      const before = component['blocks']().map((b) => b.id);

      component['onCanvasDrop'](
        fakeDrop({
          previousContainer: { id: 'palette' },
          container: { id: 'pc-canvas-drop-list' },
          previousIndex: 0,
          currentIndex: 1,
          item: { data: { unexpected: true } },
        }),
      );

      expect(component['blocks']().map((b) => b.id)).toEqual(before);
    });
  });

  describe('template loading and editor mode', () => {
    beforeEach(async () => {
      await createComponent('');
    });

    it('should propagate compiled html/text when loadTemplate is called with propagation enabled', () => {
      component['loadTemplate']('empty', true);

      expect(component.htmlContent()).toContain('Newsletter title');
      expect(component.plainTextContent()).toContain('Newsletter title');
    });

    it('should toggle from visual to code mode and back, re-propagating on return to visual', () => {
      component['toggleEditorMode']();
      expect(component['editorMode']()).toBe('code');

      component['toggleEditorMode']();
      expect(component['editorMode']()).toBe('visual');
      expect(component.htmlContent().length).toBeGreaterThan(0);
    });

    it('should update model content and derive plain text when raw HTML is edited', () => {
      component['handleRawHtmlEdit']('<p>Hello <b>World</b></p>');

      expect(component.htmlContent()).toBe('<p>Hello <b>World</b></p>');
      expect(component.plainTextContent()).toBe('Hello World');
    });

    it('leaves styles, scripts, the page title and hidden preview text out of the plain text', () => {
      component['handleRawHtmlEdit'](
        '<html><head><title>Newsletter</title><style>body { margin: 0; }</style></head><body>' +
          '<style>p { color: red; }</style><div style="display:none">Preview</div>' +
          '<h1>June update</h1><p>Hi {FirstName|there},<br>see <a href="https://example.org/a?b=1&amp;c=2">the plan</a></p>' +
          '<ul><li>One</li><li>Two</li></ul><script>alert(1)</script></body></html>',
      );

      expect(component.plainTextContent()).toBe(
        'June update\n\nHi {FirstName|there},\nsee the plan (https://example.org/a?b=1&c=2)\n\n- One\n- Two',
      );
    });
  });

  describe('variable helpers', () => {
    beforeEach(async () => {
      await createComponent('');
    });

    it('should insert a variable placeholder into the block content field', () => {
      const [block] = component['blocks']();
      if (!block) throw new Error('Expected the welcome template to seed at least one block');
      component['insertVariable'](block, 'FirstName');

      const updated = component['blocks']().find((b) => b.id === block.id);
      expect(updated?.content ?? '').toContain('{FirstName}');
    });

    /** Selects a paragraph block, renders its in-place editor, and hands back the block + its Tiptap editor. */
    async function selectTextBlock(html: string): Promise<{ block: EmailBlock; editor: Editor }> {
      const block = component['blocks']().find((b) => b.type === 'text');
      if (!block) throw new Error('Expected the welcome template to seed a text block');
      block.content = html;
      block.contentFormat = 'html';
      component['selectBlock'](block.id);
      fixture.detectChanges();
      await fixture.whenStable();

      const el: unknown = fixture.nativeElement.querySelector('pc-inline-block-text .tiptap');
      if (el instanceof HTMLElement && 'editor' in el && el.editor instanceof Editor)
        return { block, editor: el.editor };
      throw new Error('Expected the paragraph editor to render');
    }

    const contentOf = (block: EmailBlock): string | undefined =>
      component['blocks']().find((b) => b.id === block.id)?.content;

    it('should insert the placeholder at the caret when the text has focus', async () => {
      const { block, editor } = await selectTextBlock('Hello there');
      editor.view.dom.dispatchEvent(new FocusEvent('focus'));
      editor.chain().focus().setTextSelection(7).run(); // right before "there"

      component['insertVariable'](block, 'FirstName');

      expect(contentOf(block)).toBe('Hello {FirstName}there');
    });

    it('should replace the selected text when the caret spans a range', async () => {
      const { block, editor } = await selectTextBlock('Hello there');
      editor.view.dom.dispatchEvent(new FocusEvent('focus'));
      editor.chain().focus().setTextSelection({ from: 7, to: 12 }).run(); // "there"

      component['insertVariable'](block, 'FirstName');

      expect(contentOf(block)).toBe('Hello {FirstName}');
    });

    it('should append the placeholder when the text was never focused', async () => {
      const { block } = await selectTextBlock('Hello <strong>there</strong>');

      component['insertVariable'](block, 'FirstName');

      expect(contentOf(block)).toBe('Hello <strong>there{FirstName}</strong>');
    });

    it('should store what is typed on the email as sanitized paragraph HTML', async () => {
      const { block, editor } = await selectTextBlock('Hello');
      editor.chain().focus('end').insertContent(' <b>world</b><span style="color:red">!</span>').run();

      expect(contentOf(block)).toBe('Hello <strong>world</strong>!');
      expect(component.htmlContent()).toContain('Hello <strong>world</strong>!');
    });

    it('should not show a text field for headings, paragraphs or buttons in the side panel', async () => {
      await selectTextBlock('Hello');
      const panel: HTMLElement = fixture.nativeElement;
      expect(panel.querySelector('textarea')).toBeNull();
      expect(panel.textContent).toContain('Type on the email to change this text.');
    });

    it('should return focus to the block Edit button when Escape is pressed in the text', async () => {
      const { block, editor } = await selectTextBlock('Hello');
      editor.commands.focus('end');
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      const editButton = fixture.nativeElement.querySelector(`[data-block-edit="${block.id}"]`);
      expect(document.activeElement).toBe(editButton);
    });

    it('should resolve a known variable to its mock value in preview text', () => {
      const resolved = component['resolveVariablesForPreview']('Hello {FirstName}!');
      expect(resolved).toContain('John');
    });

    it('should fall back to the provided default when a variable is unknown', () => {
      const resolved = component['resolveVariablesForPreview']('Code: {PromoCode|SAVE10}');
      expect(resolved).toContain('SAVE10');
    });

    it('should escape HTML special characters before substituting variables', () => {
      const resolved = component['resolveVariablesForPreview']('<script>{FirstName}</script>');
      expect(resolved).not.toContain('<script>');
      expect(resolved).toContain('&lt;script&gt;');
    });

    // mail2-5: Company and Job Title were offered and previewed, and were always blank when sent.
    it('should offer and preview only the merge fields the server fills in', () => {
      const names = component['textVariables'].map((v) => v.name);
      expect(names.filter((name) => !(MERGE_FIELD_NAMES as readonly string[]).includes(name))).toEqual([]);
      expect(component['getMockVariableValue']('Company')).toBeUndefined();
      expect(component['getMockVariableValue']('JobTitle')).toBeUndefined();
      expect(MERGE_FIELD_NAMES.filter((name) => !component['getMockVariableValue'](name))).toEqual([]);
    });

    it('should look up mock variable values case-insensitively', () => {
      expect(component['getMockVariableValue']('firstname')).toBe('John');
      expect(component['getMockVariableValue']('unknownvar')).toBeUndefined();
    });
  });

  describe('compliance footer preview', () => {
    it('should drop legacy footer blocks when restoring an older draft', async () => {
      const blocks = [
        { id: 'h1', type: 'heading', content: 'Kept' },
        { id: 'f1', type: 'footer', footerCompany: 'Acme Inc.' },
      ];
      const encoded = encodeURIComponent(JSON.stringify(blocks));
      const html = `<html><body>...<!-- PPLCRM_VISUAL_BLOCKS_DATA: ${encoded} --></body></html>`;

      await createComponent(html);

      expect(component['blocks']().map((b) => b.id)).toEqual(['h1']);
    });

    it('should render the always-on footer strip with guidance when no address is set', async () => {
      await createComponent('');

      const host: HTMLElement = fixture.nativeElement;
      expect(host.textContent).toContain('Added to every send');
      expect(host.textContent).toContain('Unsubscribe');
      expect(host.textContent).toContain("Your organization's mailing address");
    });

    it('should show the real address and disclaimer from the settings snapshot', async () => {
      await createComponent('');
      snapshotSignal.set({
        'organization.name': 'Riverdale Community Org',
        'organization.address': '1 Main St, Springfield',
        'communications.footer_disclaimer': 'Paid for by the committee.',
      });
      fixture.detectChanges();

      const host: HTMLElement = fixture.nativeElement;
      expect(host.textContent).toContain('Riverdale Community Org');
      expect(host.textContent).toContain('1 Main St, Springfield');
      expect(host.textContent).toContain('Paid for by the committee.');
      expect(host.textContent).not.toContain("Your organization's mailing address");
    });
  });

  describe('uploading an image into an image block', () => {
    const IMAGE_URL = 'https://api.pplcrm.com/api/newsletter-images/AbCdEfGhIjKlMnOpQr_-12.png';

    function imageBlock(): EmailBlock {
      return { id: 'img-1', type: 'image', imageUrl: 'https://example.com/old.png', styles: {} };
    }

    function pick(file: File): Event {
      const input = document.createElement('input');
      input.type = 'file';
      Object.defineProperty(input, 'files', { value: [file] });
      return { target: input } as unknown as Event;
    }

    beforeEach(async () => {
      mockImageUploads.upload.mockReset();
      mockAlerts.showError.mockReset();
      mockAlerts.showSuccess.mockReset();
      await createComponent('');
      component['blocks'].set([imageBlock()]);
    });

    it('writes the uploaded image address into the block and the saved HTML', async () => {
      mockImageUploads.upload.mockResolvedValue({ ok: true, url: IMAGE_URL });
      const block = component['blocks']()[0] as EmailBlock;

      await component['onImageFileSelected'](block, pick(new File(['x'], 'photo.png', { type: 'image/png' })));

      expect(component['blocks']()[0]?.imageUrl).toBe(IMAGE_URL);
      expect(component.htmlContent()).toContain(IMAGE_URL);
      expect(mockAlerts.showSuccess).toHaveBeenCalled();
      expect(component['uploadingBlockId']()).toBeNull();
    });

    it('keeps the previous image and shows the reason when the upload is refused', async () => {
      mockImageUploads.upload.mockResolvedValue({ ok: false, message: 'Newsletter images must be JPEG, PNG or GIF' });
      const block = component['blocks']()[0] as EmailBlock;

      await component['onImageFileSelected'](block, pick(new File(['x'], 'photo.webp', { type: 'image/webp' })));

      expect(component['blocks']()[0]?.imageUrl).toBe('https://example.com/old.png');
      expect(mockAlerts.showError).toHaveBeenCalledWith('Newsletter images must be JPEG, PNG or GIF');
      expect(component['uploadingBlockId']()).toBeNull();
    });

    it('marks the block as uploading while the upload runs and ignores a second pick', async () => {
      let finish: (value: { ok: true; url: string }) => void = () => undefined;
      mockImageUploads.upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const block = component['blocks']()[0] as EmailBlock;

      const first = component['onImageFileSelected'](block, pick(new File(['x'], 'a.png', { type: 'image/png' })));
      expect(component['uploadingBlockId']()).toBe('img-1');
      await component['onImageFileSelected'](block, pick(new File(['y'], 'b.png', { type: 'image/png' })));
      expect(mockImageUploads.upload).toHaveBeenCalledTimes(1);

      finish({ ok: true, url: IMAGE_URL });
      await first;
      expect(component['uploadingBlockId']()).toBeNull();
    });

    // F6:OUT-5. In code view the finished upload replaced HTML typed in the meantime.
    it('cannot be switched to the HTML view until the upload has ended', async () => {
      let finish: (value: { ok: true; url: string }) => void = () => undefined;
      mockImageUploads.upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const block = component['blocks']()[0] as EmailBlock;
      const viewHtml = (): HTMLButtonElement | undefined => {
        fixture.detectChanges();
        const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
        return buttons.find((b) => b.textContent?.trim() === 'View HTML');
      };
      expect(viewHtml()?.disabled).toBe(false);

      const running = component['onImageFileSelected'](block, pick(new File(['x'], 'a.png', { type: 'image/png' })));
      expect(component.imageUploading()).toBe(true);
      expect(viewHtml()?.disabled).toBe(true);

      finish({ ok: true, url: IMAGE_URL });
      await running;
      expect(component.imageUploading()).toBe(false);
      expect(viewHtml()?.disabled).toBe(false);
    });
  });

  describe('undo and redo', () => {
    const blocks: EmailBlock[] = [
      { id: 'h1', type: 'heading', content: 'Title' },
      { id: 'p1', type: 'text', content: 'Body', contentFormat: 'html' },
      { id: 'd1', type: 'divider' },
    ];

    beforeEach(async () => {
      await createComponent(
        `<html><body><!-- PPLCRM_VISUAL_BLOCKS_DATA: ${encodeURIComponent(JSON.stringify(blocks))} --></body></html>`,
      );
    });

    function toolbarButton(label: 'Undo' | 'Redo'): HTMLButtonElement {
      fixture.detectChanges();
      const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
      const match = buttons.find((b) => b.textContent?.trim() === label);
      if (!match) throw new Error(`No ${label} button`);
      return match;
    }

    function pressKey(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event;
    }

    /** Ctrl+Z, or ⌘Z on a Mac (jsdom reports whichever platform the tests run on). */
    function undoKeys(shift = false): KeyboardEventInit {
      const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
      return { key: shift ? 'Z' : 'z', shiftKey: shift, ctrlKey: !mac, metaKey: mac };
    }

    it('starts with Undo and Redo disabled, and explains why', () => {
      expect(toolbarButton('Undo').disabled).toBe(true);
      expect(toolbarButton('Redo').disabled).toBe(true);
      expect(component['undoTip']()).toBe('Nothing to undo yet');
    });

    it('brings a deleted block back, selects it, and passes the restored HTML on', () => {
      component['deleteBlock']('p1');
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'd1']);
      expect(toolbarButton('Undo').disabled).toBe(false);
      expect(component['undoTip']()).toContain('Undo delete block');

      toolbarButton('Undo').click();

      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'p1', 'd1']);
      expect(component['selectedBlockId']()).toBe('p1');
      expect(component.htmlContent()).toContain('Body');
      expect(toolbarButton('Redo').disabled).toBe(false);

      toolbarButton('Redo').click();
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'd1']);
    });

    it('undoes and redoes with the keyboard when the cursor is not in a text field', () => {
      component['deleteBlock']('d1');

      const undoEvent = pressKey(document.body, undoKeys());
      expect(undoEvent.defaultPrevented).toBe(true);
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'p1', 'd1']);

      pressKey(document.body, undoKeys(true));
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'p1']);
    });

    it('leaves the key to the field when the cursor is in a text field', () => {
      component['deleteBlock']('d1');
      const input = document.createElement('input');
      input.type = 'text';
      document.body.appendChild(input);
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      document.body.appendChild(editable);

      const inInput = pressKey(input, undoKeys());
      const inEditable = pressKey(editable, undoKeys());

      expect(inInput.defaultPrevented).toBe(false);
      expect(inEditable.defaultPrevented).toBe(false);
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'p1']);
      input.remove();
      editable.remove();
    });

    it('counts typing in one field as one step', () => {
      const heading = component['blocks']()[0] as EmailBlock;
      for (const text of ['T', 'Ti', 'Tit', 'New title']) component['onInlineTextChange'](heading, text);

      component['undo']();
      expect(component['blocks']()[0]?.content).toBe('Title');
      expect(component['canUndo']()).toBe(false);
    });

    it('makes typing in another block a step of its own', () => {
      const [heading, paragraph] = component['blocks']() as [EmailBlock, EmailBlock];
      component['onInlineTextChange'](heading, 'Heading edit');
      component['selectBlock']('p1');
      component['onInlineTextChange'](paragraph, 'Paragraph edit');

      component['undo']();
      expect(component['blocks']()[0]?.content).toBe('Heading edit');
      expect(component['blocks']()[1]?.content).toBe('Body');
    });

    it('undoes a style change, a move and an added block', () => {
      const heading = component['blocks']()[0] as EmailBlock;
      component['setBlockStyle'](heading, 'color', {
        target: Object.assign(document.createElement('input'), { value: '#ff0000' }),
      } as unknown as Event);
      component['moveBlockDown'](0);
      component['addBlockAt']('spacer', 0);

      component['undo']();
      expect(component['blocks']().map((b) => b.id)).toEqual(['p1', 'h1', 'd1']);
      component['undo']();
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'p1', 'd1']);
      component['undo']();
      expect(component['blocks']()[0]?.styles?.color).toBeUndefined();
    });

    it('hides Undo and Redo in the code view, where the HTML is edited by hand', () => {
      component['deleteBlock']('d1');
      component['toggleEditorMode']();
      fixture.detectChanges();

      const labels = Array.from(fixture.nativeElement.querySelectorAll('button')).map((b) =>
        (b as HTMLButtonElement).textContent?.trim(),
      );
      expect(labels).not.toContain('Undo');
      pressKey(document.body, undoKeys());
      expect(component['blocks']().map((b) => b.id)).toEqual(['h1', 'p1']);
    });
  });
});
