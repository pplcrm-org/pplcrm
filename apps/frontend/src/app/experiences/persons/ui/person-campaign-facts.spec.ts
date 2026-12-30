import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { ModuleId, OrgMode } from '@common';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { OrgModeService } from '../../../services/org-mode.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignsService } from '../../campaigns/services/campaigns-service';
import { PersonsService } from '../services/persons-service';
import { PersonCampaignFacts } from './person-campaign-facts';

/**
 * The standing card mixes electoral fields with universal ones under one heading.
 *
 * These tests exist because the failure mode is invisible: nothing errors when a church's person
 * record asks for a voting status, and nothing errors if a later refactor hides the whole card and
 * takes the unsubscribe button with it. Both are only caught by looking.
 */
describe('PersonCampaignFacts', () => {
  let fixture: ComponentFixture<PersonCampaignFacts>;
  let mode: ReturnType<typeof signal<OrgMode>>;
  let modules: ReturnType<typeof signal<ReadonlySet<ModuleId>>>;
  let updatePerson: ReturnType<typeof vi.fn>;
  let upsertPersonFact: ReturnType<typeof vi.fn>;
  let getPersonFacts: ReturnType<typeof vi.fn>;
  let optedOutAt: string | null = null;
  const triggerRefresh = vi.fn();

  const text = (): string => fixture.nativeElement.textContent ?? '';

  async function build(orgMode: OrgMode, enabled: ModuleId[]): Promise<void> {
    TestBed.resetTestingModule();
    mode = signal<OrgMode>(orgMode);
    modules = signal<ReadonlySet<ModuleId>>(new Set(enabled));
    updatePerson = vi.fn().mockResolvedValue(undefined);
    upsertPersonFact = vi.fn().mockResolvedValue(undefined);
    getPersonFacts = vi.fn().mockResolvedValue([]);

    TestBed.configureTestingModule({
      imports: [PersonCampaignFacts],
      providers: [
        {
          provide: OrgModeService,
          useValue: { mode, enabledModules: modules, isEnabled: (id: ModuleId) => modules().has(id) },
        },
        {
          provide: CampaignContextService,
          useValue: {
            activeCampaign: signal({ id: 'c1', name: 'Riverside Office', status: 'active' }),
            activeCampaignId: signal('c1'),
            isArchivedContext: signal(false),
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: CampaignsService,
          useValue: {
            getPersonFacts,
            upsertPersonFact,
            getPersonSubscriptions: vi.fn().mockResolvedValue({
              email: 'someone@example.com',
              do_not_contact: false,
              suppressions: [],
              opted_out_at: optedOutAt,
              // Subscribed in the active context, so the card renders the Unsubscribe control —
              // the specific thing that disappears if this card is ever hidden wholesale.
              subscriptions: [{ campaign_id: 'c1', status: 'subscribed', consent_source: 'import', consent_at: null }],
            }),
            setSubscription: vi.fn(),
          },
        },
        { provide: PersonsService, useValue: { update: updatePerson, triggerRefresh } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    });

    fixture = TestBed.createComponent(PersonCampaignFacts);
    fixture.componentRef.setInput('personId', 'p1');
    fixture.componentRef.setInput('deceasedAt', null);
    fixture.componentRef.setInput('senior', null);
    fixture.componentRef.setInput('householdId', null);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    optedOutAt = null;
  });

  describe('email consent', () => {
    const buttons = (): string[] =>
      Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button')).map((b) =>
        (b.textContent ?? '').trim(),
      );

    it('shows the status in the active campaign, and staff can change it', async () => {
      await build('campaign', []);
      expect(text()).not.toContain('Unsubscribed from all email');
      expect(buttons()).toContain('Unsubscribe');
    });

    it('shows when the person unsubscribed from all email, and offers staff no way to subscribe them', async () => {
      optedOutAt = '2024-12-20T15:00:00.000Z';
      await build('campaign', []);
      expect(text()).toContain('Unsubscribed from all email');
      expect(text().replace(/\s+/g, ' ')).toContain('They unsubscribed on Dec 20, 2024');
      expect(text()).toContain('signup forms');
      expect(buttons()).not.toContain('Subscribe');
      expect(buttons()).not.toContain('Unsubscribe');
    });
  });

  describe('an electoral workspace', () => {
    beforeEach(async () => {
      await build('campaign', ['canvassing', 'deliveries', 'donations', 'volunteerAccess']);
    });

    it('shows the electoral fields under the campaign heading', () => {
      expect(text()).toContain('Campaign standing');
      expect(text()).toContain('Support level');
      expect(text()).toContain('Voting status');
    });

    it('names the active campaign with a space after "In"', () => {
      // `In` and the campaign name are separate elements; without the nbsp they rendered as
      // "InRiverside Office".
      expect(text().replace(/\u00a0/g, ' ')).toContain('In Riverside Office');
    });
  });

  describe('a church workspace', () => {
    beforeEach(async () => {
      await build('church', ['donations', 'volunteerAccess']);
    });

    it('asks a congregation for no support level and no voting status', () => {
      expect(text()).not.toContain('Support level');
      expect(text()).not.toContain('Voting status');
      expect(text()).not.toContain('Campaign standing');
    });

    it('still offers email consent — the control with legal weight', () => {
      expect(text()).toContain('Email consent');
      expect(text()).toContain('Unsubscribe');
    });

    it('still records volunteer and staff standing', () => {
      expect(text()).toContain('Volunteer');
      expect(text()).toContain('Staff');
    });

    it('still offers the do-not-contact override', () => {
      expect(text()).toContain('do-not-contact');
    });
  });

  // F5:REC-6: the People page stays in memory and shows these values.
  describe('what a change sends', () => {
    beforeEach(async () => {
      await build('campaign', []);
    });

    const press = async (label: string): Promise<void> => {
      const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
        b.textContent?.includes(label),
      );
      if (!button) throw new Error(`no button "${label}"`);
      button.click();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };
    const confirm = () => vi.mocked(TestBed.inject(ConfirmDialogService).confirm);

    it.each([
      ['Support level', 'leaning_against', { support_level: 'leaning_against' }],
      ['Voting status', 'voted_eday', { voting_status: 'voted_eday' }],
    ])('%s belongs to the active campaign', async (label, value, change) => {
      const labels: HTMLLabelElement[] = Array.from(fixture.nativeElement.querySelectorAll('label'));
      const control = labels.find((el) => el.textContent?.includes(label))?.querySelector('select');
      if (!control) throw new Error(`no "${label}" dropdown`);
      control.value = value;
      control.dispatchEvent(new Event('change'));
      expect(upsertPersonFact.mock.calls).toEqual([[{ campaign_id: 'c1', person_id: 'p1', ...change }]]);
      expect(updatePerson).not.toHaveBeenCalled();
    });

    it('unsubscribing is for the active campaign and this person', async () => {
      await press('Unsubscribe');
      expect(vi.mocked(TestBed.inject(CampaignsService).setSubscription).mock.calls).toEqual([
        [{ campaign_id: 'c1', person_id: 'p1', status: 'unsubscribed' }],
      ]);
    });

    it.each(['do-not-contact', 'deceased'])('"%s" is not sent when the question is refused', async (label) => {
      confirm().mockResolvedValue(false);
      await press(label);
      expect(confirm()).toHaveBeenCalledTimes(1);
      expect(updatePerson).not.toHaveBeenCalled();
    });

    it('do-not-contact is set after the question, and taken off without one', async () => {
      await press('do-not-contact');
      await press('Remove mark');
      expect(confirm()).toHaveBeenCalledTimes(1);
      expect(updatePerson.mock.calls).toEqual([
        ['p1', { do_not_contact: true }],
        ['p1', { do_not_contact: false }],
      ]);
    });

    it('tells the page what was saved, so the badge beside the name follows', async () => {
      const saved = vi.fn();
      fixture.componentInstance.standingSaved.subscribe(saved);
      await press('do-not-contact');
      await press('Remove mark');
      expect(saved.mock.calls).toEqual([
        [{ personId: 'p1', change: { do_not_contact: true } }],
        [{ personId: 'p1', change: { do_not_contact: false } }],
      ]);
    });

    it('a deceased person is also not contacted, and stays so when the mark is taken off', async () => {
      await press('deceased');
      await press('Remove mark');
      expect(updatePerson.mock.calls).toEqual([
        ['p1', { deceased_at: expect.any(Date), do_not_contact: true }],
        ['p1', { deceased_at: null }],
      ]);
    });
  });

  describe('the People page kept in memory', () => {
    beforeEach(async () => {
      await build('campaign', []);
    });

    const button = (label: string): HTMLButtonElement | undefined =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
        b.textContent?.includes(label),
      );

    it.each([0, 1, 2, 3, 4])('reloads after a change of dropdown %i', async (index) => {
      const select = (fixture.nativeElement as HTMLElement).querySelectorAll('select')[index];
      if (!select) throw new Error('no such dropdown');
      select.value = [...select.options].map((o) => o.value).find((value) => value !== select.value) ?? '';
      select.dispatchEvent(new Event('change'));
      await vi.waitFor(() => expect(triggerRefresh).toHaveBeenCalledTimes(1));
    });

    it.each(['Unsubscribe', 'do-not-contact', 'deceased'])('reloads after "%s"', async (label) => {
      button(label)?.click();
      await vi.waitFor(() => expect(triggerRefresh).toHaveBeenCalledTimes(1));
    });

    it('control: does not reload when the change was refused', async () => {
      updatePerson.mockRejectedValue(new Error('refused'));
      button('do-not-contact')?.click();
      await vi.waitFor(() => expect(updatePerson).toHaveBeenCalled());
      await fixture.whenStable();
      expect(triggerRefresh).not.toHaveBeenCalled();
    });
  });

  // Sweep frontend-b-9.
  describe('a choice that is still being saved, or was not saved', () => {
    beforeEach(async () => {
      await build('campaign', []);
    });

    const settle = async (): Promise<void> => {
      await fixture.whenStable();
      fixture.detectChanges();
    };

    /** The dropdown under this label. */
    const select = (label: string): HTMLSelectElement => {
      const labels: HTMLLabelElement[] = Array.from(fixture.nativeElement.querySelectorAll('label'));
      const found = labels.find((el) => el.textContent?.includes(label))?.querySelector('select');
      if (!found) throw new Error(`No "${label}" dropdown on the card`);
      return found;
    };

    const choose = (label: string, value: string): void => {
      const control = select(label);
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };

    const pendingUpdate = (): { resolve: () => void; reject: () => void } => {
      let resolve: () => void = () => undefined;
      let reject: () => void = () => undefined;
      updatePerson.mockReturnValueOnce(
        new Promise<void>((res, rej) => {
          resolve = res;
          reject = () => rej(new Error('no connection'));
        }),
      );
      return { resolve, reject };
    };

    it('does not carry one person’s saved status over to a next person with the same stored value', async () => {
      choose('Volunteer', 'active');
      await settle();
      expect(select('Volunteer').value).toBe('active');

      fixture.componentRef.setInput('personId', 'p2');
      fixture.detectChanges();
      await settle();

      expect(select('Volunteer').value).toBe('');
    });

    it.each([
      ['Volunteer', 'active'],
      ['Staff', 'active'],
      ['Senior (65+)', 'true'],
    ])('puts %s back when the save fails', async (label, value) => {
      updatePerson.mockRejectedValueOnce(new Error('no connection'));
      choose(label, value);
      expect(updatePerson).toHaveBeenCalledTimes(1);
      await settle();

      expect(select(label).value).toBe('');
    });

    it.each(['resolve', 'reject'] as const)(
      'leaves the next person’s status alone when the first save finishes late (%s)',
      async (outcome) => {
        const save = pendingUpdate();
        choose('Volunteer', 'active');
        fixture.componentRef.setInput('personId', 'p2');
        fixture.detectChanges();
        expect(select('Volunteer').value).toBe('');

        save[outcome]();
        await settle();

        expect(updatePerson).toHaveBeenCalledWith('p1', { volunteer_status: 'active' });
        expect(select('Volunteer').value).toBe('');
      },
    );

    it.each([
      ['Mark as do-not-contact', { do_not_contact: true }],
      ['Mark as deceased', { deceased_at: expect.any(Date), do_not_contact: true }],
    ])('leaves the next person as they were when "%s" on the first person finishes late', async (action, change) => {
      const save = pendingUpdate();
      const button = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button')).find((el) =>
        el.textContent?.includes(action),
      );
      button?.click();
      await vi.waitFor(() => expect(updatePerson).toHaveBeenCalledWith('p1', change));

      fixture.componentRef.setInput('personId', 'p2');
      fixture.detectChanges();
      await settle();
      save.resolve();
      await settle();

      expect(text()).toContain('Mark as do-not-contact');
      expect(text()).toContain('Mark as deceased');
      expect(text()).not.toContain('All outreach is suppressed');
    });

    it.each([
      ['Support level', 'support_level', 'strong', 'against'],
      ['Voting status', 'voting_status', 'will_vote', 'not_voting'],
    ])('puts %s back to the saved value when the save fails', async (label, column, stored, picked) => {
      getPersonFacts.mockResolvedValue([{ campaign_id: 'c1', [column]: stored }]);
      fixture.componentRef.setInput('personId', 'p2');
      fixture.detectChanges();
      await settle();
      expect(select(label).value).toBe(stored);

      upsertPersonFact.mockRejectedValueOnce(new Error('no connection'));
      choose(label, picked);
      expect(upsertPersonFact).toHaveBeenCalledTimes(1);

      await vi.waitFor(() => expect(select(label).value).toBe(stored));
    });
  });

  /**
   * The yard sign follows the Deliveries MODULE, not the org type: a congregation that turns
   * Drop-offs on to run meal boxes should get the control back.
   */
  describe('the yard-sign control', () => {
    it('is hidden when deliveries is off', async () => {
      await build('church', ['donations']);
      expect(text().toLowerCase()).not.toContain('yard sign');
    });

    it('comes back when a non-electoral workspace re-enables deliveries', async () => {
      await build('church', ['donations', 'deliveries']);
      expect(text().toLowerCase()).toContain('yard sign');
    });
  });
});
