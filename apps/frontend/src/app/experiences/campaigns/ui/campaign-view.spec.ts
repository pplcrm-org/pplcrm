import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { ActivityService } from '../../activity/services/activity.service';
import { CampaignsService } from '../services/campaigns-service';
import { CampaignViewComponent } from './campaign-view';

/**
 * The detail page reads the office back in plain words. Two things it must never do: print a stored
 * identifier such as `ca_provincial` or `seat_name` at a person, and turn the receipting hint into a
 * selection. The regime a workspace may issue under depends on how the organization is registered,
 * which the campaign record cannot know, so the page only ever states and links.
 */
describe('CampaignViewComponent', () => {
  let component: CampaignViewComponent;
  let fixture: ComponentFixture<CampaignViewComponent>;
  let mockCampaignsSvc: Record<
    'getById' | 'getArchivePreview' | 'archive' | 'unarchive' | 'carryOver',
    ReturnType<typeof vi.fn>
  >;
  let campaigns: { id: string; name: string; status: string }[];
  let setActive: ReturnType<typeof vi.fn>;
  let confirm: ReturnType<typeof vi.fn>;
  let mockAlerts: Record<'showError' | 'showSuccess', ReturnType<typeof vi.fn>>;
  let refresh: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockCampaignsSvc = {
      getById: vi.fn().mockResolvedValue({ id: 'c-1', name: 'A campaign' }),
      getArchivePreview: vi.fn().mockResolvedValue({ scheduled_newsletters: [] }),
      archive: vi.fn().mockResolvedValue({ newsletters_returned_to_draft: 0 }),
      unarchive: vi.fn().mockResolvedValue(undefined),
      carryOver: vi.fn().mockResolvedValue({ support_copied: 3, subscriptions_copied: 0 }),
    };
    campaigns = [];
    setActive = vi.fn().mockResolvedValue(undefined);
    mockAlerts = { showError: vi.fn(), showSuccess: vi.fn() };
    refresh = vi.fn();
    confirm = vi.fn().mockResolvedValue(true);
  });

  async function createComponent(campaign: Record<string, unknown>): Promise<void> {
    mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'A campaign', kind: 'election', ...campaign });

    await TestBed.configureTestingModule({
      imports: [CampaignViewComponent],
      providers: [
        { provide: CampaignsService, useValue: mockCampaignsSvc },
        { provide: AlertService, useValue: mockAlerts },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: ActivatedRoute, useValue: {} },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
        {
          provide: CampaignContextService,
          useValue: { activeCampaignId: () => null, campaigns: () => campaigns, refresh, setActive },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CampaignViewComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 'c-1');
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('offers to set the office rather than warning about it when none is recorded', async () => {
    await createComponent({ jurisdiction: 'other' });

    expect(component['hasOffice']()).toBe(false);
    expect(component['receiptHint']()).toBeNull();
  });

  it('states what a Canadian federal campaign is contesting, in its own word', async () => {
    await createComponent({ jurisdiction: 'ca_federal', seat_name: 'Ottawa Centre', office_title: 'MP' });

    expect(component['hasOffice']()).toBe(true);
    expect(component['seatWord']()).toBe('Riding');
    expect(component['officeSummary']()).toBe('MP for the riding of Ottawa Centre.');
    expect(component['spec']().label).toBe('Canada — federal');
  });

  it('uses the province’s own word and names the place', async () => {
    await createComponent({ jurisdiction: 'ca_provincial', office_region: 'AB', seat_name: 'Calgary-Elbow' });

    expect(component['seatWord']()).toBe('Constituency');
    expect(component['regionName']()).toBe('Alberta');
    expect(component['officePlace']()).toBe('Alberta');
    expect(component['officeSummary']()).toBe('Contesting the constituency of Calgary-Elbow.');
  });

  it('explains an at-large seat instead of leaving the phrase bare', async () => {
    await createComponent({
      jurisdiction: 'us_federal',
      office_region: 'OH',
      seat_type: 'at_large',
      office_title: 'Senator',
    });

    expect(component['isAtLarge']()).toBe(true);
    expect(component['officeSummary']()).toBe(
      'Senator, elected at large across Ohio. There is no congressional district for this seat.',
    );
  });

  it('names the chamber for a US state race', async () => {
    await createComponent({ jurisdiction: 'us_state', office_region: 'AZ', chamber: 'lower', seat_name: 'LD-12' });

    expect(component['chamberLabel']()).toBe('Lower chamber (state house or assembly)');
    expect(component['officeSummary']()).toBe('Contesting the legislative district of LD-12.');
  });

  it('suggests a receipting regime for a Canadian office without selecting one', async () => {
    await createComponent({ jurisdiction: 'ca_provincial', office_region: 'ON', seat_name: 'Toronto Centre' });

    const hint = component['receiptHint']();
    expect(hint?.kind).toBe('suggested');
    expect(component['suggestedRegimeLabel']().length).toBeGreaterThan(0);
    expect(hint?.message).toContain('nothing has been chosen for you');
  });

  it('says plainly that US political contributions are not receipted', async () => {
    await createComponent({ jurisdiction: 'us_federal', office_region: 'OH', seat_name: 'OH-3' });

    const hint = component['receiptHint']();
    expect(hint?.kind).toBe('not_receipted');
    expect(hint?.message).toContain('not');
    expect(component['suggestedRegimeLabel']()).toBe('');
  });

  it('says nothing about receipting where there is nothing honest to say', async () => {
    await createComponent({ jurisdiction: 'ca_provincial', office_region: 'MB', seat_name: 'Fort Rouge' });

    expect(component['receiptHint']()).toBeNull();
  });

  // The campaign list is read again after the change. A failure there was reported as a refused
  // archive, although the campaign was already archived. (Same cause as F1:ADM-8)
  it.each([
    ['archive', 'Campaign archived'],
    ['unarchive', 'Campaign unarchived'],
  ] as const)('reports a finished %s when only the campaign list cannot be read again', async (action, message) => {
    refresh.mockRejectedValue(new Error('Could not reach the server'));
    await createComponent({});

    await component[action]();

    expect(mockAlerts.showSuccess).toHaveBeenCalledWith(message);
    expect(mockAlerts.showError).not.toHaveBeenCalled();
  });

  it('control: says why an archive was refused', async () => {
    mockCampaignsSvc.archive.mockRejectedValue(new Error('The office cannot be archived.'));
    await createComponent({});

    await component['archive']();

    expect(mockAlerts.showError).toHaveBeenCalledWith('The office cannot be archived.');
    expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
  });

  // D2:4, S8:OPS-10, X1:FE-04: archiving stops newsletters and public pages, so the user reads it first.
  describe('the archive confirmation', () => {
    const message = (): string => String(confirm.mock.calls[0]?.[0]?.message);

    it('names the scheduled newsletters that will not be sent, and says that public pages close', async () => {
      mockCampaignsSvc.getArchivePreview.mockResolvedValue({ scheduled_newsletters: ['Vote tomorrow', 'Thank you'] });
      mockCampaignsSvc.archive.mockResolvedValue({ newsletters_returned_to_draft: 2 });
      await createComponent({});

      await component['archive']();

      expect(message()).toContain('2 scheduled newsletters will not be sent and will return to draft:');
      expect(message()).toContain('• Vote tomorrow\n• Thank you');
      expect(message()).toContain('public forms, donation pages and event registration pages close');
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith(
        'Campaign archived. 2 scheduled newsletters returned to draft.',
      );
    });

    it('counts the newsletters after the first five', async () => {
      const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((letter) => `News ${letter}`);
      mockCampaignsSvc.getArchivePreview.mockResolvedValue({ scheduled_newsletters: names });
      await createComponent({});

      await component['archive']();

      expect(message()).toContain('7 scheduled newsletters will not be sent');
      expect(message()).toContain('• News E\n• and 2 more');
      expect(message()).not.toContain('News F');
    });

    it('does not speak of newsletters that will not be sent when none is scheduled', async () => {
      await createComponent({});
      await component['archive']();
      expect(message()).not.toContain('will not be sent');
      expect(message()).toContain('donation pages');
    });

    it('asks the server each time, and archives nothing when the user cancels', async () => {
      confirm.mockResolvedValue(false);
      await createComponent({});
      expect(mockCampaignsSvc.getArchivePreview).not.toHaveBeenCalled();
      await component['archive']();
      await component['archive']();
      expect(mockCampaignsSvc.getArchivePreview).toHaveBeenCalledTimes(2);
      expect(mockCampaignsSvc.archive).not.toHaveBeenCalled();
    });

    it('opens once when the button is clicked twice before the server has answered', async () => {
      await createComponent({});
      await Promise.all([component['archive'](), component['archive']()]);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mockCampaignsSvc.archive).toHaveBeenCalledTimes(1);
    });

    it('does not open when the server cannot say what would stop', async () => {
      mockCampaignsSvc.getArchivePreview.mockRejectedValue(new Error('Could not reach the server'));
      await createComponent({});
      await component['archive']();
      expect(confirm).not.toHaveBeenCalled();
      expect(mockCampaignsSvc.archive).not.toHaveBeenCalled();
      expect(mockAlerts.showError).toHaveBeenCalledWith('Could not reach the server');
    });
  });

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const button = (label: string): HTMLButtonElement | undefined =>
    [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  const click = async (label: string): Promise<void> => {
    fixture.detectChanges();
    button(label)?.click();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  describe('copying from an earlier campaign', () => {
    beforeEach(() => {
      campaigns = [
        { id: 'c-1', name: 'A campaign', status: 'active' },
        { id: 'c-0', name: 'Last time', status: 'archived' },
      ];
    });

    const choose = (id: string): void => {
      fixture.detectChanges();
      const select = page().querySelector<HTMLSelectElement>('pc-select select');
      if (!select) throw new Error('There is no list of campaigns to copy from.');
      select.value = id;
      select.dispatchEvent(new Event('input'));
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const tick = (label: string): void => {
      const box = [...page().querySelectorAll('label')].find((l) => l.textContent?.includes(label));
      box?.querySelector('input')?.click();
      fixture.detectChanges();
    };

    it('copies support levels into this campaign, and no subscriptions unless they were asked for', async () => {
      await createComponent({});
      fixture.detectChanges();
      expect(button('Carry over')?.disabled).toBe(true);
      choose('c-0');
      await click('Carry over');

      expect(confirm).not.toHaveBeenCalled();
      expect(mockCampaignsSvc.carryOver.mock.calls).toEqual([
        [
          {
            source_campaign_id: 'c-0',
            target_campaign_id: 'c-1',
            copy_support: true,
            copy_subscriptions: false,
          },
        ],
      ]);
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Carried over 3 support levels and 0 subscriptions');
    });

    // The consent of one campaign does not automatically hold for another one.
    it('copies subscriptions only after the user has confirmed it', async () => {
      await createComponent({});
      choose('c-0');
      tick('Copy support levels');
      expect(button('Carry over')?.disabled).toBe(true);
      tick('Copy email subscriptions');

      confirm.mockResolvedValue(false);
      await click('Carry over');
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mockCampaignsSvc.carryOver).not.toHaveBeenCalled();

      confirm.mockResolvedValue(true);
      await click('Carry over');
      expect(mockCampaignsSvc.carryOver.mock.calls).toEqual([
        [expect.objectContaining({ copy_support: false, copy_subscriptions: true })],
      ]);
    });

    it('copies into the campaign that was open when the question was asked, also when another one is open by the answer', async () => {
      await createComponent({});
      choose('c-0');
      tick('Copy email subscriptions');
      let answer: (yes: boolean) => void = () => undefined;
      confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      await click('Carry over');
      expect(confirm).toHaveBeenCalledTimes(1);
      fixture.componentRef.setInput('id', 'c-9');
      fixture.detectChanges();
      answer(true);
      await vi.waitFor(() => expect(mockCampaignsSvc.carryOver).toHaveBeenCalledTimes(1));

      expect(mockCampaignsSvc.carryOver.mock.calls.map(([asked]) => asked.target_campaign_id)).toEqual(['c-1']);
    });

    it('says why nothing was copied, and can be tried again', async () => {
      mockCampaignsSvc.carryOver.mockRejectedValue(new Error('The campaign is archived.'));
      await createComponent({});
      choose('c-0');
      await click('Carry over');
      expect(mockAlerts.showError).toHaveBeenCalledWith('The campaign is archived.');
      expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
      expect(button('Carry over')?.disabled).toBe(false);
    });

    it('does not offer the campaign itself, nor anything to an archived campaign', async () => {
      await createComponent({ status: 'archived' });
      fixture.detectChanges();
      expect(page().querySelector('select')).toBeNull();
      mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'A campaign', kind: 'election' });
      await click('Unarchive');
      const offered = [...page().querySelectorAll('select option')].map((o) => o.getAttribute('value'));
      expect(offered).toEqual(['', 'c-0']);
    });
  });

  it('offers no change to an archived campaign except to unarchive it', async () => {
    await createComponent({ status: 'archived' });
    fixture.detectChanges();
    expect(button('Edit campaign')).toBeUndefined();
    expect(button('Archive campaign')).toBeUndefined();
    expect(page().querySelector('a[href$="/edit"]')).toBeNull();

    await click('Unarchive');
    expect(mockCampaignsSvc.unarchive.mock.calls).toEqual([['c-1']]);
  });

  it('cannot archive the office, which is permanent', async () => {
    await createComponent({ kind: 'office' });
    fixture.detectChanges();
    expect(button('Edit campaign')).toBeDefined();
    expect(button('Archive campaign')).toBeUndefined();
  });

  it('makes this the campaign the user works in, and says so only when it was done', async () => {
    await createComponent({});
    await click('Work in this campaign');
    expect(setActive.mock.calls).toEqual([['c-1']]);
    expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Now working in A campaign');

    mockAlerts.showSuccess.mockClear();
    setActive.mockRejectedValue(new Error('You are not a member of this campaign.'));
    await click('Work in this campaign');
    expect(mockAlerts.showError).toHaveBeenCalledWith('You are not a member of this campaign.');
    expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
  });

  it('does not show a late answer about the campaign that was open before', async () => {
    await createComponent({});
    let answer: (campaign: Record<string, unknown>) => void = () => undefined;
    const second = new Promise((resolve) => {
      answer = resolve;
    });
    mockCampaignsSvc.getById
      .mockReturnValueOnce(second)
      .mockResolvedValue({ id: 'c-3', name: 'The third', kind: 'election' });
    fixture.componentRef.setInput('id', 'c-2');
    fixture.detectChanges();
    fixture.componentRef.setInput('id', 'c-3');
    fixture.detectChanges();
    await vi.waitFor(() => expect(component['name']()).toBe('The third'));
    answer({ id: 'c-2', name: 'The second', kind: 'election' });
    await fixture.whenStable();
    expect(component['name']()).toBe('The third');
  });

  // Item 313 of the browser test: "Save & add more" stood on this page and opened the edit form.
  it('offers to edit the campaign and has no save button', async () => {
    await createComponent({});

    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].map((b) =>
      b.textContent?.trim(),
    );
    expect(buttons).toContain('Edit campaign');
    expect(buttons.filter((label) => label?.includes('Save'))).toEqual([]);
  });

  describe('a campaign that does not load', () => {
    const text = (): string => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    };

    it('says it could not be loaded, not that it was deleted, and opens it on Try again', async () => {
      await createComponent({});
      mockCampaignsSvc.getById.mockRejectedValueOnce(new Error('offline'));
      fixture.componentRef.setInput('id', 'c-2');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(text()).toContain('We couldn’t load the campaign.');
      expect(text()).not.toContain('may have been deleted');
      // The campaign opened before must not stand under the address of this one.
      expect(component['campaign']()).toBeNull();
      expect(mockAlerts.showError).not.toHaveBeenCalled();

      mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-2', name: 'Second campaign' });
      const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
      buttons.find((b) => b.textContent?.trim() === 'Try again')?.click();
      await fixture.whenStable();
      expect(text()).toContain('Second campaign');
    });

    it('says it does not exist when the server has no such campaign', async () => {
      await createComponent({});
      mockCampaignsSvc.getById.mockRejectedValueOnce(
        new TRPCClientError('gone', {
          result: { error: { message: 'gone', code: -32004, data: { code: 'NOT_FOUND' } } },
        }),
      );
      fixture.componentRef.setInput('id', 'c-2');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(text()).toContain('may have been deleted');
      expect(text()).not.toContain('Try again');
    });

    it('keeps the campaign on screen when reading it again fails', async () => {
      await createComponent({ name: 'A campaign' });
      mockCampaignsSvc.getById.mockRejectedValueOnce(new Error('offline'));
      await component['load']('c-1');
      expect(text()).toContain('A campaign');
      expect(mockAlerts.showError).toHaveBeenCalledTimes(1);
    });
  });
});
