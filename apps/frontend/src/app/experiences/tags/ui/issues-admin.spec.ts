import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { IssuesAdmin } from './issues-admin';
import { TagAdminActions } from './tag-admin-actions';

/**
 * A04-12. The Issues page has a column "Top riding" (or ward, ...) in the word of the selected
 * campaign. The server ranks it on the map of the campaign that the request names, and on the newest
 * map of the workspace when it names none.
 */
describe('the campaign whose map the Issues page asks for', () => {
  const ELECTION = '2';

  async function openPage(contextLoaded: boolean, contextFails = false): Promise<unknown[]> {
    const active = signal<string | null>(contextLoaded ? ELECTION : null);
    const getAdminList = vi.fn().mockResolvedValue([]);
    TestBed.configureTestingModule({
      imports: [IssuesAdmin],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: TagAdminActions, useValue: {} },
        {
          provide: TagsService,
          useValue: { getAdminList, countDistinctPeople: vi.fn().mockResolvedValue(0), refreshCount: signal(0) },
        },
        {
          provide: CampaignContextService,
          useValue: {
            activeCampaignId: active,
            seatLabel: () => 'Riding',
            ensureLoaded: () =>
              contextFails ? Promise.reject(new Error('offline')) : Promise.resolve().then(() => active.set(ELECTION)),
          },
        },
      ],
    }).overrideComponent(IssuesAdmin, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(IssuesAdmin);
    fixture.detectChanges();
    await vi.waitFor(() => expect(getAdminList).toHaveBeenCalled());
    await fixture.whenStable();
    fixture.detectChanges();
    return getAdminList.mock.calls.at(-1) ?? [];
  }

  it('control: is the selected campaign when the page is opened from another page', async () => {
    expect(await openPage(true)).toEqual(['issue', ELECTION]);
  });

  it('is the selected campaign when the page is opened directly or reloaded', async () => {
    expect(await openPage(false)).toEqual(['issue', ELECTION]);
  });

  it('still shows the issues when the campaigns cannot be read', async () => {
    expect(await openPage(false, true)).toEqual(['issue', null]);
  });
});
