import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { AuthService } from '@frontend/auth/auth-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { ConfirmDialogService as SharedDialogService } from '../../../../services/shared-dialog.service';
import { EmailsService } from '../../services/emails-service';
import { EmailActionsStore } from '../../services/store/email-actions.store';
import { EmailStateStore } from '../../services/store/email-state.store';
import { EmailsStore } from '../../services/store/emailstore';
import { ComposeEmailComponent } from '../email-compose/email-compose';
import { EmailClient } from './email-client';
import { PlanNotice } from '../../../../shared/components/plan-notice';
import { EmailSelectionStore } from '../../services/store/email-selection.store';

/**
 * Closing one email and opening the next happens before the page redraws. The composer used to be
 * reused, so the first email's files and draft id went out with the second one.
 */
describe('EmailClient', () => {
  let fixture: ComponentFixture<EmailClient>;
  let folderId: ReturnType<typeof signal<string | null>>;
  let getDraft: ReturnType<typeof vi.fn>;
  let toggleBodyExpanded: ReturnType<typeof vi.fn>;
  let loadEmailWithHeaders: ReturnType<typeof vi.fn>;
  const user = signal({ role: 'user', tenant_plan: 'movement' });
  const canWrite = signal(true);
  const selection = { count: signal(0), toggle: vi.fn(), setStatus: vi.fn(), delete: vi.fn(), clear: vi.fn() };

  const composer = (): ComposeEmailComponent =>
    fixture.debugElement.query(By.directive(ComposeEmailComponent)).componentInstance as ComposeEmailComponent;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const attach = () => composer().attachments.set([new File(['x'], 'donors.csv')]);

  beforeEach(async () => {
    user.set({ role: 'user', tenant_plan: 'movement' });
    canWrite.set(true);
    vi.clearAllMocks();
    selection.count.set(0);
    folderId = signal<string | null>(ALL_FOLDERS.DRAFTS);
    getDraft = vi.fn((id: string) => Promise.resolve({ id, to_list: [`${id}@example.org`], subject: `Draft ${id}` }));
    toggleBodyExpanded = vi.fn();
    loadEmailWithHeaders = vi.fn().mockResolvedValue({ body: '<p>Original</p>', header: null });
    const yes = { confirm: vi.fn().mockResolvedValue(true) };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: EmailSelectionStore, useValue: selection },
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([]),
            isBodyExpanded: signal(false),
            currentSelectedEmail: signal({ id: 'e1' }),
            currentSelectedFolderId: folderId,
            selectEmail: vi.fn(),
            toggleBodyExpanded,
            loadEmailWithHeaders,
          },
        },
        { provide: EmailStateStore, useValue: { mobilePanelView: signal('detail') } },
        { provide: EmailsService, useValue: {} },
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: EmailActionsStore, useValue: { getDraft, saveDraft: vi.fn(), deleteDraft: vi.fn() } },
        { provide: ConfirmDialogService, useValue: yes },
        { provide: SharedDialogService, useValue: yes },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: CampaignContextService, useValue: { activeCampaignId: signal('c1') } },
        { provide: AuthService, useValue: { getUserSignal: () => user, getCurrentUser: () => Promise.resolve(null) } },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, { set: { template: '', imports: [] } });
    TestBed.overrideComponent(EmailClient, {
      set: { imports: [ComposeEmailComponent, PlanNotice], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    fixture = TestBed.createComponent(EmailClient);
    await settle();
  });

  it('new email over a new email: the attached file is not carried over', async () => {
    await fixture.componentInstance.newEmail();
    await settle();
    attach();

    await fixture.componentInstance.newEmail();
    await settle();

    expect(composer().attachments()).toEqual([]);
  });

  it('a second draft opened over a first: the attached file is not carried over', async () => {
    await fixture.componentInstance.onEmail({ id: 'd1' } as any);
    await settle();
    attach();

    await fixture.componentInstance.onEmail({ id: 'd2' } as any);
    await settle();

    expect(composer().attachments()).toEqual([]);
    expect(composer().payload().subject).toBe('Draft d2');
  });

  it('a reply opened over a draft does not keep the draft’s id or files', async () => {
    await fixture.componentInstance.onEmail({ id: 'd1' } as any);
    await settle();
    expect(composer()['draftIdSignal']()).toBe('d1');
    attach();

    folderId.set('1');
    await fixture.componentInstance.onReply({ id: 'e1', subject: 'Hello', from_email: 'ada@example.org' } as any);
    await settle();

    expect(composer()['draftIdSignal']()).toBeNull();
    expect(composer().attachments()).toEqual([]);
    expect(composer().payload().to).toBe('ada@example.org');
  });

  describe('reply all', () => {
    const email = { id: 'e1', subject: 'Hello', from_email: 'ada@example.org' } as any;
    const isComposing = (): boolean => fixture.debugElement.query(By.directive(ComposeEmailComponent)) !== null;

    beforeEach(() => folderId.set(ALL_FOLDERS.INBOX));

    it.each([
      ['the original cannot be read', new Error('offline')],
      ['the answer holds no recipients', { body: '', header: null }],
    ])('does not open a reply to the sender alone when %s, and can be tried again', async (_when, answer) => {
      vi.spyOn(console, 'warn').mockImplementation((): void => undefined);
      if (answer instanceof Error) loadEmailWithHeaders.mockRejectedValueOnce(answer);
      else loadEmailWithHeaders.mockResolvedValueOnce(answer);
      await fixture.componentInstance.onReplyAll(email);
      await settle();
      expect(isComposing()).toBe(false);
      const [text, action] = vi.mocked(TestBed.inject(AlertService).showError).mock.calls[0]!;
      expect(text).toBe('We couldn’t load the other recipients, so the reply to all was not opened.');

      loadEmailWithHeaders.mockResolvedValue({
        body: '',
        header: { email: { from_email: 'ada@example.org', to_list: [{ email: 'grace@example.org' }] } },
      });
      action!.run();
      await vi.waitFor(async () => {
        await settle();
        expect(isComposing()).toBe(true);
      });
      expect(composer().payload().to).toBe('ada@example.org, grace@example.org');
    });
  });

  // UX-33: only admins can open the Billing page.
  it.each([
    ['owner', 'See plans'],
    ['user', 'Ask an owner or admin'],
    ['viewer', 'Ask an owner or admin'],
  ])('on a plan without the inbox, tells the role "%s": %s', async (role, text) => {
    user.set({ role, tenant_plan: 'free' });
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.textContent).toContain(text);
    expect(page.querySelector('a[href="/workspace/billing"]') !== null).toBe(role === 'owner');
  });

  it('starts no email for a Viewer who presses c', async () => {
    const pressC = async (): Promise<boolean> => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
      await settle();
      return fixture.debugElement.query(By.directive(ComposeEmailComponent)) !== null;
    };
    canWrite.set(false);
    expect(await pressC()).toBe(false);
    canWrite.set(true);
    expect(await pressC()).toBe(true);
  });

  describe('with emails ticked', () => {
    const press = (key: string, target: HTMLElement = document.body): void => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    };

    beforeEach(() => folderId.set(ALL_FOLDERS.INBOX));

    it('x ticks the open email', () => {
      press('x');
      expect(selection.toggle).toHaveBeenCalledWith('e1');
    });

    it('e and # act on the ticked emails, also while a ticked checkbox has the focus', () => {
      selection.count.set(2);
      const box = document.createElement('input');
      box.type = 'checkbox';
      document.body.appendChild(box);
      press('e', box);
      press('#', box);
      box.remove();
      expect(selection.setStatus).toHaveBeenCalledWith('closed');
      expect(selection.delete).toHaveBeenCalledTimes(1);
    });

    it('does nothing for a Viewer', () => {
      canWrite.set(false);
      selection.count.set(2);
      press('x');
      press('e');
      press('#');
      expect(selection.toggle).not.toHaveBeenCalled();
      expect(selection.setStatus).not.toHaveBeenCalled();
      expect(selection.delete).not.toHaveBeenCalled();
    });
  });

  describe('Enter shortcut', () => {
    const pressEnterOn = (el: HTMLElement): void => {
      document.body.appendChild(el);
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      el.remove();
    };

    it('expands the selected email', () => {
      pressEnterOn(document.createElement('div'));
      expect(toggleBodyExpanded).toHaveBeenCalledTimes(1);
    });

    it('leaves Enter to a focused button', () => {
      pressEnterOn(document.createElement('button'));
      expect(toggleBodyExpanded).not.toHaveBeenCalled();
    });

    it('does nothing while a dialog is open', () => {
      const dialog = document.createElement('dialog');
      dialog.setAttribute('open', '');
      pressEnterOn(dialog);
      expect(toggleBodyExpanded).not.toHaveBeenCalled();
    });
  });
});
