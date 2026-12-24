import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AuthService } from '@frontend/auth/auth-service';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { dashboardRoutes } from '../../../../dashboard.routes';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { ConfirmDialogService as SharedDialogService } from '../../../../services/shared-dialog.service';
import { EmailsService } from '../../services/emails-service';
import { ComposeEmailComponent } from '../email-compose/email-compose';
import { ComposeSender } from '../email-compose/compose-sender';
import { EmailFolderList } from '../email-folder-list/email-folder-list';
import { EmailClient } from './email-client';

const ELECTION = '1';
const OFFICE = '2';
const FOLDERS = [{ id: '11', name: 'Inbox', is_default: true, email_count: 1 }];
const MAILBOX: Record<string, string> = { [ELECTION]: 'election@example.org', [OFFICE]: 'office@example.org' };

/** A tRPC procedure that answers `value`. */
const answers = (value: unknown) => ({
  query: vi.fn(() => Promise.resolve(value)),
  mutate: vi.fn(() => Promise.resolve(value)),
});

/**
 * An Admin opens an email through a link (a notification, a person's Emails tab, the overdue page)
 * while another campaign is selected, and answers it (A04-1). The answer belongs to the campaign
 * whose mailbox received the email. The real services and stores; only tRPC and fetch are replaced.
 */
describe('answering an email of a campaign that is not selected', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function open(emailCampaign: string, sendStatus = 200) {
    const email = {
      id: '5',
      campaign_id: emailCampaign,
      folder_id: '11',
      updated_at: '2026-12-01',
      subject: 'Pothole',
      from_email: 'voter@example.org',
      to_list: [{ email: MAILBOX[emailCampaign] }, { email: 'friend@example.org' }],
    };
    const checkRecipients = answers({ doNotContact: [] });
    const emails: Record<string, unknown> = {
      getEmailHeader: answers({ email, comments: [], attachments: [], person: null }),
      getEmailWithHeaders: answers({ body: { body_html: '<p>Original</p>' }, header: { email } }),
      getFoldersWithCounts: answers(FOLDERS),
      getFolders: answers(FOLDERS),
      checkRecipients,
    };
    const api = {
      campaigns: {
        getContext: answers({
          campaigns: [
            { id: ELECTION, name: 'Spring election', status: 'active' },
            { id: OFFICE, name: 'Riverside office', status: 'active' },
          ],
          active_campaign_id: ELECTION,
        }),
      },
      emails: new Proxy(emails, { get: (known, name) => (typeof name === 'string' && known[name]) || answers([]) }),
      googleSync: {
        getConnectionStatus: {
          query: ({ campaignId }: { campaignId: string }) =>
            Promise.resolve({ connected: true, googleEmail: MAILBOX[campaignId] }),
        },
      },
      msSync: { getConnectionStatus: answers({ connected: false }) },
    };
    const posts: { route: string; form: FormData }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        if (init.body instanceof FormData) posts.push({ route: url.split('/').pop() ?? '', form: init.body });
        const body =
          sendStatus === 200
            ? { status: 'success', data: { id: '9' } }
            : { status: 'error', message: 'Refused.', data: { draftId: '9' } };
        return Promise.resolve(new Response(JSON.stringify(body), { status: sendStatus }));
      }),
    );
    const alerts = { showError: vi.fn(), showInfo: vi.fn(), showSuccess: vi.fn(), show: vi.fn() };
    const dialogs = { confirm: vi.fn(() => Promise.resolve(true)) };
    const inbox = dashboardRoutes.find((r) => r.path === 'inbox');
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ ...inbox, loadComponent: undefined, component: EmailClient }], withComponentInputBinding()),
        provideTanStackQuery(() => new QueryClient()),
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: SharedDialogService, useValue: dialogs },
        { provide: AlertService, useValue: alerts },
        {
          provide: AuthService,
          useValue: {
            getUserSignal: () => signal({ tenant_plan: 'movement', email: 'admin@example.org' }),
            getCurrentUser: () => Promise.resolve(null),
          },
        },
      ],
    });
    TestBed.overrideComponent(ComposeEmailComponent, {
      set: {
        template: '<pc-compose-sender [campaignId]="campaignId()"></pc-compose-sender>',
        imports: [ComposeSender],
      },
    });
    TestBed.overrideComponent(EmailFolderList, { set: { template: '', imports: [] } });
    TestBed.overrideComponent(EmailClient, {
      set: { imports: [ComposeEmailComponent, EmailFolderList], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    Object.assign(TestBed.inject(CampaignContextService), { api });
    Object.assign(TestBed.inject(EmailsService), { api });

    const harness = await RouterTestingHarness.create();
    const settle = async () => {
      harness.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 30));
      harness.detectChanges();
    };
    const client = await harness.navigateByUrl('/inbox?email=5', EmailClient);
    await settle();
    await vi.waitFor(() => expect(client.selectedEmail()?.id).toBe('5'));
    await settle();
    const composer = (): ComposeEmailComponent =>
      harness.fixture.debugElement.query(By.directive(ComposeEmailComponent)).componentInstance;
    const answer = async (how: 'onReply' | 'onReplyAll' | 'onForward') => {
      const selected = client.selectedEmail();
      if (!selected) throw new Error('No email is selected');
      await client[how](selected);
      await settle();
      composer().payload.update((p) => ({ ...p, to: p.to || 'colleague@example.org' }));
    };
    const pageText = () => (harness.fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
    return { answer, composer, posts, alerts, checkRecipients, pageText };
  }

  it.each([
    ['a reply', 'onReply', 'inReplyToEmailId'],
    ['a reply to all', 'onReplyAll', 'inReplyToEmailId'],
    ['a forward', 'onForward', 'forwardOfEmailId'],
  ] as const)('sends %s for the campaign of the email', async (_what, how, link) => {
    const { answer, composer, posts, checkRecipients } = await open(OFFICE);
    await answer(how);
    await composer().onSend();
    const send = posts.find((p) => p.route === 'send');
    expect([send?.form.get('campaignId'), send?.form.get(link)]).toEqual([OFFICE, '5']);
    expect(checkRecipients.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ campaignId: OFFICE }),
      expect.anything(),
    );
  });

  it('leaves the mailbox of the campaign of the email out of a reply to all', async () => {
    const { answer, composer } = await open(OFFICE);
    await answer('onReplyAll');
    const { to, cc } = composer().payload();
    expect(`${to}, ${cc}`).toContain('friend@example.org');
    expect(`${to}, ${cc}`).not.toContain(MAILBOX[OFFICE]);
  });

  it('names the mailbox and the campaign that the answer leaves from', async () => {
    const { answer, pageText } = await open(OFFICE);
    await answer('onReply');
    expect(pageText()).toContain('From mailbox office@example.org of the campaign Riverside office');
  });

  it('saves the draft in the campaign of the email and says where it is, once', async () => {
    const { answer, composer, posts, alerts } = await open(OFFICE);
    await answer('onReply');
    await composer().saveDraft();
    await composer().saveDraft();
    expect(posts.map((p) => [p.route, p.form.get('campaignId')])).toEqual([
      ['drafts', OFFICE],
      ['drafts', OFFICE],
    ]);
    expect(alerts.showInfo).toHaveBeenCalledExactlyOnceWith(
      'Your draft is in the campaign “Riverside office”. Select that campaign to find it in Drafts.',
    );
  });

  it('says where the draft of a refused answer is', async () => {
    const { answer, composer, alerts } = await open(OFFICE, 400);
    await answer('onReply');
    await composer().onSend();
    expect(alerts.showError).toHaveBeenCalledWith('Refused.');
    expect(alerts.showInfo).toHaveBeenCalledWith(expect.stringContaining('“Riverside office”'));
  });

  it('control: an email of the selected campaign', async () => {
    const { answer, composer, posts, alerts } = await open(ELECTION);
    await answer('onReply');
    await composer().saveDraft();
    await composer().onSend();
    expect(posts.map((p) => p.form.get('campaignId'))).toEqual([ELECTION, ELECTION]);
    expect(alerts.showInfo).not.toHaveBeenCalled();
  });
});
