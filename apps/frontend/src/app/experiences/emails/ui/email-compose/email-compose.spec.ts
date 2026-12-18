import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import type { ComponentFixture} from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { QuillModule } from 'ngx-quill';
import { vi, describe, it, expect, beforeEach } from 'vitest';

import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { EmailActionsStore } from '../../services/store/email-actions.store';
import { ComposeEmailComponent } from './email-compose';

/**
 * onSend must not lose the user's message: the composer closes only after the
 * send actually succeeded, and stays open (content intact) when it fails.
 * The Quill editor is irrelevant to that logic, so the template is stubbed out.
 */
describe('ComposeEmailComponent.onSend', () => {
  let actions: {
    deleteDraft: ReturnType<typeof vi.fn>;
    getDraft: ReturnType<typeof vi.fn>;
    saveDraft: ReturnType<typeof vi.fn>;
    sendEmail: ReturnType<typeof vi.fn>;
  };
  let component: ComposeEmailComponent;
  let finished: ReturnType<typeof vi.fn>;

  const payload = {
    to: 'ada@example.org; grace@example.org',
    cc: '',
    bcc: '',
    subject: 'Volunteer shift',
    html: '<p>See you Saturday.</p>',
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    actions = {
      deleteDraft: vi.fn().mockResolvedValue(undefined),
      getDraft: vi.fn(),
      saveDraft: vi.fn(),
      sendEmail: vi.fn().mockResolvedValue({ id: 'sent-1' }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailActionsStore, useValue: actions },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    });
    // The real template mounts Quill; onSend never touches the DOM.
    TestBed.overrideComponent(ComposeEmailComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ComposeEmailComponent);
    fixture.detectChanges();
    component = fixture.componentInstance;
    finished = vi.fn();
    component.finished.subscribe(finished);
  });

  it('does nothing without a recipient', async () => {
    component.payload.set({ ...payload, to: '   ' });

    await component.onSend();

    expect(actions.sendEmail).not.toHaveBeenCalled();
    expect(finished).not.toHaveBeenCalled();
  });

  it('does nothing when an entry in To, Cc or Bcc is not an email address', async () => {
    for (const field of ['to', 'cc', 'bcc'] as const) {
      component.payload.set({ ...payload, [field]: 'ada@example.org, not-an-address' });

      await component.onSend();
    }

    expect(actions.sendEmail).not.toHaveBeenCalled();
    expect(finished).not.toHaveBeenCalled();
  });

  it('sends the parsed payload and closes only after success', async () => {
    component.payload.set({ ...payload });

    await component.onSend();

    expect(actions.sendEmail).toHaveBeenCalledWith({
      to: ['ada@example.org', 'grace@example.org'],
      cc: [],
      bcc: [],
      subject: 'Volunteer shift',
      html: '<p>See you Saturday.</p>',
      attachments: [],
    });
    expect(finished).toHaveBeenCalledTimes(1);
    expect(component.sending()).toBe(false);
  });

  it('keeps the composer open with content intact when the send fails', async () => {
    actions.sendEmail.mockRejectedValueOnce(new Error('smtp down'));
    component.payload.set({ ...payload });

    await component.onSend();

    expect(finished).not.toHaveBeenCalled(); // composer stays open…
    expect(component.payload().subject).toBe('Volunteer shift'); // …with the message preserved
    expect(component.sending()).toBe(false); // and the Send button re-enabled
  });

  it('ignores a second send while one is already in flight', async () => {
    let resolveSend: (value: unknown) => void = () => undefined;
    actions.sendEmail.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSend = resolve;
      }),
    );
    component.payload.set({ ...payload });

    const first = component.onSend();
    const second = component.onSend(); // double-click / Enter while sending
    resolveSend({ id: 'sent-1' });
    await Promise.all([first, second]);

    expect(actions.sendEmail).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('retires the source draft after a draft is sent successfully', async () => {
    actions.getDraft.mockResolvedValue({
      id: 'draft-9',
      to_list: ['ada@example.org'],
      cc_list: [],
      bcc_list: [],
      subject: 'Volunteer shift',
      body_html: '<p>See you Saturday.</p>',
    });
    await component.loadDraft('draft-9');

    await component.onSend();

    expect(actions.sendEmail).toHaveBeenCalledTimes(1);
    expect(actions.deleteDraft).toHaveBeenCalledWith('draft-9');
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('still closes if the send worked but the draft cleanup fails', async () => {
    actions.getDraft.mockResolvedValue({
      id: 'draft-9',
      to_list: ['ada@example.org'],
      cc_list: [],
      bcc_list: [],
      subject: 'Volunteer shift',
      body_html: '<p>See you Saturday.</p>',
    });
    actions.deleteDraft.mockRejectedValueOnce(new Error('gone already'));
    await component.loadDraft('draft-9');

    await component.onSend();

    expect(finished).toHaveBeenCalledTimes(1); // the email did send — don't trap the user
  });
});

/**
 * The compose window as the user meets it: the real template, with only the Quill
 * editor element left unrendered (it needs a real browser and plays no part here).
 *
 * Two rules are pinned down:
 *   1. Enter in To, Cc, Bcc or Subject never sends. Sending takes a press of Send.
 *   2. Send stays disabled, and says why, until To has at least one address and every
 *      entry in To, Cc and Bcc is an email address.
 *
 * The component has no keyboard shortcut for sending, so there is none to test.
 */
describe('ComposeEmailComponent: sending from the rendered window', () => {
  let actions: {
    deleteDraft: ReturnType<typeof vi.fn>;
    getDraft: ReturnType<typeof vi.fn>;
    saveDraft: ReturnType<typeof vi.fn>;
    sendEmail: ReturnType<typeof vi.fn>;
  };
  let fixture: ComponentFixture<ComposeEmailComponent>;
  let host: HTMLElement;

  const FIELD_PLACEHOLDERS = {
    To: 'To (comma or semicolon separated)',
    Cc: 'Cc',
    Bcc: 'Bcc',
    Subject: 'Subject',
  } as const;
  type FieldName = keyof typeof FIELD_PLACEHOLDERS;

  function field(name: FieldName): HTMLInputElement {
    const el = host.querySelector<HTMLInputElement>(`input[placeholder="${FIELD_PLACEHOLDERS[name]}"]`);
    if (!el) throw new Error(`No ${name} field in the compose window`);
    return el;
  }

  function sendButton(): HTMLButtonElement {
    const el = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Send');
    if (!el) throw new Error('No Send button in the compose window');
    return el;
  }

  /** The line under the header that says why Send is unavailable, or null when there is none. */
  function sendBlockText(): string | null {
    const id = sendButton().getAttribute('aria-describedby');
    if (!id) return null;
    return host.querySelector(`[id="${id}"]`)?.textContent?.trim() ?? null;
  }

  async function type(name: FieldName, value: string): Promise<void> {
    const el = field(name);
    el.value = value;
    el.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  /**
   * Presses Enter in a single-line input the way a browser handles it. jsdom fires the
   * key event but does not perform the browser's "implicit submission", so that step of
   * the HTML standard is reproduced here: unless the key event was cancelled, Enter
   * activates the first submit-type button of the input's form (when that button is
   * enabled), or submits the form directly when it has no such button.
   */
  async function pressEnter(name: FieldName): Promise<void> {
    const el = field(name);
    const notCancelled = el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    const owner = el.form;
    if (notCancelled && owner) {
      const defaultButton = owner.querySelector<HTMLButtonElement>('button:not([type]), button[type="submit"]');
      if (!defaultButton) owner.requestSubmit();
      else if (!defaultButton.disabled) defaultButton.click();
    }
    fixture.detectChanges();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    TestBed.resetTestingModule();
    actions = {
      deleteDraft: vi.fn().mockResolvedValue(undefined),
      getDraft: vi.fn(),
      saveDraft: vi.fn(),
      sendEmail: vi.fn().mockResolvedValue({ id: 'sent-1' }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailActionsStore, useValue: actions },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, {
      remove: { imports: [QuillModule] },
      add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    fixture = TestBed.createComponent(ComposeEmailComponent);
    host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it.each(['To', 'Cc', 'Bcc', 'Subject'] as const)('does not send when Enter is pressed in %s', async (name) => {
    // A sendable email, so nothing but the Enter rule stands between the key press and a send.
    await type('To', 'ada@example.org');
    await type('Cc', 'grace@example.org');
    await type('Bcc', 'mary@example.org');
    await type('Subject', 'Volunteer shift');
    expect(sendButton().disabled).toBe(false);

    await pressEnter(name);

    expect(actions.sendEmail).not.toHaveBeenCalled();
  });

  it('keeps Send disabled until To has an address, and says so', async () => {
    expect(sendButton().disabled).toBe(true);
    expect(sendBlockText()).toBe('Add at least one email address in To to send.');

    // Separators alone are not a recipient.
    await type('To', ' , ; ');

    expect(sendButton().disabled).toBe(true);
    expect(sendBlockText()).toBe('Add at least one email address in To to send.');
  });

  it('keeps Send disabled for an entry that is not an email address, and names it', async () => {
    await type('To', 'not-an-address');

    expect(sendButton().disabled).toBe(true);
    expect(sendBlockText()).toBe('“not-an-address” in To is not a valid email address. Correct it to send.');
    expect(field('To').getAttribute('aria-invalid')).toBe('true');

    sendButton().click();
    await fixture.whenStable();
    expect(actions.sendEmail).not.toHaveBeenCalled();
  });

  it('keeps Send disabled for one invalid entry among valid ones', async () => {
    await type('To', 'ada@example.org; grace@; mary@example.org');

    expect(sendButton().disabled).toBe(true);
    expect(sendBlockText()).toBe('“grace@” in To is not a valid email address. Correct it to send.');
  });

  it.each(['Cc', 'Bcc'] as const)('keeps Send disabled for an invalid entry in %s', async (name) => {
    await type('To', 'ada@example.org');
    await type(name, 'grace@example.org, somebody');

    expect(sendButton().disabled).toBe(true);
    expect(sendBlockText()).toBe(`“somebody” in ${name} is not a valid email address. Correct it to send.`);
    expect(field(name).getAttribute('aria-invalid')).toBe('true');
    expect(field('To').getAttribute('aria-invalid')).toBeNull();
  });

  it('lists every invalid entry when there are several', async () => {
    await type('To', 'ada@example.org, grace@');
    await type('Bcc', 'somebody');

    expect(sendButton().disabled).toBe(true);
    expect(sendBlockText()).toBe(
      'These are not valid email addresses: “grace@” in To, “somebody” in Bcc. Correct them to send.',
    );
  });

  it('enables Send for valid addresses, and one click sends once', async () => {
    await type('To', 'ada@example.org; grace@example.org, ');
    await type('Cc', 'mary@example.org');
    await type('Subject', 'Volunteer shift');

    expect(sendButton().disabled).toBe(false);
    expect(sendBlockText()).toBeNull();

    sendButton().click();
    await fixture.whenStable();

    expect(actions.sendEmail).toHaveBeenCalledTimes(1);
    expect(actions.sendEmail).toHaveBeenCalledWith({
      to: ['ada@example.org', 'grace@example.org'],
      cc: ['mary@example.org'],
      bcc: [],
      subject: 'Volunteer shift',
      html: '',
      attachments: [],
    });
  });
});
