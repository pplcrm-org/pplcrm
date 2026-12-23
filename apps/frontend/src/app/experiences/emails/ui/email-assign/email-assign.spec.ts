import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { AuthService } from '../../../../auth/auth-service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { UserService } from '../../../../services/user.service';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailAssign } from './email-assign';

const email = (id: string, assigned_to?: string): EmailType => ({
  id,
  folder_id: '1',
  is_favourite: false,
  attachment_count: 0,
  has_attachment: false,
  status: 'open',
  updated_at: new Date(0),
  assigned_to,
});

const users = [
  { id: '1', first_name: 'Ann', email: 'ann@example.com', role: 'owner' },
  { id: '2', first_name: 'Bea', email: 'bea@example.com', role: 'owner' },
  { id: '3', first_name: 'Cal', email: 'cal@example.com', role: 'owner' },
];

// Found with shared2-2 and shared2-5: the control is reused for the next email, and showed the
// result of a slow assignment made on the previous one.
describe('EmailAssign when the open email changes during a save', () => {
  const store = { assignEmailToUser: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      imports: [EmailAssign],
      providers: [
        { provide: AlertService, useValue: { showError: vi.fn() } },
        { provide: AuthService, useValue: { getUser: () => ({ id: '1' }) } },
        { provide: CampaignContextService, useValue: { activeCampaignId: signal(null), campaigns: signal([]) } },
        { provide: UserService, useValue: { getUsers: () => Promise.resolve(users) } },
        { provide: EmailsStore, useValue: store },
      ],
    });
  });

  it.each(['saved', 'refused'])(
    'keeps showing the owner of the email now open when the save is %s',
    async (outcome) => {
      let end: () => void = () => undefined;
      store.assignEmailToUser.mockReturnValue(
        new Promise<void>((resolve, reject) => {
          end = outcome === 'saved' ? resolve : () => reject(new Error('refused'));
        }),
      );
      const fixture = TestBed.createComponent(EmailAssign);
      fixture.componentRef.setInput('email', email('A'));
      await fixture.whenStable();
      const saving = fixture.componentInstance.assign('2');
      fixture.componentRef.setInput('email', email('B', '3'));
      await fixture.whenStable();

      end();
      await saving;
      await fixture.whenStable();

      expect(store.assignEmailToUser).toHaveBeenCalledExactlyOnceWith('A', '2', 'Bea');
      expect(fixture.nativeElement.querySelector('button').textContent).toContain('Cal');
    },
  );

  // Item 322 of the browser test: the control said "Noone"; the email list says "Unassigned".
  it('says that an email without an owner is unassigned, and says so of no other email', async () => {
    const fixture = TestBed.createComponent(EmailAssign);
    const label = () => fixture.nativeElement.querySelector('button').textContent.trim();
    fixture.componentRef.setInput('email', email('A'));
    await fixture.whenStable();
    expect(label()).toBe('Unassigned');

    fixture.componentRef.setInput('email', email('B', '99'));
    await fixture.whenStable();
    expect(label()).toBe('Unknown');
  });
});
