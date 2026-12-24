import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../../settings/services/settings-service';
import { NewslettersService } from '../services/newsletters-service';
import { NewsletterAddComponent } from './newsletter-add';

/**
 * A04-2. The bell notification "Scheduled newsletter not sent" opens /newsletters/:id/edit. For an
 * Admin that newsletter can belong to a campaign other than the selected one. The audience step must
 * then name, count and offer the lists of the newsletter's campaign.
 */
describe('editing a newsletter of a campaign that is not the selected one', () => {
  const OFFICE = '1';
  const ELECTION = '2';
  const listsOf: Record<string, unknown[]> = {
    [OFFICE]: [{ id: '10', name: 'Office volunteers', object: 'people', list_size: 7 }],
    [ELECTION]: [{ id: '20', name: 'Election supporters', object: 'people', list_size: 420 }],
  };

  async function openEditor(newsletter: { campaign_id: string; listId: string }): Promise<NewsletterAddComponent> {
    // The real ListsService over a fake client, so the campaign it asks for is the one production sends.
    const lists = Object.create(ListsService.prototype) as ListsService;
    Object.assign(lists, {
      campaignContext: { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => OFFICE },
      ac: new AbortController(),
      api: {
        lists: {
          getAllWithCounts: {
            query: (options: { campaignId?: string }) =>
              Promise.resolve({ rows: listsOf[options.campaignId ?? OFFICE] ?? [], count: 1 }),
          },
        },
      },
    });
    const stored = {
      id: '77',
      campaign_id: newsletter.campaign_id,
      name: 'Get out the vote',
      subject: 'Get out the vote',
      status: 'draft',
      html_content: '<p>Hello</p>',
      plain_text_content: 'Hello',
      target_lists: { include: [newsletter.listId], exclude: [] },
    };
    TestBed.configureTestingModule({
      imports: [NewsletterAddComponent],
      providers: [
        provideRouter([]),
        {
          provide: AlertService,
          useValue: { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() },
        },
        { provide: ListsService, useValue: lists },
        { provide: TagsService, useValue: { getAll: () => Promise.resolve({ rows: [], count: 0 }) } },
        {
          provide: NewslettersService,
          useValue: {
            getById: () => Promise.resolve(stored),
            getTemplates: () => Promise.resolve([]),
            getSendQuota: () => Promise.resolve(null),
          },
        },
        { provide: Router, useValue: { navigate: vi.fn(), navigateByUrl: vi.fn() } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: { get: () => '77' }, queryParamMap: { get: () => null } } },
        },
        {
          provide: AuthService,
          useValue: {
            getUser: () => ({ email: 'me@example.com' }),
            getUserSignal: () => () => ({ email: 'me@example.com', tenant_demo_mode_at: null }),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn(), choose: vi.fn() } },
        {
          provide: SettingsService,
          useValue: {
            load: () => Promise.resolve({}),
            getValue: (_key: string, fallback: unknown) => fallback,
            snapshotSignal: () => ({}),
          },
        },
      ],
    });
    const fixture: ComponentFixture<NewsletterAddComponent> = TestBed.createComponent(NewsletterAddComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance['editLoaded']()).toBe(true));
    await vi.waitFor(() => expect(fixture.componentInstance['compose'].availableLists()).not.toEqual([]));
    return fixture.componentInstance;
  }

  it('control: a newsletter of the selected campaign shows its own list and size', async () => {
    const page = await openEditor({ campaign_id: OFFICE, listId: '10' });
    expect(page['includeListIds']()).toEqual(['10']);
    expect(page['compose'].listName('10')).toBe('Office volunteers');
    expect(page['estimatedAudienceCount']()).toBe(7);
  });

  it('a newsletter of another campaign shows and offers the lists of its own campaign', async () => {
    const page = await openEditor({ campaign_id: ELECTION, listId: '20' });
    expect(page['includeListIds']()).toEqual(['20']);
    expect({
      chosen: page['compose'].listName('20'),
      people: page['estimatedAudienceCount'](),
      offered: page['compose'].availableLists().map((l) => l.name),
    }).toEqual({ chosen: 'Election supporters', people: 420, offered: ['Election supporters'] });
  });
});
