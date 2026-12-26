import { Component, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogService } from '../confirm-dialog.service';
import { Input } from '../input/input';
import { SideDrawer } from '../side-drawer/side-drawer';
import { stubDialogMethods } from './modal-dialog.testing';
import { ModalShell } from './modal-shell';

@Component({
  imports: [ModalShell, SideDrawer],
  template: `
    <button id="opener">Open</button>
    @if (shell()) {
      <pc-modal-shell
        [open]="true"
        title="Door script"
        [dismissible]="dismissible()"
        [hasUnsavedWork]="unsaved()"
        (closed)="shell.set(false)"
      >
        <input id="field" />
        <input id="file" type="file" />
      </pc-modal-shell>
    }
    <pc-side-drawer
      [isOpen]="drawer()"
      title="Add connection"
      [hasUnsavedWork]="unsaved()"
      (closed)="drawer.set(false)"
    >
      <input id="field" />
      <input id="file" type="file" />
    </pc-side-drawer>
  `,
})
class Host {
  readonly shell = signal(false);
  readonly drawer = signal(false);
  readonly unsaved = signal(false);
  readonly dismissible = signal(true);
}

// UX-18, UX-21: both shared dialogs behave the same way.
describe.each(['shell', 'drawer'] as const)('the shared dialog behaviour of the %s', (kind) => {
  let fixture: ComponentFixture<Host>;
  let root: HTMLElement;
  const confirm = vi.fn();
  const dialog = (): HTMLDialogElement | null => root.querySelector('dialog');

  beforeEach(async () => {
    vi.resetAllMocks();
    stubDialogMethods();
    TestBed.configureTestingModule({ providers: [{ provide: ConfirmDialogService, useValue: { confirm } }] });
    fixture = TestBed.createComponent(Host);
    root = fixture.nativeElement;
    document.body.appendChild(root);
    fixture.detectChanges();
    root.querySelector<HTMLElement>('#opener')?.focus();
    fixture.componentInstance[kind].set(true);
    await settle();
  });

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function pressEscape(target: Element | null = dialog()): Promise<KeyboardEvent> {
    const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    target?.dispatchEvent(key);
    // The browser asks to close the dialog only when the page did not take the key.
    if (!key.defaultPrevented) dialog()?.dispatchEvent(new Event('cancel', { cancelable: true }));
    await settle();
    return key;
  }

  it('is announced by its title', () => {
    const id = dialog()?.getAttribute('aria-labelledby');
    expect(root.querySelector(`#${id}`)?.textContent?.trim()).toBe(kind === 'shell' ? 'Door script' : 'Add connection');
  });

  it('puts the focus on the first field, and back on the opener after Escape', async () => {
    expect(document.activeElement?.id).toBe('field');
    await pressEscape();
    expect(dialog()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    // The real browser returns the focus when an open dialog is closed; the test DOM only shows the case
    // of a dialog that is taken off the page.
    if (kind === 'drawer') expect(document.activeElement?.id).toBe('opener');
  });

  it('returns the focus when the host takes the open dialog off the page', async () => {
    fixture.componentInstance[kind].set(false);
    await settle();
    expect(document.activeElement?.id).toBe('opener');
  });

  it.each(['Escape', 'the close button', 'a click outside'])('asks before %s drops unsaved work', async (way) => {
    fixture.componentInstance.unsaved.set(true);
    await settle();
    const close = async (): Promise<void> => {
      if (way === 'Escape') await pressEscape(root.querySelector('#field'));
      else if (way === 'the close button') dialog()?.querySelector<HTMLElement>('button.btn-circle')?.click();
      else dialog()?.querySelector<HTMLElement>('.modal-backdrop button')?.click();
      await settle();
    };

    confirm.mockResolvedValue(false);
    await close();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dialog()?.open).toBe(true);

    confirm.mockResolvedValue(true);
    await close();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(dialog()).toBeNull();
    });
  });

  it('stays open when a file is not chosen, which sends an event of the same name', async () => {
    root.querySelector('#file')?.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
    await settle();
    expect(dialog()?.open).toBe(true);
  });
});

describe('a pc-modal-shell that may not be dismissed', () => {
  it('refuses Escape', async () => {
    stubDialogMethods();
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.dismissible.set(false);
    fixture.componentInstance.shell.set(true);
    fixture.detectChanges();
    const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    fixture.nativeElement.querySelector('dialog').dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
  });
});

@Component({
  imports: [Input, ModalShell],
  template: `
    @if (shown()) {
      <pc-modal-shell [open]="true" title="New task">
        <pc-input label="Task name" [formField]="fields.name" />
        <select></select>
      </pc-modal-shell>
    }
  `,
})
class FormHost {
  readonly shown = signal(false);
  protected readonly fields = form(signal({ name: '' }));
}

it('starts in the first field, although a shared text field is made after the dialog is shown', async () => {
  stubDialogMethods();
  const fixture = TestBed.createComponent(FormHost);
  document.body.appendChild(fixture.nativeElement);
  fixture.componentInstance.shown.set(true);
  fixture.detectChanges();
  await fixture.whenStable();
  expect(document.activeElement?.tagName).toBe('INPUT');
});
