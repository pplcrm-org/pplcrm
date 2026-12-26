import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { RichTextEditor } from '@uxcommon/components/rich-text-editor/rich-text-editor';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { EmailsService } from '../../services/emails-service';
import { EmailActionsStore, SENT_BUT_NOT_REFRESHED_MESSAGE } from '../../services/store/email-actions.store';
import { EmailCacheStore } from '../../services/store/email-cache.store';
import { EmailFoldersStore } from '../../services/store/email-folders.store';
import { EmailStateStore } from '../../services/store/email-state.store';
import { ComposeEmailComponent } from './email-compose';

/** The input a visible label names. */
function fieldLabelled(host: HTMLElement, name: string): HTMLInputElement | null {
  const label = Array.from(host.querySelectorAll('label')).find((l) => l.textContent?.trim() === name);
  return label ? host.querySelector<HTMLInputElement>(`[id="${label.htmlFor}"]`) : null;
}

/**
 * onSend must not lose the user's message: the composer closes only after the
 * send actually succeeded, and stays open (content intact) when it fails.
 * The rich-text editor is irrelevant to that logic, so the template is stubbed out.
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
    // The real template mounts the rich-text editor; onSend never touches the DOM.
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

  // REVIEW12, F3:INB-9
  describe('left while the email is being sent', () => {
    let accept: () => void;
    let refuse: (e: Error) => void;
    let showInfo: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      actions.saveDraft.mockResolvedValue({ id: 'd1' });
      actions.sendEmail.mockReturnValueOnce(
        new Promise<void>((resolve, reject) => {
          accept = resolve;
          refuse = reject;
        }),
      );
      showInfo = vi.spyOn(TestBed.inject(AlertService), 'showInfo').mockImplementation((): void => undefined);
      component.payload.set({ ...payload });
      component.form.subject().markAsDirty();
      component.attachments.set([new File(['x'], 'plan.pdf')]);
    });

    it('may close at once, saves no draft, and does not close the window that follows it', async () => {
      const sending = component.onSend();
      await expect(component.confirmLeave()).resolves.toBe(true);
      accept();
      await sending;

      expect(actions.saveDraft).not.toHaveBeenCalled();
      expect(finished).not.toHaveBeenCalled();
      expect(TestBed.inject(ConfirmDialogService).confirm).not.toHaveBeenCalled();
    });

    it('keeps the text in a draft when the send then fails', async () => {
      const sending = component.onSend();
      await component.confirmLeave();
      refuse(new Error('smtp down'));
      await sending;

      expect(actions.saveDraft).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ subject: 'Volunteer shift', html: '<p>See you Saturday.</p>' }),
      );
      expect(showInfo).toHaveBeenCalledExactlyOnceWith('Your message is in Drafts, without its attached files.');
    });

    it('removes a draft that was saved during the send', async () => {
      const sending = component.onSend();
      const saving = component.saveDraft();
      accept();
      await Promise.all([sending, saving]);
      expect(actions.deleteDraft).toHaveBeenCalledExactlyOnceWith('d1');
      expect(finished).toHaveBeenCalledTimes(1);
    });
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

/** A Reply / Reply all names the email it answers, so the send joins that conversation. */
describe('ComposeEmailComponent: replies carry the original email', () => {
  let actions: {
    getDraft: ReturnType<typeof vi.fn>;
    saveDraft: ReturnType<typeof vi.fn>;
    sendEmail: ReturnType<typeof vi.fn>;
  };
  let fixture: ComponentFixture<ComposeEmailComponent>;

  beforeEach(() => {
    TestBed.resetTestingModule();
    actions = {
      getDraft: vi.fn(),
      saveDraft: vi.fn().mockResolvedValue({ id: 'd-9' }),
      sendEmail: vi.fn().mockResolvedValue({ id: 'sent-1' }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailActionsStore, useValue: actions },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, { set: { template: '', imports: [] } });
    fixture = TestBed.createComponent(ComposeEmailComponent);
  });

  it('sends the replied-to email id and the reply-all flag', async () => {
    fixture.componentRef.setInput('initial', {
      to: 'ada@example.org',
      subject: 'Re: Shift',
      inReplyTo: { emailId: '42', replyAll: true },
    });
    fixture.detectChanges();

    await fixture.componentInstance.onSend();

    expect(actions.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ inReplyToEmailId: '42', replyAll: true, subject: 'Re: Shift' }),
    );
  });

  it('sends a new email without a link', async () => {
    fixture.componentRef.setInput('initial', { to: 'ada@example.org', subject: 'Hello' });
    fixture.detectChanges();

    await fixture.componentInstance.onSend();

    const sent = actions.sendEmail.mock.calls[0]?.[0];
    expect(sent).not.toHaveProperty('inReplyToEmailId');
    expect(sent).not.toHaveProperty('replyAll');
    expect(sent).not.toHaveProperty('forwardOfEmailId');
  });

  it('sends a forward with the forwarded email id, not as a reply', async () => {
    fixture.componentRef.setInput('initial', { to: 'ada@example.org', subject: 'Fwd: Shift', forwardOf: '42' });
    fixture.detectChanges();

    await fixture.componentInstance.onSend();

    const sent = actions.sendEmail.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ forwardOfEmailId: '42' });
    expect(sent).not.toHaveProperty('inReplyToEmailId');
  });

  it('saves the link with a draft, and restores it when the draft is reopened', async () => {
    fixture.componentRef.setInput('initial', {
      to: 'ada@example.org',
      inReplyTo: { emailId: '42', replyAll: true },
    });
    fixture.detectChanges();
    await fixture.componentInstance.saveDraft();
    expect(actions.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({ answering: { emailId: '42', kind: 'reply-all' } }),
    );

    actions.getDraft.mockResolvedValue({
      id: 'd-9',
      to_list: ['ada@example.org'],
      subject: 'Re: Shift',
      answering: { emailId: '42', kind: 'reply-all' },
    });
    await fixture.componentInstance.loadDraft('d-9');
    await fixture.componentInstance.onSend();

    expect(actions.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ inReplyToEmailId: '42', replyAll: true, draftId: 'd-9' }),
    );
  });

  it('sends a reopened draft for the campaign it is stored in', async () => {
    actions.getDraft.mockResolvedValue({ id: 'd-9', campaign_id: '7', to_list: ['ada@example.org'] });
    await fixture.componentInstance.loadDraft('d-9');
    await fixture.componentInstance.onSend();

    expect(actions.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ campaignId: '7', draftId: 'd-9' }));
  });

  it('drops the link when a saved draft that answers nothing is opened in its place', async () => {
    fixture.componentRef.setInput('initial', {
      to: 'ada@example.org',
      inReplyTo: { emailId: '42', replyAll: false },
    });
    fixture.detectChanges();
    actions.getDraft.mockResolvedValue({ id: 'd-1', to_list: ['ada@example.org'], subject: 'Re: Shift' });
    await fixture.componentInstance.loadDraft('d-1');

    await fixture.componentInstance.onSend();

    expect(actions.sendEmail.mock.calls[0]?.[0]).not.toHaveProperty('inReplyToEmailId');
  });
});

/**
 * The compose window as the user meets it: the real template, with only the rich-text
 * editor element left unrendered (it plays no part here).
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
    markAnsweredDone: ReturnType<typeof vi.fn>;
    saveDraft: ReturnType<typeof vi.fn>;
    sendEmail: ReturnType<typeof vi.fn>;
  };
  let fixture: ComponentFixture<ComposeEmailComponent>;
  let host: HTMLElement;

  type FieldName = 'To' | 'Cc' | 'Bcc' | 'Subject';

  function field(name: FieldName): HTMLInputElement {
    const el = fieldLabelled(host, name);
    if (!el) throw new Error(`No ${name} field in the compose window`);
    return el;
  }

  function button(name: string): HTMLButtonElement | undefined {
    return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === name);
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
    if (!fieldLabelled(host, name)) {
      button(name)?.click();
      fixture.detectChanges();
      await fixture.whenStable();
    }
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
      markAnsweredDone: vi.fn().mockResolvedValue(undefined),
      saveDraft: vi.fn(),
      sendEmail: vi.fn().mockResolvedValue({ id: 'sent-1' }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailsService, useValue: { suggestRecipients: vi.fn().mockResolvedValue([]) } },
        { provide: EmailActionsStore, useValue: actions },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, {
      remove: { imports: [RichTextEditor] },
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

  it('shows Cc and Bcc only when they are asked for, or hold an address', async () => {
    expect(fieldLabelled(host, 'Cc')).toBeNull();
    button('Cc')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(field('Cc'));
    expect(button('Cc')).toBeUndefined();

    fixture.componentRef.setInput('initial', { to: 'ada@example.org', bcc: 'mary@example.org' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(field('Bcc').value).toBe('mary@example.org');
  });

  it('offers "Send and mark done" for a reply only, and closes the answered email after the send', async () => {
    fixture.componentRef.setInput('initial', { to: 'ada@example.org', forwardOf: '41' });
    fixture.detectChanges();
    expect(button('Send and mark done')).toBeUndefined();

    fixture.componentRef.setInput('initial', { to: 'ada@example.org', inReplyTo: { emailId: '42', replyAll: false } });
    fixture.detectChanges();
    button('Send and mark done')!.click();
    await vi.waitFor(() => expect(actions.markAnsweredDone).toHaveBeenCalledExactlyOnceWith('42'));
    expect(actions.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('leaves the answered email open when the reply is not sent, or is sent with plain Send', async () => {
    fixture.componentRef.setInput('initial', { to: 'ada@example.org', inReplyTo: { emailId: '42', replyAll: false } });
    fixture.detectChanges();
    actions.sendEmail.mockRejectedValueOnce(new Error('refused'));
    await fixture.componentInstance.onSend({ markDone: true });
    await fixture.componentInstance.onSend();
    expect(actions.sendEmail).toHaveBeenCalledTimes(2);
    expect(actions.markAnsweredDone).not.toHaveBeenCalled();
  });

  it('on a phone, closes the recipients row for a reply and opens it for an email without a recipient', async () => {
    const width = window.innerWidth;
    window.innerWidth = 390;
    try {
      fixture.componentRef.setInput('initial', { to: 'ada@example.org', subject: 'Re: Shift' });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(fieldLabelled(host, 'To')).toBeNull();
      expect(host.textContent).toContain('ada@example.org · Re: Shift');

      fixture.componentRef.setInput('initial', { subject: 'Fwd: Shift' });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(field('Subject').value).toBe('Fwd: Shift');
    } finally {
      window.innerWidth = width;
    }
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

/**
 * The compose window joined to the real EmailActionsStore; only the server (EmailsService) and
 * the folder reloads (EmailFoldersStore) are fakes. This is the whole path a press of Send takes.
 *
 * COM-2 (REVIEW8.md): the reload of the folder list that follows a send used to share one
 * try/catch with the send. When the reload failed, the user was told the send had failed and the
 * window stayed open, so a second press of Send delivered the email twice.
 */
describe('ComposeEmailComponent with the real store: a send followed by a folder reload', () => {
  let alerts: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
  let component: ComposeEmailComponent;
  let finished: ReturnType<typeof vi.fn>;
  let folders: {
    currentSelectedFolderId: ReturnType<typeof vi.fn>;
    refreshFolder: ReturnType<typeof vi.fn>;
    refreshFolderCounts: ReturnType<typeof vi.fn>;
  };
  let svc: {
    deleteDraft: ReturnType<typeof vi.fn>;
    sendEmail: ReturnType<typeof vi.fn>;
    syncEmails: ReturnType<typeof vi.fn>;
  };

  const written = {
    to: 'ada@example.org',
    cc: '',
    bcc: '',
    subject: 'Volunteer shift',
    html: '<p>See you Saturday.</p>',
  };

  /** Lets the reload that the store started after the send (and does not await) run to its end. */
  const letReloadFinish = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    // The store schedules a mailbox sync four seconds after a send; fake timers keep it from
    // running after the test has ended.
    vi.useFakeTimers();
    // A failed reload is logged with console.error by design; keep it out of the test output.
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);

    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    folders = {
      currentSelectedFolderId: vi.fn(() => 'inbox'),
      refreshFolder: vi.fn().mockResolvedValue(undefined),
      refreshFolderCounts: vi.fn().mockResolvedValue(undefined),
    };
    svc = {
      deleteDraft: vi.fn().mockResolvedValue(undefined),
      sendEmail: vi.fn().mockResolvedValue({ id: 'sent-1' }),
      syncEmails: vi.fn().mockResolvedValue({ failedProviders: [], needsReconnect: false }),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        EmailActionsStore,
        EmailStateStore,
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        { provide: EmailCacheStore, useValue: {} },
        { provide: EmailFoldersStore, useValue: folders },
        { provide: EmailsService, useValue: svc },
      ],
    });
    // The real template mounts the rich-text editor; onSend never touches the DOM.
    TestBed.overrideComponent(ComposeEmailComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ComposeEmailComponent);
    fixture.detectChanges();
    component = fixture.componentInstance;
    finished = vi.fn();
    component.finished.subscribe(finished);
    component.payload.set({ ...written });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['refreshFolder', 'refreshFolderCounts'] as const)(
    'sent, then %s fails: the window closes once, the user is told the email was sent, and no error is shown',
    async (step) => {
      folders[step].mockRejectedValue(new Error('reload failed'));

      await component.onSend();
      await letReloadFinish();

      expect(svc.sendEmail).toHaveBeenCalledTimes(1);
      expect(finished).toHaveBeenCalledTimes(1);
      expect(alerts.showError).not.toHaveBeenCalled();
      expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
      expect(alerts.showSuccess).toHaveBeenCalledWith(SENT_BUT_NOT_REFRESHED_MESSAGE);
      expect(component.sending()).toBe(false);
    },
  );

  it('sent, and the reload never answers: the window still closes once', async () => {
    folders.refreshFolder.mockReturnValue(new Promise<void>(() => undefined));

    await component.onSend();

    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(alerts.showError).not.toHaveBeenCalled();
  });

  it('send refused: the error is shown, the window stays open with what was written, and nothing is reloaded', async () => {
    svc.sendEmail.mockRejectedValue(new TypeError('Failed to fetch'));

    await component.onSend();
    await letReloadFinish();

    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
    expect(finished).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(alerts.showError).toHaveBeenCalledWith('We couldn’t send the email. Try again.');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(folders.refreshFolder).not.toHaveBeenCalled();
    expect(component.payload()).toEqual(written);
    expect(component.sending()).toBe(false); // Send can be pressed again
  });

  it('sent and reloaded: the window closes once, the open folder is reloaded, and no message is shown', async () => {
    await component.onSend();
    await letReloadFinish();

    expect(svc.sendEmail).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(folders.refreshFolder).toHaveBeenCalledWith('inbox');
    expect(folders.refreshFolderCounts).toHaveBeenCalledTimes(1);
    expect(alerts.showError).not.toHaveBeenCalled();
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });
});

describe('ComposeEmailComponent: drag-and-drop attachments', () => {
  let fixture: ComponentFixture<ComposeEmailComponent>;
  let host: HTMLElement;
  let editorBody: HTMLElement;

  const pdf = new File(['%PDF'], 'agenda.pdf', { type: 'application/pdf' });
  const png = new File(['png'], 'photo.png', { type: 'image/png' });

  /** The element the drag handlers are bound to: the compose window's outer element. */
  function panel(): HTMLElement {
    const el = host.firstElementChild;
    if (!(el instanceof HTMLElement)) throw new Error('No compose window');
    return el;
  }

  function dropArea(): Element | null {
    return host.querySelector('[data-testid="compose-drop-area"]');
  }

  /** jsdom has no DataTransfer, so a drag event is a plain bubbling event carrying a stand-in. */
  async function fire(
    target: Element,
    type: 'dragenter' | 'dragleave' | 'dragover' | 'drop',
    files: File[] = [],
    types: string[] = ['Files'],
  ): Promise<Event> {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types, files, dropEffect: 'none' } });
    target.dispatchEvent(event);
    fixture.detectChanges();
    await fixture.whenStable();
    return event;
  }

  beforeEach(async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailsService, useValue: {} },
        { provide: EmailActionsStore, useValue: { getDraft: vi.fn(), saveDraft: vi.fn(), sendEmail: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, {
      remove: { imports: [RichTextEditor] },
      add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    fixture = TestBed.createComponent(ComposeEmailComponent);
    host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
    // The editor is stubbed out; give it the editable text element the real editor renders.
    const editor = host.querySelector('pc-rich-text-editor');
    if (!editor) throw new Error('No editor in the compose window');
    editorBody = document.createElement('div');
    editorBody.className = 'tiptap ProseMirror';
    editorBody.innerHTML = '<p>Hello <strong>there</strong></p>';
    editor.appendChild(editorBody);
  });

  it('adds files dropped on the compose window as attachments', async () => {
    const subject = fieldLabelled(host, 'Subject');
    if (!subject) throw new Error('No Subject field');

    const drop = await fire(subject, 'drop', [pdf, png]);

    expect(fixture.componentInstance.attachments()).toEqual([pdf, png]);
    expect(drop.defaultPrevented).toBe(true); // the browser does not open the file
  });

  it('attaches up to 10 files and names the ones it leaves out', async () => {
    const showError = vi.spyOn(TestBed.inject(AlertService), 'showError');
    const photos = Array.from({ length: 12 }, (_, i) => new File(['x'], `photo-${i + 1}.png`, { type: 'image/png' }));

    await fire(panel(), 'drop', photos.slice(0, 10));
    expect(fixture.componentInstance.attachments()).toEqual(photos.slice(0, 10));
    expect(showError).not.toHaveBeenCalled();

    await fire(panel(), 'drop', photos.slice(10));
    expect(fixture.componentInstance.attachments()).toEqual(photos.slice(0, 10));
    expect(showError).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/up to 10 files.*“photo-11.png”, “photo-12.png”/),
    );
  });

  it('attaches a non-image file dropped on the message text', async () => {
    await fire(editorBody, 'drop', [pdf]);

    expect(fixture.componentInstance.attachments()).toEqual([pdf]);
  });

  it('leaves an image dropped on the message text to the editor, so it is not also attached', async () => {
    await fire(editorBody.querySelector('strong') ?? editorBody, 'drop', [png, pdf]);

    expect(fixture.componentInstance.attachments()).toEqual([pdf]);
  });

  it('shows the drop area while files are dragged over, without flickering across child elements', async () => {
    expect(dropArea()).toBeNull();

    await fire(panel(), 'dragenter');
    const over = await fire(panel(), 'dragover');
    expect(over.defaultPrevented).toBe(true); // required for the browser to allow the drop
    expect(dropArea()).not.toBeNull();

    // Moving onto a child: the child's dragenter fires before the parent's dragleave.
    await fire(editorBody, 'dragenter');
    await fire(panel(), 'dragleave');
    expect(dropArea()).not.toBeNull();

    await fire(editorBody, 'dragleave');
    expect(dropArea()).toBeNull();
  });

  it('hides the drop area after a drop', async () => {
    await fire(panel(), 'dragenter');
    await fire(editorBody, 'dragenter');

    await fire(editorBody, 'drop', [pdf]);

    expect(dropArea()).toBeNull();
  });

  it('ignores drags that carry no files, such as selected text', async () => {
    await fire(editorBody, 'dragenter', [], ['text/plain']);
    const drop = await fire(editorBody, 'drop', [], ['text/plain']);

    expect(dropArea()).toBeNull();
    expect(drop.defaultPrevented).toBe(false); // the editor still moves the text
    expect(fixture.componentInstance.attachments()).toEqual([]);
  });
});

/** Closing, saving, deleting and opening a stored draft. */
describe('ComposeEmailComponent: drafts', () => {
  const stored = { id: 'd1', to_list: ['ada@example.org'], subject: 'Volunteer shift', body_html: '<p>Hi</p>' };
  let actions: Record<'deleteDraft' | 'getDraft' | 'saveDraft' | 'sendEmail', ReturnType<typeof vi.fn>>;
  let dialogs: { choose: ReturnType<typeof vi.fn>; confirm: ReturnType<typeof vi.fn> };
  let alerts: Record<'showError' | 'showInfo' | 'showSuccess', ReturnType<typeof vi.fn>>;
  let fixture: ComponentFixture<ComposeEmailComponent>;
  let host: HTMLElement;
  let finished: ReturnType<typeof vi.fn>;

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function open(draftId: string | null): Promise<void> {
    fixture.componentRef.setInput('draftId', draftId);
    fixture.detectChanges();
    await settle();
  }

  function press(title: string): Promise<void> {
    const el =
      host.querySelector<HTMLButtonElement>(`button[title="${title}"]`) ??
      Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === title);
    if (!el) throw new Error(`No ${title} button`);
    el.click();
    return settle();
  }

  async function typeSubject(value: string): Promise<void> {
    const el = fieldLabelled(host, 'Subject')!;
    el.value = value;
    el.dispatchEvent(new Event('input'));
    await settle();
  }

  const tabWouldWarn = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    actions = {
      deleteDraft: vi.fn().mockResolvedValue(undefined),
      getDraft: vi.fn().mockResolvedValue(stored),
      saveDraft: vi.fn().mockResolvedValue({ id: 'd1' }),
      sendEmail: vi.fn(),
    };
    dialogs = { choose: vi.fn().mockResolvedValue(null), confirm: vi.fn().mockResolvedValue(true) };
    alerts = { showError: vi.fn(), showInfo: vi.fn(), showSuccess: vi.fn() };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailsService, useValue: { suggestRecipients: vi.fn().mockResolvedValue([]) } },
        { provide: EmailActionsStore, useValue: actions },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: AlertService, useValue: alerts },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, {
      remove: { imports: [RichTextEditor] },
      add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    fixture = TestBed.createComponent(ComposeEmailComponent);
    host = fixture.nativeElement as HTMLElement;
    finished = vi.fn();
    fixture.componentInstance.finished.subscribe(finished);
  });

  afterEach(() => vi.restoreAllMocks());

  it('X closes an unchanged draft without a question and keeps it', async () => {
    await open('d1');
    await press('Close');
    expect(finished).toHaveBeenCalledTimes(1);
    expect(dialogs.choose).not.toHaveBeenCalled();
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(actions.deleteDraft).not.toHaveBeenCalled();
  });

  it.each([
    ['save', 1, 1],
    ['discard', 0, 1],
    [null, 0, 0],
  ])('X with unsaved edits asks; the answer %s keeps the stored draft', async (answer, saves, closes) => {
    await open('d1');
    await typeSubject('Changed');
    dialogs.choose.mockResolvedValue(answer);
    await press('Close');
    expect(actions.saveDraft).toHaveBeenCalledTimes(saves);
    expect(finished).toHaveBeenCalledTimes(closes);
    expect(actions.deleteDraft).not.toHaveBeenCalled();
  });

  it('X stays open and says so when the save it was asked for fails', async () => {
    await open('d1');
    await typeSubject('Changed');
    dialogs.choose.mockResolvedValue('save');
    actions.saveDraft.mockRejectedValue(new TypeError('no'));
    await press('Close');
    expect(alerts.showError).toHaveBeenCalledExactlyOnceWith('We couldn’t save your draft. Try again.');
    expect(finished).not.toHaveBeenCalled();
  });

  it('X with only a file attached offers no save, because a draft does not keep files', async () => {
    await open('d1');
    fixture.componentInstance.attachments.set([new File(['x'], 'plan.pdf')]);
    await press('Close');
    expect(dialogs.choose).not.toHaveBeenCalled();
    expect(dialogs.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('do not keep attachments') }),
    );
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('only the bin deletes the stored draft, after a question that says so', async () => {
    await open('d1');
    await press('Delete draft');
    expect(dialogs.confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: 'Delete this draft?', confirmText: 'Delete draft' }),
    );
    expect(actions.deleteDraft).toHaveBeenCalledExactlyOnceWith('d1');
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('reports a delete that failed and stays open', async () => {
    actions.deleteDraft.mockRejectedValue(new TypeError('no'));
    await open('d1');
    await press('Delete draft');
    expect(alerts.showError).toHaveBeenCalledExactlyOnceWith('We couldn’t delete this draft. Try again.');
    expect(finished).not.toHaveBeenCalled();
  });

  it('has no bin for an email that is not stored', async () => {
    await open(null);
    expect(host.querySelector('button[title="Delete draft"]')).toBeNull();
  });

  it('says that the draft is saved, and closing the tab no longer warns', async () => {
    await open('d1');
    await typeSubject('Changed');
    expect(tabWouldWarn()).toBe(true);
    await press('Save draft');
    expect(alerts.showSuccess).toHaveBeenCalledExactlyOnceWith('Draft saved.');
    expect(tabWouldWarn()).toBe(false);
  });

  it('says so when leaving for another email saves the draft', async () => {
    await open('d1');
    await typeSubject('Changed');
    await expect(fixture.componentInstance.confirmLeave()).resolves.toBe(true);
    expect(alerts.showSuccess).toHaveBeenCalledExactlyOnceWith('Draft saved.');
  });

  it('still warns about what was typed while the draft was being saved', async () => {
    let saved: (value: { id: string }) => void = () => undefined;
    actions.saveDraft.mockReturnValue(new Promise((resolve) => (saved = resolve)));
    await open('d1');
    await typeSubject('Changed');
    await press('Save draft');
    await typeSubject('Changed again');
    saved({ id: 'd1' });
    await settle();
    expect(tabWouldWarn()).toBe(true);
  });

  it('shows a draft that cannot be opened as failed, not as an empty email, and tries again', async () => {
    actions.getDraft.mockRejectedValueOnce(new TypeError('no'));
    await open('d1');
    expect(host.textContent).toContain('We couldn’t open this draft.');
    expect(fieldLabelled(host, 'Subject')).toBeNull();
    expect(host.querySelector('button[title="Save draft"]')).toBeNull();

    await press('Try again');
    expect(fieldLabelled(host, 'Subject')?.value).toBe('Volunteer shift');
  });

  it('can be closed when the draft cannot be opened', async () => {
    actions.getDraft.mockRejectedValue(new TypeError('no'));
    await open('d1');
    await press('Close');
    expect(finished).toHaveBeenCalledTimes(1);
  });
});
