import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../auth/auth-service';
import { CompanionSettingsDialog } from '@experiences/canvassing/ui/companion-settings-dialog';
import { FormViewComponent } from '@experiences/forms/ui/form-view';
import { FormsPageComponent } from '@experiences/forms/ui/forms-page';
import { FundraisingFormComponent } from '@experiences/fundraising/ui/fundraising-form';
import { HouseholdDoNotContact } from '@experiences/households/ui/household-do-not-contact';
import { ListForm } from '@experiences/lists/ui/list-form';
import { ListView } from '@experiences/lists/ui/list-view';
import { NewsletterAddComponent } from '@experiences/newsletters/ui/newsletter-add';
import { NewsletterDetailComponent } from '@experiences/newsletters/ui/newsletter-detail';
import { NewslettersPage } from '@experiences/newsletters/ui/newsletters-page';
import { DonationsPeriodsCardComponent } from '@experiences/settings/donations/parts/donations-periods-card';
import { DonationsSettingsState } from '@experiences/settings/donations/donations-settings.state';
import { PersonalSettingsDialog } from '@experiences/settings/personal-settings-dialog/personal-settings-dialog';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { TagAdminActions } from '@experiences/tags/ui/tag-admin-actions';
import { TaskView } from '@experiences/tasks/ui/task-view';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { EMPTY } from 'rxjs';
import superjson from 'superjson';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TokenService } from './api/token-service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

const REFUSAL = 'The server says exactly why.';
/** Longer than the answers above take to reach the page. */
const SETTLE_MS = 20;
const TASK = { id: 't1', name: 'Call Ana', status: 'todo' };
const NEWSLETTER = { id: '7', name: 'June', subject: 'June', total_recipients: 10, send_offset: 0 };
const FORM = { id: '5', name: 'Signup', status: 'draft', submission_count: 0, fields: [] };
const NONE = { total: 0, rows: [], reasons: [], hard: 0, soft: 0, dropped: 0 };
const REPORT = {
  unique_clickers: 2,
  bounces: NONE,
  unsubscribes: NONE,
  spam_reports: NONE,
  previous_sends: [],
  audience: { lists: [], overlap_removed: 0, suppressed_skipped: 0 },
  timeline: [],
  top_links: [],
  most_engaged: [],
};
const PERIOD = { id: 'p1', name: '2027', is_active: true, start_date: '2027-01-01', end_date: null };

/** Private and protected members are reached by name: these tests press the page's own buttons. */
type Page = Record<string, any>;

/**
 * The shared request code shows the message of a failed request. A page that shows it too made one
 * refused action look like two failures: "×2" when the words were the same, two messages when not.
 * Only the network is replaced here: the services, the request code and the messages are the real ones.
 */
describe('an action the server refuses once', () => {
  const originalFetch = globalThis.fetch;
  let refused: string;
  let sent: string[];
  let deleteRefusal: string | null;
  let activeCampaignId: string | null;
  const confirm = vi.fn();

  beforeEach(() => {
    sent = [];
    deleteRefusal = null;
    activeCampaignId = '1';
    confirm.mockReset().mockResolvedValue(true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const token = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 }));
    globalThis.fetch = vi.fn((url: string | URL | Request) => {
      const path = new URL(String(url), 'http://localhost').pathname.split('/').pop() ?? '';
      sent.push(path);
      if (path === refused) {
        const error = { message: REFUSAL, code: -32009, data: { code: 'CONFLICT', httpStatus: 409 } };
        return Promise.resolve(reply(409, { error: { json: error } }));
      }
      return Promise.resolve(reply(200, { result: { data: superjson.serialize(answer(path)) } }));
    }) as typeof globalThis.fetch;

    const user = { id: '1', first_name: 'Ana', email: 'ana@example.com', role: 'owner', tenant_slug: 't' };
    TestBed.configureTestingModule({
      providers: [
        { provide: TokenService, useValue: { getAuthToken: () => `h.${token}.s`, clearAll: vi.fn() } },
        {
          provide: AuthService,
          useValue: { getUser: () => user, getUserSignal: () => signal(user), getCurrentUser: async () => user },
        },
        {
          provide: ConfirmDialogService,
          useValue: {
            confirm,
            prompt: async () => 'another name',
            choose: async ({ choices }: { choices: { value: unknown }[] }) => choices[0]?.value,
          },
        },
        {
          provide: SettingsService,
          useValue: {
            load: async () => ({}),
            getValue: (_key: string, fallback: unknown) => fallback,
            snapshotSignal: signal({ 'organization.address': '1 Main St' }),
          },
        },
        { provide: DonationsSettingsState, useClass: DonationsSettingsState },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/', events: EMPTY } },
        {
          provide: ActivatedRoute,
          useValue: {
            ...NO_ADDRESS_PARAMS,
            snapshot: { paramMap: { get: () => null }, queryParamMap: { get: () => null }, data: {} },
          },
        },
      ],
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function reply(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }

  function answer(path: string): unknown {
    if (path === 'campaigns.getContext') {
      const campaigns = [{ id: '1', name: 'Office', kind: 'office', status: 'active' }];
      return { campaigns, active_campaign_id: activeCampaignId };
    }
    if (path === 'lists.getConsumers') {
      return { newsletters: [], forms: [], teams: [], other_campaign_count: 0, delete_refusal: deleteRefusal };
    }
    if (path === 'users.getProfileById') return { id: '1', notification_preferences: {} };
    if (path === 'webForms.list') return [FORM];
    if (path === 'newsletters.getReport') return REPORT;
    if (path.startsWith('tasks.get') || path === 'files.getAll') return [];
    return { id: '7', name: 'June', rows: [], count: 0 };
  }

  /** The page with its inputs, with an empty template: nothing here depends on what it draws. */
  function page(type: Type<unknown>, inputs: Record<string, unknown> = {}): Page {
    TestBed.overrideComponent(type, { set: { template: '', templateUrl: undefined, imports: [] } });
    const fixture = TestBed.createComponent(type);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    return fixture.componentInstance as Page;
  }

  const taskPage = (): Page => {
    const view = page(TaskView, { id: 't1' });
    view['task'].set(TASK);
    return view;
  };
  const listPage = (): Page => page(ListView, { id: '3' });
  const editList = (): Page => {
    const view = page(ListForm);
    view['id'].set('3');
    view['isNew'].set(false);
    view['loadState'].set('loaded');
    view['payload'].update((p: object) => ({ ...p, name: 'Donors' }));
    return view;
  };
  const report = (status: string): Page => {
    const view = page(NewsletterDetailComponent, { id: '7' });
    view['email'].set({ ...NEWSLETTER, status });
    // The page acts on the newsletter it shows, so the stand-in for a loaded page names it too.
    view['shownId'] = '7';
    view['report'].set(REPORT);
    return view;
  };
  const newsletterRow = (status: string) => ({ ...NEWSLETTER, status, has_audience: true, has_content: true });
  const composer = (): Page => {
    const view = page(NewsletterAddComponent);
    view['regularPayload'].update((p: object) => ({
      ...p,
      subject: 'June update',
      fromName: 'Ana',
      htmlContent: '<p>We start knocking on doors this Saturday at ten in the morning. Join us.</p>',
      plainTextContent: 'We start knocking on doors this Saturday at ten in the morning. Join us.',
    }));
    return view;
  };
  const givingPage = (isNew: boolean): Page => {
    const view = page(FundraisingFormComponent);
    view['pageState'].set('loaded');
    view['isNew'].set(isNew);
    view['formId'].set(isNew ? null : '5');
    view['payload'].update((p: object) => ({ ...p, name: 'Gala' }));
    return view;
  };
  const forms = (): Page => {
    const view = page(FormsPageComponent);
    view['forms'].set([FORM]);
    view['selectedId'].set('5');
    return view;
  };
  const tag = (id: string) => ({
    id,
    name: `tag ${id}`,
    deletable: true,
    use_count_people: 1,
    use_count_households: 0,
  });
  const tags = () => TestBed.inject(TagAdminActions) as unknown as Page;
  const file = () => new File(['x'], 'x.txt');

  const cases: [string, string, () => unknown][] = [
    // 307
    [
      'households.clearDoNotContact',
      'removing the do-not-contact mark',
      () => page(HouseholdDoNotContact, { householdId: '1' })['clear'](),
    ],
    [
      'tasks.addComment',
      'adding a comment',
      () => {
        const v = taskPage();
        v['newComment'].set('hi');
        return v['addComment']();
      },
    ],
    [
      'tasks.addAttachment',
      'adding a link',
      () => {
        const v = taskPage();
        v['attUrl'].set('https://example.org/map');
        return v['addAttachment']();
      },
    ],
    [
      'tasks.addSubtask',
      'adding a subtask',
      () => {
        const v = taskPage();
        v['subtaskName'].set('Print');
        return v['addSubtask']();
      },
    ],
    ['tasks.updateSubtask', 'ticking a subtask', () => taskPage()['toggleSubtask']({ id: 's1' }, { checked: true })],
    [
      'tasks.reorderSubtasks',
      'reordering subtasks',
      () => {
        const v = taskPage();
        v['subtasks'].set([{ id: 's1' }, { id: 's2' }]);
        return v['onSubtaskDrop']({ previousIndex: 0, currentIndex: 1 });
      },
    ],
    ['tasks.update', 'changing a task', () => taskPage()['update']({ status: 'done' })],
    ['tasks.delete', 'deleting a task', () => taskPage()['deleteTask']()],
    // 310
    ['canvassing.getCompanionSettings', 'opening the survey settings', () => page(CompanionSettingsDialog)],
    [
      'canvassing.updateCompanionSettings',
      'saving the survey settings',
      () => {
        const v = page(CompanionSettingsDialog);
        v['loaded'].set(true);
        return v['save']();
      },
    ],
    [
      'donations.updateDonationPeriod',
      'switching a donation period',
      () => page(DonationsPeriodsCardComponent)['togglePeriodActive'](PERIOD, { target: {} }),
    ],
    [
      'donations.deleteDonationPeriod',
      'deleting a donation period',
      () => page(DonationsPeriodsCardComponent)['deletePeriod'](PERIOD),
    ],
    [
      'donations.createDonationPeriod',
      'adding a donation period',
      () => {
        const v = page(DonationsPeriodsCardComponent);
        v['newPeriodName'].set('2027');
        v['newPeriodStartDate'].set('2027-01-01');
        return v['addPeriod']();
      },
    ],
    [
      'users.updateUserProfile',
      'switching a notification',
      async () => {
        const v = page(PersonalSettingsDialog);
        await v['load']();
        v['toggle']('task_due');
        await v['saves'];
      },
    ],
    ['webForms.add', 'creating a donation page', () => givingPage(true)['save']()],
    ['webForms.update', 'saving a donation page', () => givingPage(false)['save']()],
    ['webForms.deleteDraft', 'deleting a donation page', () => givingPage(false)['deleteForm']()],
    ['webForms.deleteDraft', 'deleting a form', () => forms()['deleteDraft']()],
    ['webForms.publish', 'publishing a form', () => forms()['publish']()],
    ['webForms.list', 'opening the forms', () => page(FormsPageComponent)],
    ['webForms.getSubmissionsCount', 'opening a donation page', () => page(FormViewComponent, { id: '5' })],
    ['lists.getAllWithCounts', 'reading the lists of a donation page', () => page(FormViewComponent, { id: '5' })],
    // 318
    ['lists.delete', 'deleting a list on its page', () => listPage()['deleteList']()],
    ['lists.refresh', 'refreshing a list', () => listPage()['refreshList']()],
    ['lists.delete', 'deleting a list in its form', () => editList()['deleteList']()],
    ['lists.update', 'saving a list', () => editList()['save']()],
    ['tags.rename', 'renaming a tag', () => tags()['rename'](tag('1'), 'tag')],
    ['tags.merge', 'merging a tag', () => tags()['merge'](tag('1'), [tag('2')], 'tag')],
    ['tags.delete', 'deleting a tag', () => tags()['delete'](tag('1'), 'tag')],
    ['newsletters.duplicate', 'duplicating a newsletter', () => report('sent')['duplicateNewsletter']()],
    ['newsletters.send', 'sending a scheduled newsletter now', () => report('scheduled')['sendNow']()],
    ['newsletters.send', 'resuming a newsletter', () => report('paused')['resumeSending']()],
    ['newsletters.cancelSchedule', 'cancelling a schedule', () => report('scheduled')['cancelSchedule']()],
    [
      'newsletters.resendToNonOpeners',
      'resending',
      () => {
        const v = report('sent');
        v['resendSubject'].set('Another');
        return v['confirmResend']();
      },
    ],
    ['newsletters.createClickersList', 'making a list of clickers', () => report('sent')['createClickersList']()],
    [
      'files.getUploadUrl',
      'attaching a file',
      () => report('draft')['onAttachmentSelected']({ target: { files: [file()] } }),
    ],
    ['files.delete', 'removing a file', () => report('draft')['removeAttachment']({ id: '4', filename: 'x.txt' })],
    ['newsletters.send', 'sending from the list', () => page(NewslettersPage)['sendDraft'](newsletterRow('draft'))],
    [
      'newsletters.send',
      'resuming from the list',
      () => page(NewslettersPage)['resumeSending'](newsletterRow('paused')),
    ],
    [
      'newsletters.cancelSchedule',
      'cancelling a schedule from the list',
      () => page(NewslettersPage)['cancelSchedule'](newsletterRow('scheduled')),
    ],
    ['lists.getAllWithCounts', 'loading the lists of the composer', () => composer()],
    ['tags.getAllWithCounts', 'loading the tags of the composer', () => composer()],
    ['newsletters.create', 'saving a new draft', () => composer()['saveDraft']()],
    [
      'newsletters.update',
      'saving a draft',
      () => {
        const v = composer();
        v['editId'].set('7');
        return v['saveDraft']();
      },
    ],
    ['newsletters.send', 'sending from the composer', () => composer()['sendRegular']()],
    ['newsletters.getById', 'opening a draft', () => composer()['loadDraft']('7')],
    ['newsletters.runPreflight', 'the deliverability check', () => composer()['runFullPreflight']()],
  ];

  // Items 307, 310 and 318 of the browser test.
  it.each(cases)('%s: %s shows the reason once', async (path, _action, act) => {
    refused = path;
    await act();
    await vi.waitFor(() => expect(sent).toContain(path)); // control: the action did send the request
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const errors = TestBed.inject(AlertService)
      .getAlerts()
      .filter((message) => message.type === 'error');
    expect(errors.map((message) => [message.text, message.count()])).toEqual([[REFUSAL, 1]]);
  });

  // These pages show a failed load in the page itself, so there is no message beside it.
  it.each<[string, string, () => Page]>([
    ['lists.getById', 'a list', () => listPage()],
    [
      'lists.getById',
      'a list that is edited',
      () => {
        const view = editList();
        void view['loadList']();
        return view;
      },
    ],
    ['newsletters.getAllWithCounts', 'the newsletters', () => page(NewslettersPage)],
    ['campaigns.getContext', 'the newsletters without a campaign', () => page(NewslettersPage)],
  ])('%s: the page of %s says why it could not be loaded', async (path, _page, open) => {
    refused = path;
    const view = open();
    await vi.waitFor(() => expect(sent).toContain(path));
    await vi.waitFor(() => expect((view['loading'] ?? view['_loading']).failedReason()).toBe(REFUSAL));
    expect(TestBed.inject(AlertService).getAlerts()).toEqual([]);
  });

  // Item 317: the question promised a deletion that was then refused.
  it.each([
    ['its page', listPage],
    ['its form', editList],
  ])('says that a list cannot be deleted instead of asking first, on %s', async (_where, open) => {
    refused = '';
    deleteRefusal = REFUSAL;
    await open()['deleteList']();
    expect(confirm).not.toHaveBeenCalled();
    expect(sent).not.toContain('lists.delete');
    const messages = TestBed.inject(AlertService).getAlerts();
    expect(messages.map((message) => [message.type, message.text])).toEqual([['error', REFUSAL]]);
  });
});
