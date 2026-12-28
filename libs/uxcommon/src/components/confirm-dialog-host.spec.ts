import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it } from 'vitest';

import { ConfirmDialogHost } from './confirm-dialog-host';
import { ConfirmDialogService } from './confirm-dialog.service';

/** Sentinel used to assert that a dialog promise has NOT settled yet. */
const PENDING = Symbol('pending');

function stillPending(p: Promise<unknown>): Promise<unknown> {
  return Promise.race([p, Promise.resolve(PENDING)]);
}

describe('ConfirmDialogHost — every close path settles the promise', () => {
  let fixture: ComponentFixture<ConfirmDialogHost>;
  let svc: ConfirmDialogService;
  let dlg: HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ConfirmDialogHost] }).compileComponents();
    fixture = TestBed.createComponent(ConfirmDialogHost);
    svc = TestBed.inject(ConfirmDialogService);
    fixture.detectChanges();
    dlg = fixture.debugElement.query(By.css('dialog')).nativeElement;
  });

  // jsdom has no showModal()/close(), so the browser's own Escape handling cannot
  // run here. These tests dispatch the events the browser would dispatch —
  // 'cancel' (Escape, preventable) then 'close' — and assert what the host does
  // with them.

  it('resolves with the cancel value when a dismissible dialog is closed by Escape', async () => {
    const answer = svc.confirm({ title: 'Discard changes?' });
    fixture.detectChanges();

    const escape = new Event('cancel', { cancelable: true });
    dlg.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    dlg.dispatchEvent(new Event('close'));

    await expect(answer).resolves.toBe(false);
    expect(svc.isOpenSignal()).toBe(false);
  });

  it('resolves a prompt with null when closed by Escape', async () => {
    const answer = svc.prompt({ title: 'Name this list' });
    fixture.detectChanges();

    dlg.dispatchEvent(new Event('cancel', { cancelable: true }));
    dlg.dispatchEvent(new Event('close'));

    await expect(answer).resolves.toBeNull();
  });

  it('refuses Escape on a dialog with allowBackdropClose: false and keeps it open', async () => {
    const answer = svc.confirm({ title: 'Sign-out failed', allowBackdropClose: false });
    fixture.detectChanges();

    const escape = new Event('cancel', { cancelable: true });
    dlg.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(true);
    expect(svc.isOpenSignal()).toBe(true);
    await expect(stillPending(answer)).resolves.toBe(PENDING);
  });

  it('does not render the backdrop close form on a dialog with allowBackdropClose: false', () => {
    void svc.confirm({ title: 'Sign-out failed', allowBackdropClose: false });
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('form.modal-backdrop'))).toBeNull();
  });

  it('renders the backdrop close form on a dismissible dialog', () => {
    void svc.confirm({ title: 'Discard changes?' });
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('form.modal-backdrop'))).not.toBeNull();
  });

  it('settles a confirmed dialog once — the close event that follows changes nothing', async () => {
    const answer = svc.confirm({ title: 'Delete this record?', variant: 'danger' });
    fixture.detectChanges();

    fixture.componentInstance.onConfirm();
    await expect(answer).resolves.toBe(true);

    // The effect closes the native element after the state clears; the browser
    // then fires 'close'. Nothing is pending, so it must do nothing.
    dlg.dispatchEvent(new Event('close'));

    const next = svc.confirm({ title: 'A later dialog' });
    fixture.detectChanges();
    await expect(stillPending(next)).resolves.toBe(PENDING);
  });

  const buttonWith = (label: string): HTMLButtonElement => {
    const found = fixture.debugElement
      .queryAll(By.css('button'))
      .map((b) => b.nativeElement as HTMLButtonElement)
      .find((b) => b.textContent?.trim() === label);
    if (!found) throw new Error(`no button ${label}`);
    return found;
  };

  it('gives the second of three choices the soft style, and the last one an outline', () => {
    void svc.choose({
      title: 'Could not sign out',
      choices: [
        { label: 'Try again', value: 'retry', variant: 'info' },
        { label: 'Sign out here', value: 'here' },
      ],
      cancelText: 'Stay',
    });
    fixture.detectChanges();
    expect(buttonWith('Try again').className).not.toMatch(/btn-(soft|outline)/);
    expect(buttonWith('Sign out here').classList).toContain('btn-soft');
    expect(buttonWith('Stay').classList).toContain('btn-outline');
  });

  it('outlines the choices when none of them is the main one', () => {
    void svc.choose({
      title: 'Who moves?',
      choices: [
        { label: 'Everyone', value: 1 },
        { label: 'One', value: 2 },
      ],
    });
    fixture.detectChanges();
    expect(buttonWith('Everyone').classList).toContain('btn-outline');
    expect(buttonWith('One').classList).toContain('btn-outline');
  });

  it('outlines the second button of two when the safe answer is the main one', () => {
    void svc.confirm({ title: 'Delete?', variant: 'danger', confirmText: 'Delete', cancelText: 'Keep' });
    fixture.detectChanges();
    expect(buttonWith('Delete').classList).toContain('btn-outline');
    expect(buttonWith('Keep').classList).toContain('btn-primary');
  });

  // The router can ask "Leave without saving?" again right after the first answer. The browser reports
  // the first dialog's close later, when the second one is already open.
  describe('when the browser reports a close late', () => {
    beforeEach(() => {
      Object.assign(dlg, {
        showModal: () => dlg.setAttribute('open', ''),
        close: () => {
          dlg.removeAttribute('open');
          setTimeout(() => dlg.dispatchEvent(new Event('close')));
        },
      });
    });

    const reported = () => new Promise((resolve) => setTimeout(resolve, 5));

    it('keeps the next dialog open', async () => {
      const first = svc.confirm({ title: 'Leave without saving?' });
      fixture.detectChanges();
      fixture.componentInstance.onConfirm();
      fixture.detectChanges();
      const second = svc.confirm({ title: 'Leave without saving?' });
      fixture.detectChanges();
      await reported();

      await expect(first).resolves.toBe(true);
      await expect(stillPending(second)).resolves.toBe(PENDING);
      expect(svc.isOpenSignal()).toBe(true);
    });

    it('control: Escape still cancels the next dialog', async () => {
      void svc.confirm({ title: 'First' });
      fixture.detectChanges();
      fixture.componentInstance.onConfirm();
      fixture.detectChanges();
      const second = svc.confirm({ title: 'Second' });
      fixture.detectChanges();
      await reported();

      dlg.removeAttribute('open');
      dlg.dispatchEvent(new Event('close'));
      await expect(second).resolves.toBe(false);
    });
  });
});

describe('ConfirmDialogService — a second dialog cannot orphan the first', () => {
  let svc: ConfirmDialogService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    svc = TestBed.inject(ConfirmDialogService);
  });

  it('settles a still-pending dialog with its cancel value when another dialog opens', async () => {
    const first = svc.confirm({ title: 'First' });
    const second = svc.prompt({ title: 'Second' });

    await expect(first).resolves.toBe(false);

    svc.ok('typed value');
    await expect(second).resolves.toBe('typed value');
  });
});
