import { Component, signal, viewChild } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Editor } from '@tiptap/core';
import { beforeEach, describe, expect, it } from 'vitest';

import { InlineBlockText, type InlineTextMode } from './inline-block-text';

@Component({
  imports: [InlineBlockText],
  template: `<pc-inline-block-text
    [mode]="mode()"
    [value]="value()"
    (valueChange)="emitted.push($event)"
    (done)="doneCount = doneCount + 1"
  ></pc-inline-block-text>`,
})
class Host {
  public readonly mode = signal<InlineTextMode>('rich');
  public readonly value = signal('Hello');
  public readonly emitted: string[] = [];
  public doneCount = 0;
  public readonly text = viewChild.required(InlineBlockText);
}

describe('InlineBlockText', () => {
  let fixture: ComponentFixture<Host>;
  let host: HTMLElement;

  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const editor = (): Editor => {
    const el: unknown = host.querySelector('.tiptap');
    if (el instanceof HTMLElement && 'editor' in el && el.editor instanceof Editor) return el.editor;
    throw new Error('no Tiptap editor on the editing element');
  };
  const last = (): string | undefined => fixture.componentInstance.emitted.at(-1);
  const key = (k: string, init: KeyboardEventInit = {}): void => {
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));
  };
  const focus = async (): Promise<void> => {
    editor().view.dom.dispatchEvent(new FocusEvent('focus'));
    await settle();
  };
  const button = (label: string): HTMLButtonElement => {
    const el = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!el) throw new Error(`no ${label} button`);
    return el;
  };

  async function create(mode: InlineTextMode, value: string): Promise<void> {
    TestBed.resetTestingModule();
    fixture = TestBed.createComponent(Host);
    fixture.componentInstance.mode.set(mode);
    fixture.componentInstance.value.set(value);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  }

  describe('paragraph', () => {
    beforeEach(async () => {
      await create('rich', 'Hello {FirstName|there}');
    });

    it('shows the stored text without reporting it as an edit', () => {
      expect(editor().getText()).toBe('Hello {FirstName|there}');
      expect(fixture.componentInstance.emitted).toEqual([]);
    });

    it('shows the toolbar only while the text has focus', async () => {
      expect(host.querySelector('[role="toolbar"]')).toBeNull();
      await focus();
      expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
    });

    it('makes the selection bold from the toolbar and emits the stored HTML', async () => {
      await focus();
      editor().commands.setTextSelection({ from: 1, to: 6 });
      button('Bold').click();
      expect(last()).toBe('<strong>Hello</strong> {FirstName|there}');
    });

    it('keeps a merge field formatted as one piece when only part of it is made bold', () => {
      // "{FirstName|there}" starts at position 7; select only "Name".
      editor().chain().setTextSelection({ from: 13, to: 17 }).toggleBold().run();
      expect(last()).toBe('Hello <strong>{FirstName|there}</strong>');
    });

    it('removes bold from the whole merge field when it is removed from part of it', async () => {
      fixture.componentInstance.value.set('Hello <strong>{FirstName|there}</strong>');
      await settle();
      editor().chain().setTextSelection({ from: 13, to: 17 }).unsetBold().run();
      expect(last()).toBe('Hello {FirstName|there}');
    });

    it('turns Enter into a line break, not a new paragraph', () => {
      editor().commands.setTextSelection(6);
      key('Enter');
      expect(last()).toBe('Hello<br> {FirstName|there}');
    });

    it('reduces pasted HTML to the allowed formatting', () => {
      const html = editor().view.props.transformPastedHTML?.(
        '<p><span style="color:red">Red</span> <b>bold</b></p><p>next</p>',
        editor().view,
      );
      expect(html).toBe('Red <strong>bold</strong><br><br>next');
    });

    it('links the selection to the typed address with https:// added', async () => {
      await focus();
      editor().commands.setTextSelection({ from: 1, to: 6 });
      button('Link').click();
      await settle();

      const input = host.querySelector<HTMLInputElement>('#pc-inline-link-address');
      if (!input) throw new Error('link row did not open');
      input.value = 'example.org';
      input.dispatchEvent(new Event('input'));
      await settle();
      expect(host.textContent).toContain('Links to https://example.org');

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle();
      expect(last()).toBe('<a href="https://example.org">Hello</a> {FirstName|there}');
      expect(host.querySelector('#pc-inline-link-address')).toBeNull();
    });

    it('explains an address it cannot use and keeps the row open', async () => {
      await focus();
      button('Link').click();
      await settle();
      const input = host.querySelector<HTMLInputElement>('#pc-inline-link-address');
      if (!input) throw new Error('link row did not open');
      input.value = 'two words';
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle();

      expect(host.querySelector('#pc-inline-link-error')?.textContent).toContain('cannot contain spaces');
      expect(fixture.componentInstance.emitted).toEqual([]);
    });

    it('inserts a merge token at the caret', async () => {
      await focus();
      editor().commands.setTextSelection(6);
      fixture.componentInstance.text().insertToken('{LastName}');
      expect(last()).toBe('Hello{LastName} {FirstName|there}');
    });

    it('opens the link row on Ctrl/Cmd+K without letting the app-wide search shortcut see the key', async () => {
      const windowKeys: string[] = [];
      const listener = (e: KeyboardEvent): void => {
        windowKeys.push(e.key);
      };
      window.addEventListener('keydown', listener);
      try {
        key('k', { metaKey: true, ctrlKey: true });
        await settle();
      } finally {
        window.removeEventListener('keydown', listener);
      }
      expect(host.querySelector('#pc-inline-link-address')).not.toBeNull();
      expect(windowKeys).toEqual([]);
    });

    it('reports Escape so the host can move focus off the text', () => {
      key('Escape');
      expect(fixture.componentInstance.doneCount).toBe(1);
    });

    it('does not reload a value it emitted itself', () => {
      editor().commands.setTextSelection(6);
      editor().commands.insertContent('!');
      const emitted = last() ?? '';
      const before = editor().state.selection.from;
      fixture.componentInstance.value.set(emitted);
      fixture.detectChanges();
      expect(editor().state.selection.from).toBe(before);
    });
  });

  describe('heading or button label', () => {
    beforeEach(async () => {
      await create('plain', 'Welcome & hello');
    });

    it('emits plain text, with no markup escaping', () => {
      editor().chain().setTextSelection(16).insertContent({ type: 'text', text: ' <b>' }).run();
      expect(last()).toBe('Welcome & hello <b>');
    });

    it('finishes on Enter instead of adding a line', () => {
      key('Enter');
      expect(fixture.componentInstance.doneCount).toBe(1);
      expect(fixture.componentInstance.emitted).toEqual([]);
    });

    it('has no formatting toolbar and ignores the bold shortcut', async () => {
      await focus();
      expect(host.querySelector('[role="toolbar"]')).toBeNull();
      editor().commands.selectAll();
      key('b', { metaKey: true, ctrlKey: true });
      expect(editor().getHTML()).not.toContain('<strong>');
    });
  });
});
