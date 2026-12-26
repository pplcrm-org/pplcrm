import { CUSTOM_ELEMENTS_SCHEMA, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AuthService } from '@frontend/auth/auth-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dashboardRoutes } from '../../../../dashboard.routes';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { ConfirmDialogService as SharedDialogService } from '../../../../services/shared-dialog.service';
import { EmailsService } from '../../services/emails-service';
import { EmailActionsStore } from '../../services/store/email-actions.store';
import { EmailStateStore } from '../../services/store/email-state.store';
import { EmailsStore } from '../../services/store/emailstore';
import { ComposeEmailComponent } from '../email-compose/email-compose';
import { EmailClient } from './email-client';
import { noEmailSelection } from '../../../../testing/no-email-selection';

@Component({ template: 'people' })
class OtherPage {}

/** REVIEW12, F3:INB-3, 9, 11, 13: leaving the inbox, links into it, and answers that load slowly. */
describe('EmailClient on the inbox route', () => {
  let harness: RouterTestingHarness;
  let client: EmailClient;
  const campaign = signal('c1');
  const selected = signal<any>({ id: 'e1' });
  const saveDraft = vi.fn();
  const sendEmail = vi.fn();
  const deleteDraft = vi.fn();
  const confirm = vi.fn();
  const getEmailHeader = vi.fn();
  const loadEmailWithHeaders = vi.fn();
  const composer = () =>
    harness.fixture.debugElement.query(By.directive(ComposeEmailComponent))?.componentInstance as ComposeEmailComponent;
  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const write = () => {
    composer().payload.update((p) => ({ ...p, to: 'ada@example.org' }));
    composer().form.subject().value.set('An hour of work');
    composer().form.subject().markAsDirty();
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    campaign.set('c1');
    selected.set({ id: 'e1' });
    saveDraft.mockResolvedValue({ id: 'd1' });
    deleteDraft.mockResolvedValue(undefined);
    confirm.mockResolvedValue(true);
    loadEmailWithHeaders.mockResolvedValue({ body: '<p>Original</p>', header: null });
    getEmailHeader.mockImplementation((id: string) =>
      Promise.resolve({ email: { id, folder_id: '11', updated_at: '2026-12-01' }, attachments: [] }),
    );
    const inbox = dashboardRoutes.find((r) => r.path === 'inbox')!;
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { ...inbox, loadComponent: undefined, component: EmailClient },
            { path: 'people', component: OtherPage },
          ],
          withComponentInputBinding(),
        ),
        noEmailSelection(),
        {
          provide: EmailsStore,
          useValue: {
            emailsInSelectedFolder: signal([]),
            isBodyExpanded: signal(false),
            currentSelectedEmail: selected,
            currentSelectedFolderId: signal('11'),
            allFolders: () => [{ id: '11' }],
            selectFolder: vi.fn(),
            selectEmail: (e: unknown) => selected.set(e),
            enterInbox: vi.fn().mockImplementation(() => Promise.resolve()),
            loadEmailWithHeaders,
          },
        },
        { provide: EmailStateStore, useValue: { mobilePanelView: signal('detail'), replaceEmail: () => undefined } },
        { provide: EmailsService, useValue: { getEmailHeader } },
        { provide: EmailActionsStore, useValue: { saveDraft, sendEmail, deleteDraft } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: SharedDialogService, useValue: { confirm } },
        {
          provide: AlertService,
          useValue: { showError: () => undefined, showInfo: () => undefined, showSuccess: () => undefined },
        },
        { provide: CampaignContextService, useValue: { activeCampaignId: campaign } },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ tenant_plan: 'movement' }) } },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, { set: { template: '', imports: [] } });
    TestBed.overrideComponent(EmailClient, {
      set: { imports: [ComposeEmailComponent], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    harness = await RouterTestingHarness.create();
    client = await harness.navigateByUrl('/inbox', EmailClient);
    await settle();
  });

  const keptOrAsked = () => saveDraft.mock.calls.length + confirm.mock.calls.length > 0;

  it('saves the written text as a draft when another email is opened', async () => {
    await client.newEmail();
    await settle();
    write();
    await client.onEmail({ id: 'e2' } as any);
    expect(keptOrAsked()).toBe(true);
  });

  it('saves the written text as a draft when another page is opened (F3:INB-3)', async () => {
    await client.newEmail();
    await settle();
    write();
    await TestBed.inject(Router).navigateByUrl('/people');
    await settle();
    expect(TestBed.inject(Router).url).toBe('/people');
    expect(saveDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: ['ada@example.org'], subject: 'An hour of work' }),
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it('stays on the inbox with the attached files when the user chooses to keep editing', async () => {
    await client.newEmail();
    await settle();
    write();
    composer().attachments.set([new File(['x'], 'plan.pdf')]);
    confirm.mockResolvedValueOnce(false);
    await TestBed.inject(Router).navigateByUrl('/people');
    await settle();
    expect(TestBed.inject(Router).url).toBe('/inbox');
    expect(composer().payload().subject).toBe('An hour of work');
    expect(composer().attachments()).toHaveLength(1);
  });

  it('does not open a reply over another email chosen while it was loading (F3:INB-13)', async () => {
    let answer: (v: unknown) => void = () => undefined;
    loadEmailWithHeaders.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const replying = client.onReply({ id: 'e1', subject: 'First', from_email: 'ada@example.org' } as any);
    await client.onEmail({ id: 'e2', subject: 'Second', from_email: 'bob@example.org' } as any);
    answer({ body: '<p>x</p>', header: null });
    await replying;
    await settle();
    expect(selected().id).toBe('e2');
    expect(composer()?.payload().to ?? 'no compose window').toBe('no compose window');
  });

  it('opens the email of a second notification link to it (F3:INB-11)', async () => {
    await harness.navigateByUrl('/inbox?email=5');
    await settle();
    await vi.waitFor(() => expect(selected().id).toBe('5'));
    await client.onEmail({ id: '6' } as any);
    await harness.navigateByUrl('/inbox?email=5');
    await settle();
    expect(selected().id).toBe('5');
  });

  it('leaves no draft of an email that was being sent when the user left (F3:INB-9)', async () => {
    const drafts = new Set<string>();
    let sent: () => void = () => undefined;
    let saved: () => void = () => undefined;
    sendEmail.mockReturnValue(new Promise<void>((r) => (sent = r)));
    saveDraft.mockImplementation(() => new Promise((r) => (saved = () => (drafts.add('d1'), r({ id: 'd1' })))));
    deleteDraft.mockImplementation((id: string) => (drafts.delete(id), Promise.resolve()));
    await client.newEmail();
    await settle();
    write();
    const sending = composer().onSend();
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(1));
    const leaving = client.onEmail({ id: 'e2' } as any);
    await Promise.resolve();
    sent();
    await sending;
    saved();
    await leaving;
    await settle();
    expect([...drafts]).toEqual([]);
  });

  it('leaves at once when nothing is being written', async () => {
    await TestBed.inject(Router).navigateByUrl('/people');
    expect(TestBed.inject(Router).url).toBe('/people');
    expect(keptOrAsked()).toBe(false);
  });

  it('stays on the inbox when the draft cannot be saved', async () => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    saveDraft.mockRejectedValue(new Error('no'));
    await client.newEmail();
    await settle();
    write();
    await TestBed.inject(Router).navigateByUrl('/people');
    expect(TestBed.inject(Router).url).toBe('/inbox');
    expect(composer().payload().subject).toBe('An hour of work');
  });

  it('removes the email from the address once it is open, so Back returns to the page before the link', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/people');
    await router.navigateByUrl('/inbox?email=5');
    await settle();
    await vi.waitFor(() => expect(router.url).toBe('/inbox'));
    expect(selected().id).toBe('5');
  });

  it('opens the folder a link names, each time the link is followed', async () => {
    const router = TestBed.inject(Router);
    const { selectFolder } = TestBed.inject(EmailsStore) as unknown as { selectFolder: ReturnType<typeof vi.fn> };
    for (const times of [1, 2]) {
      await router.navigateByUrl('/inbox?folder=unassigned');
      await settle();
      await vi.waitFor(() => expect(router.url).toBe('/inbox'));
      expect(selectFolder).toHaveBeenCalledTimes(times);
    }
    expect(selectFolder).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Unassigned' }));
  });

  it('keeps the open folder when a link names one that does not exist', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/inbox?folder=nothing');
    await settle();
    await vi.waitFor(() => expect(router.url).toBe('/inbox'));
    expect(TestBed.inject(EmailsStore).selectFolder).not.toHaveBeenCalled();
  });

  it.each(['onReplyAll', 'onForward'] as const)('%s stops too when another email was chosen', async (action) => {
    let answer: (v: unknown) => void = () => undefined;
    loadEmailWithHeaders.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const answering = client[action]({ id: 'e1', subject: 'First', from_email: 'ada@example.org' } as any);
    await client.onEmail({ id: 'e2' } as any);
    answer({ body: '<p>x</p>', header: null });
    await answering;
    await settle();
    expect(composer()).toBeUndefined();
  });

  it('opens the reply when the email being answered became the selected one meanwhile', async () => {
    let answer: (v: unknown) => void = () => undefined;
    loadEmailWithHeaders.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const replying = client.onReply({ id: 'e2', subject: 'Second', from_email: 'bob@example.org' } as any);
    await client.onEmail({ id: 'e2' } as any);
    answer({ body: '<p>x</p>', header: null });
    await replying;
    await settle();
    expect(composer().payload().to).toBe('bob@example.org');
  });

  it('keeps a new email that was opened while a reply was loading', async () => {
    let answer: (v: unknown) => void = () => undefined;
    loadEmailWithHeaders.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const replying = client.onReply({ id: 'e1', from_email: 'ada@example.org' } as any);
    await client.newEmail();
    await settle();
    write();
    answer({ body: '<p>x</p>', header: null });
    await replying;
    await settle();
    expect(composer().payload().subject).toBe('An hour of work');
  });
});
