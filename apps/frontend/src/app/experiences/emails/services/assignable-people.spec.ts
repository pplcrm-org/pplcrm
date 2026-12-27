import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { IAuthUser } from '@common';
import { describe, expect, it } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { injectAssignablePeople } from './assignable-people';

describe('the people an email of the campaign on screen can be given to', () => {
  const OFFICE = '1';
  const ELECTION = '2';
  const user = (id: string, more: Partial<IAuthUser>) => ({ id, role: 'user', ...more }) as IAuthUser;
  const users = signal([
    user('admin', { role: 'admin', campaign_id: OFFICE }),
    user('of this campaign', { campaign_id: ELECTION }),
    user('of the office', { campaign_id: OFFICE }),
    user('without a campaign', { campaign_id: null }),
    user('a Viewer', { role: 'viewer', campaign_id: ELECTION }),
    user('deactivated', { campaign_id: ELECTION, deactivated_at: new Date('2026-01-01T00:00:00Z') }),
  ]);

  function offered(active: string): string[] {
    const context = {
      activeCampaignId: signal(active),
      campaigns: signal([
        { id: OFFICE, kind: 'office' },
        { id: ELECTION, kind: 'election' },
      ]),
    };
    TestBed.configureTestingModule({ providers: [{ provide: CampaignContextService, useValue: context }] });
    return TestBed.runInInjectionContext(() => injectAssignablePeople(users))().map((person) => person.id);
  }

  it('are the active members who can open that campaign, and never a Viewer', () => {
    expect(offered(ELECTION)).toEqual(['admin', 'of this campaign']);
  });

  it('includes members without a campaign in the office only', () => {
    expect(offered(OFFICE)).toEqual(['admin', 'of the office', 'without a campaign']);
  });
});
