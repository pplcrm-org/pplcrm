import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { TRPCClientError } from '@trpc/client';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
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
  let mockCampaignsSvc: Record<'getById' | 'getArchivePreview' | 'archive' | 'unarchive', ReturnType<typeof vi.fn>>;
  let confirm: ReturnType<typeof vi.fn>;
  let mockAlerts: Record<'showError' | 'showSuccess', ReturnType<typeof vi.fn>>;
  let refresh: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockCampaignsSvc = {
      getById: vi.fn().mockResolvedValue({ id: 'c-1', name: 'A campaign' }),
      getArchivePreview: vi.fn().mockResolvedValue({ scheduled_newsletters: [] }),
      archive: vi.fn().mockResolvedValue({ newsletters_returned_to_draft: 0 }),
      unarchive: vi.fn().mockResolvedValue(undefined),
    };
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
        {
          provide: CampaignContextService,
          useValue: { activeCampaignId: () => null, campaigns: () => [], refresh, setActive: vi.fn() },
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
    expect(hint?.message).toContain('nothing has been selected for you');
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
