import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { signal } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { AuthService } from '../../../auth/auth-service';
import { OrgModeService } from '../../../services/org-mode.service';
import { CampaignsService } from '../services/campaigns-service';
import { CampaignFormComponent } from './campaign-form';

/**
 * The office card asks one question at a time, and each answer decides whether the next question is
 * meaningful. These tests pin the disclosure order and, just as importantly, pin that a hidden
 * question can never leave a stale answer behind: a leftover chamber on a jurisdiction that has no
 * chambers would fail validation on a field nobody can see, which reads as a Save button that
 * silently does nothing.
 */
describe('CampaignFormComponent', () => {
  let component: CampaignFormComponent;
  let fixture: ComponentFixture<CampaignFormComponent>;
  let mockCampaignsSvc: {
    getById: ReturnType<typeof vi.fn>;
    getAreas: ReturnType<typeof vi.fn>;
    getAreaSuggestions: ReturnType<typeof vi.fn>;
    add: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    triggerRefresh: ReturnType<typeof vi.fn>;
  };
  let mockAlerts: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
  let mockRouter: { navigate: ReturnType<typeof vi.fn> };
  let mockContext: { refresh: ReturnType<typeof vi.fn> };
  let orgMode: { mode: ReturnType<typeof signal<string>> };
  let user: Record<string, unknown>;

  beforeEach(() => {
    mockCampaignsSvc = {
      getById: vi.fn(),
      getAreas: vi.fn().mockResolvedValue([]),
      getAreaSuggestions: vi.fn().mockResolvedValue([]),
      add: vi.fn().mockResolvedValue({ id: 'new-id' }),
      update: vi.fn().mockResolvedValue({ id: 'c-1' }),
      triggerRefresh: vi.fn(),
    };
    mockAlerts = { showError: vi.fn(), showSuccess: vi.fn() };
    mockRouter = { navigate: vi.fn() };
    mockContext = { refresh: vi.fn().mockResolvedValue(undefined) };
    orgMode = { mode: signal<string>('campaign') };
    user = { role: 'admin', tenant_plan: 'movement' };
  });

  /**
   * The id input is bound before the first change detection, which is the order the router uses.
   * Binding it afterwards would let ngOnInit run in "new campaign" mode and never load anything.
   */
  async function createComponent(id?: string): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [CampaignFormComponent],
      providers: [
        { provide: CampaignsService, useValue: mockCampaignsSvc },
        { provide: AlertService, useValue: mockAlerts },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: {} },
        { provide: CampaignContextService, useValue: mockContext },
        { provide: OrgModeService, useValue: orgMode },
        { provide: AuthService, useValue: { getUserSignal: () => signal(user) } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CampaignFormComponent);
    component = fixture.componentInstance;
    if (id) fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  /** Sets the office answers, then lets the disclosure effect run. */
  function setOffice(values: Record<string, string>): void {
    component['payload'].update((p) => ({ ...p, ...values }));
    fixture.detectChanges();
  }

  it('starts with no office declared, which is a normal state and not an error', async () => {
    await createComponent();

    expect(component['jurisdiction']()).toBe('other');
    expect(component['showRegion']()).toBe(false);
    expect(component['showLocality']()).toBe(false);
    expect(component['showChamber']()).toBe(false);
    expect(component['seatWord']()).toBe('District');
  });

  it('asks for the name, which is the first field, when an empty new campaign is saved', async () => {
    await createComponent();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    document.body.appendChild(page);
    expect(await component['save']()).toBe(false);
    fixture.detectChanges();
    const name = page.querySelector('form input, form select, form textarea');
    await vi.waitFor(() => expect(document.activeElement).toBe(name));
    expect(name?.getAttribute('aria-invalid')).toBe('true');
    expect(mockCampaignsSvc.add).not.toHaveBeenCalled();
    page.remove();
  });

  it('sends nothing when a stored campaign is saved unchanged, and leaves the page', async () => {
    mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Riverdale 2026', jurisdiction: 'other' });
    await createComponent('c-1');
    const done = vi.fn();
    expect(await component['save'](done)).toBe(true);
    expect(mockCampaignsSvc.update).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledOnce();
  });

  it('saves once when the form is sent twice, and without loading the page again', async () => {
    mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Riverdale 2026', jurisdiction: 'other' });
    await createComponent('c-1');
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const name = page.querySelector<HTMLInputElement>('form input');
    if (!name) throw new Error('The form has no field for the name.');
    name.value = '  Riverdale 2030 ';
    name.dispatchEvent(new Event('input'));

    const sent = [1, 2].map(() => new Event('submit', { cancelable: true }));
    for (const event of sent) page.querySelector('form')?.dispatchEvent(event);
    await fixture.whenStable();

    expect(sent.map((event) => event.defaultPrevented)).toEqual([true, true]);
    expect(mockCampaignsSvc.update.mock.calls).toEqual([['c-1', { name: 'Riverdale 2030' }]]);
    expect(mockRouter.navigate.mock.calls).toEqual([[['/workspace/campaigns', 'c-1']]]);
  });

  describe('progressive disclosure', () => {
    it('Canadian federal asks for no region, no locality and no chamber', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'ca_federal' });

      expect(component['showRegion']()).toBe(false);
      expect(component['showLocality']()).toBe(false);
      expect(component['showChamber']()).toBe(false);
      // Every Commons seat is contested in a riding, so there is nothing to choose.
      expect(component['showSeatType']()).toBe(false);
      expect(component['showSeatName']()).toBe(true);
      expect(component['seatWord']()).toBe('Riding');
    });

    it('Canadian provincial asks for a province and names the seat in that province’s own word', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'ca_provincial', office_region: 'AB' });

      expect(component['showRegion']()).toBe(true);
      expect(component['regionTerm']()).toBe('province or territory');
      expect(component['seatWord']()).toBe('Constituency');
    });

    it('municipal asks for a locality as well as a province', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'ca_municipal', office_region: 'ON', office_locality: 'Toronto' });

      expect(component['showRegion']()).toBe(true);
      expect(component['showLocality']()).toBe(true);
      expect(component['showSeatType']()).toBe(true);
      expect(component['seatWord']()).toBe('Ward');
    });

    it('US state is the only jurisdiction that asks which chamber', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_state', office_region: 'AZ' });

      expect(component['showChamber']()).toBe(true);
      expect(component['showSeatPosition']()).toBe(true);
      expect(component['seatWord']()).toBe('Legislative district');
    });

    it('stops asking which chamber once the seat is statewide, which sits in no chamber', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_state', office_region: 'AZ' });
      expect(component['showChamber']()).toBe(true);

      setOffice({ seat_type: 'at_large' });
      expect(component['showChamber']()).toBe(false);
    });

    it('suggests the jurisdiction’s own office title in the empty title field', async () => {
      await createComponent();
      // 'other' offers Candidate first; a hard-coded "MP" would be wrong for most jurisdictions.
      expect(component['officeTitlePlaceholder']()).toBe('Candidate');

      setOffice({ jurisdiction: 'ca_federal' });
      expect(component['officeTitlePlaceholder']()).toBe('MP');
    });

    it('US federal asks for a state but not a chamber', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_federal', office_region: 'OH' });

      expect(component['showRegion']()).toBe(true);
      expect(component['regionTerm']()).toBe('state');
      expect(component['showChamber']()).toBe(false);
      expect(component['showSeatPosition']()).toBe(false);
      expect(component['seatWord']()).toBe('Congressional district');
    });

    it('names the six single-district states so nobody hunts for a district number', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_federal', office_region: 'WY' });
      expect(component['isSingleDistrictState']()).toBe(true);

      setOffice({ office_region: 'OH' });
      expect(component['isSingleDistrictState']()).toBe(false);
    });

    it('hides the seat name once the seat is at large, and says what area it covers', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_federal', office_region: 'OH', seat_type: 'at_large' });

      expect(component['showSeatName']()).toBe(false);
      expect(component['atLargeArea']()).toBe('Ohio');
    });

    it("lets the campaign's own word override the automatic one, live", async () => {
      await createComponent();
      setOffice({ jurisdiction: 'ca_provincial', office_region: 'AB', seat_label_override: 'Trustee area' });

      expect(component['seatWord']()).toBe('Trustee area');
      expect(component['seatWordLower']()).toBe('trustee area');
    });

    it('offers the office titles of the chosen jurisdiction, and fills the free-text field', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'ca_municipal', office_region: 'ON', office_locality: 'Toronto' });

      expect(component['officeTitles']()).toContain('Councillor');
      expect(component['form']().dirty()).toBe(false);
      component['useOfficeTitle']('Councillor');
      expect(component['payload']().office_title).toBe('Councillor');
      // UX-17. Without this, Save stayed off and leaving the page lost the title without asking.
      expect(component['form'].office_title().dirty()).toBe(true);
    });
  });

  describe('answers that no longer apply are dropped', () => {
    it('clears a chamber when the jurisdiction stops having chambers', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_state', office_region: 'AZ', chamber: 'lower' });
      expect(component['payload']().chamber).toBe('lower');

      setOffice({ jurisdiction: 'us_federal' });
      expect(component['payload']().chamber).toBe('');
    });

    it('clears a locality and a region when the jurisdiction stops asking for them', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'ca_municipal', office_region: 'ON', office_locality: 'Toronto' });

      setOffice({ jurisdiction: 'ca_federal' });
      expect(component['payload']().office_locality).toBe('');
      expect(component['payload']().office_region).toBe('');
    });

    it('forces a district seat where the level of government has no at-large seats', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_federal', office_region: 'OH', seat_type: 'at_large' });
      expect(component['payload']().seat_type).toBe('at_large');

      setOffice({ jurisdiction: 'ca_federal' });
      expect(component['payload']().seat_type).toBe('district');
    });

    it('clears the seat name when the seat becomes at large', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_federal', office_region: 'OH', seat_name: 'OH-3' });

      setOffice({ seat_type: 'at_large' });
      expect(component['payload']().seat_name).toBe('');
    });

    it('clears a chosen chamber when the seat becomes statewide', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_state', office_region: 'AZ', chamber: 'lower' });
      expect(component['payload']().chamber).toBe('lower');

      setOffice({ seat_type: 'at_large' });
      expect(component['payload']().chamber).toBe('');
    });
  });

  describe('validation', () => {
    it('accepts a campaign with a name and nothing else, dates included', async () => {
      await createComponent();
      component['payload'].update((p) => ({ ...p, name: 'Riverdale 2026' }));
      fixture.detectChanges();

      expect(component['form']().invalid()).toBe(false);
    });

    it('asks for the seat by its own name once a jurisdiction is chosen', async () => {
      await createComponent();
      component['payload'].update((p) => ({ ...p, name: 'Ottawa Centre 2026', jurisdiction: 'ca_federal' }));
      fixture.detectChanges();

      expect(component['form']().invalid()).toBe(true);

      setOffice({ seat_name: 'Ottawa Centre' });
      expect(component['form']().invalid()).toBe(false);
    });

    it('does not block a US state campaign for a chamber it has already chosen', async () => {
      await createComponent();
      component['payload'].update((p) => ({
        ...p,
        name: 'AZ LD-12',
        jurisdiction: 'us_state',
        office_region: 'AZ',
        seat_name: 'LD-12',
        chamber: 'lower',
      }));
      fixture.detectChanges();

      expect(component['form']().invalid()).toBe(false);
    });

    it('accepts a statewide office with no chamber, which it does not have', async () => {
      // A governor or attorney-general race used to be unsavable: the schema demanded a chamber
      // the office does not sit in, on a field the form no longer shows.
      await createComponent();
      component['payload'].update((p) => ({
        ...p,
        name: 'AZ Governor 2026',
        jurisdiction: 'us_state',
        office_region: 'AZ',
        seat_type: 'at_large',
      }));
      fixture.detectChanges();

      expect(component['form']().invalid()).toBe(false);
    });
  });

  describe('saving', () => {
    it('sends all nine office fields, with unanswered ones as null', async () => {
      await createComponent();
      component['payload'].update((p) => ({
        ...p,
        name: 'Ohio 3rd',
        jurisdiction: 'us_federal',
        office_region: 'OH',
        seat_name: 'OH-3',
        office_title: 'Representative',
      }));
      fixture.detectChanges();

      await component['save']();

      expect(mockCampaignsSvc.add).toHaveBeenCalledWith(
        expect.objectContaining({
          jurisdiction: 'us_federal',
          office_region: 'OH',
          office_locality: null,
          chamber: null,
          seat_type: 'district',
          seat_name: 'OH-3',
          seat_position: null,
          seat_label_override: null,
          office_title: 'Representative',
        }),
      );
    });

    it('leaves the office fields alone on update in a workspace that runs no elections', async () => {
      orgMode.mode.set('nonprofit');
      mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Our work', jurisdiction: 'other' });

      await createComponent('c-1');

      expect(component['isElectoral']()).toBe(false);

      component['payload'].update((p) => ({ ...p, notes: 'Changed' }));
      await component['save']();

      const sent = mockCampaignsSvc.update.mock.calls[0][1];
      expect(sent).not.toHaveProperty('jurisdiction');
      expect(sent).not.toHaveProperty('seat_name');
    });
  });

  /**
   * A save replaces the campaign's stored areas with exactly the list it sends, and omitting the
   * list is how the API is told to leave them alone. So the form may only send a list it has
   * actually read back — otherwise a failed read turns an unrelated edit into "this campaign
   * represents nothing", deleting every area it had.
   */
  describe('the areas this campaign represents', () => {
    const provincialCampaign = {
      id: 'c-1',
      name: 'Calgary-Elbow',
      jurisdiction: 'ca_provincial',
      office_region: 'AB',
      seat_name: 'Calgary-Elbow',
    };

    it('says nothing about the areas in an update when the stored list could not be read', async () => {
      mockCampaignsSvc.getById.mockResolvedValue(provincialCampaign);
      mockCampaignsSvc.getAreas.mockRejectedValue(new Error('network unreachable'));

      await createComponent('c-1');

      // The failure is visible, not swallowed: a toast, and the areas block says so on the page
      // instead of showing a chooser over a list it could not read.
      expect(component['areasLoadFailed']()).toBe(true);
      expect(mockAlerts.showError).toHaveBeenCalled();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Try again');
      expect(fixture.nativeElement.querySelector('#campaign-area-search')).toBeNull();

      setOffice({ office_title: 'MLA for Calgary-Elbow' });
      await component['save']();

      const sent = mockCampaignsSvc.update.mock.calls[0][1];
      expect(sent).not.toHaveProperty('seat_areas');
      // Everything else about the office still saves normally.
      expect(sent.jurisdiction).toBe('ca_provincial');
      expect(sent.seat_name).toBe('Calgary-Elbow');
    });

    it('sends the emptied list when the stored areas were read and the user removed them', async () => {
      mockCampaignsSvc.getById.mockResolvedValue(provincialCampaign);
      mockCampaignsSvc.getAreas.mockResolvedValue([{ id: 'a-1', name: 'Ward 3', code: null, set_id: null }]);

      await createComponent('c-1');
      expect(component['seatAreas']()).toHaveLength(1);

      component['removeArea']('Ward 3');
      await component['save']();

      const sent = mockCampaignsSvc.update.mock.calls[0][1];
      expect(sent.seat_areas).toEqual([]);
    });

    // frontend-a-3: the areas are not a form field, so changing only them left Save disabled and the
    // page could be left without a warning.
    it('counts a changed list of areas as unsaved and lets it be saved', async () => {
      mockCampaignsSvc.getById.mockResolvedValue(provincialCampaign);
      mockCampaignsSvc.getAreas.mockResolvedValue([
        { id: 'a-1', name: 'Ward 3', code: null, set_id: null },
        { id: 'a-2', name: 'Ward 4', code: null, set_id: null },
      ]);
      await createComponent('c-1');
      const count = () => component['unsavedChanges'].dirtyCount();
      const saveButton = (): HTMLButtonElement | undefined => {
        fixture.detectChanges();
        const buttons: HTMLButtonElement[] = [...fixture.nativeElement.querySelectorAll('pc-form-actions button')];
        return buttons.find((button) => button.textContent?.includes('Save campaign'));
      };
      expect(count()).toBe(0);

      component['removeArea']('Ward 3');
      expect(count()).toBe(1);
      // The same areas in another order are the same answer.
      component['addArea']('Ward 3', null);
      expect(count()).toBe(0);

      component['removeArea']('Ward 3');
      let countWhenLeaving: number | undefined;
      mockRouter.navigate.mockImplementation(() => {
        countWhenLeaving = count();
      });
      saveButton()?.click();
      await vi.waitFor(() => expect(countWhenLeaving).toBe(0));
      expect(mockCampaignsSvc.update).toHaveBeenCalledWith(
        'c-1',
        expect.objectContaining({ seat_areas: [{ name: 'Ward 4', set_id: null, code: null }] }),
      );
    });

    it('does not lose an area that was typed and not added', async () => {
      mockCampaignsSvc.getById.mockResolvedValue(provincialCampaign);
      await createComponent('c-1');
      const count = () => component['unsavedChanges'].dirtyCount();
      component['areaDraft'].set({ name: 'Ward 9' });
      expect(count()).toBe(1);

      expect(await component['save']()).toBe(false);
      expect(mockCampaignsSvc.update).not.toHaveBeenCalled();
      expect(mockAlerts.showError).toHaveBeenCalledWith(expect.stringContaining('“Ward 9”'));

      component['addTypedArea']();
      expect(await component['save']()).toBe(true);
      expect(mockCampaignsSvc.update).toHaveBeenCalledWith(
        'c-1',
        expect.objectContaining({ seat_areas: [{ name: 'Ward 9', set_id: null, code: null }] }),
      );
      expect(count()).toBe(0);
    });

    it('does not ask about a typed area once the seat has no areas to choose', async () => {
      await createComponent();
      setOffice({ jurisdiction: 'us_state', office_region: 'OH' });
      component['areaDraft'].set({ name: 'Ward 9' });
      expect(component['unsavedChanges'].dirtyCount()).toBe(1);
      setOffice({ seat_type: 'at_large' });
      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
    });

    it('saves which of two areas with the same name was chosen, and keeps it on the next save', async () => {
      mockCampaignsSvc.getById.mockResolvedValue(provincialCampaign);
      mockCampaignsSvc.update.mockResolvedValue(provincialCampaign);
      const area = (code: string) => ({ name: 'Precinct 1', code, set_id: '7', set_label: 'Precincts' });
      mockCampaignsSvc.getAreaSuggestions.mockResolvedValue([area('ADAMS-1'), area('WAYNE-1')]);
      await createComponent('c-1');
      await vi.waitFor(() => expect(component['areaSuggestions']()).toHaveLength(2));
      fixture.detectChanges();
      const buttons: HTMLButtonElement[] = [...fixture.nativeElement.querySelectorAll('button')];
      buttons.find((button) => button.textContent?.trim() === 'Precinct 1 (WAYNE-1)')?.click();

      const chosen = { name: 'Precinct 1', set_id: '7', code: 'WAYNE-1' };
      await component['save'](undefined, true);
      expect(mockCampaignsSvc.update.mock.calls[0]?.[1].seat_areas).toEqual([chosen]);

      // The areas are read back after a save, and the next save leaves the stored ones alone.
      mockCampaignsSvc.getAreas.mockResolvedValue([{ id: 'a-1', ...chosen }]);
      component['retryLoadSeatAreas']();
      await vi.waitFor(() => expect(component['areasLoaded']()).toBe(true));
      component['payload'].update((p) => ({ ...p, notes: 'Changed' }));
      await component['save'](undefined, true);
      expect(component['seatAreas']()).toEqual([chosen]);
      expect(mockCampaignsSvc.update.mock.calls[1]?.[1]).not.toHaveProperty('seat_areas');
    });

    it('asks nothing on the way out after creating a campaign with areas', async () => {
      await createComponent();
      setOffice({ ...provincialCampaign });
      component['addArea']('Ward 3', null);
      expect(component['unsavedChanges'].dirtyCount()).toBeGreaterThan(0);
      let countWhenLeaving: number | undefined;
      mockRouter.navigate.mockImplementation(() => {
        countWhenLeaving = component['unsavedChanges'].dirtyCount();
      });
      await component['save']();
      expect(countWhenLeaving).toBe(0);
    });

    it.each([
      ['grassroots', '/workspace/billing'],
      ['movement', '/workspace/boundaries'],
    ])('without a map for the office on %s, points to %s', async (tenant_plan, page) => {
      user = { role: 'admin', tenant_plan };
      await createComponent();
      setOffice({ jurisdiction: 'ca_provincial', office_region: 'AB' });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(component['mapsIncluded']()).toBe(tenant_plan === 'movement');
      const text = String(fixture.nativeElement.textContent);
      expect(text).toContain('No map covers this office yet');
      expect(text.includes('Movement plan or the Campaign add-on')).toBe(page === '/workspace/billing');
      expect(text.includes('You can add a map later')).toBe(page === '/workspace/boundaries');
    });

    it('asks for area suggestions when the office changes, and not on every keystroke', async () => {
      await createComponent();
      const afterFirstLoad = mockCampaignsSvc.getAreaSuggestions.mock.calls.length;

      // Signal-forms replaces the whole payload object per keystroke; typing a name must not ask.
      setOffice({ name: 'R' });
      setOffice({ name: 'Ri' });
      setOffice({ name: 'Riverdale 2026' });
      await fixture.whenStable();
      expect(mockCampaignsSvc.getAreaSuggestions.mock.calls.length).toBe(afterFirstLoad);

      // Moving the office does change which map covers it, so that asks once.
      setOffice({ jurisdiction: 'ca_provincial', office_region: 'AB' });
      await fixture.whenStable();
      expect(mockCampaignsSvc.getAreaSuggestions.mock.calls.length).toBeGreaterThan(afterFirstLoad);
    });
  });

  /**
   * The campaign list (the switcher's) is read again after a save. A failure there was reported as a
   * failed save, and the form still said "new", so saving again created a second campaign. (F1:ADM-8)
   */
  describe('saving when the campaign list cannot be read again', () => {
    beforeEach(() => {
      mockContext.refresh.mockRejectedValue(new Error('Could not reach the server'));
    });

    it('reports a new campaign as created, and never creates it twice', async () => {
      await createComponent();
      setOffice({ name: 'Ward 5 2026' });

      expect(await component['save']()).toBe(true);
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Campaign created');
      expect(mockAlerts.showError).not.toHaveBeenCalled();
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/workspace/campaigns']);

      // Should the form still be on screen, another save changes the campaign that was created.
      setOffice({ name: 'Ward 5, 2026' });
      await component['save']();
      expect(mockCampaignsSvc.add).toHaveBeenCalledTimes(1);
      expect(mockCampaignsSvc.update).toHaveBeenCalledWith('new-id', expect.objectContaining({ name: 'Ward 5, 2026' }));
    });

    it('reports an existing campaign as updated', async () => {
      mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Ward 5' });
      await createComponent('c-1');
      setOffice({ name: 'Ward 5 2026' });

      expect(await component['save']()).toBe(true);
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Campaign updated');
      expect(mockAlerts.showError).not.toHaveBeenCalled();
    });

    it('control: still reports a save that the server refuses', async () => {
      mockCampaignsSvc.add.mockRejectedValue(new Error('refused'));
      await createComponent();
      setOffice({ name: 'Ward 5 2026' });

      expect(await component['save']()).toBe(false);
      expect(mockAlerts.showError).toHaveBeenCalled();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
    });
  });

  describe('loading an existing campaign', () => {
    it('reads every office field back into the form', async () => {
      mockCampaignsSvc.getById.mockResolvedValue({
        id: 'c-1',
        name: 'Calgary-Elbow',
        description: null,
        notes: null,
        startdate: '2026-04-01',
        enddate: '2026-05-30',
        jurisdiction: 'ca_provincial',
        office_region: 'AB',
        office_locality: null,
        chamber: null,
        seat_type: 'district',
        seat_name: 'Calgary-Elbow',
        seat_position: null,
        seat_label_override: null,
        office_title: 'MLA',
      });

      await createComponent('c-1');

      expect(component['payload']()).toMatchObject({
        jurisdiction: 'ca_provincial',
        office_region: 'AB',
        seat_name: 'Calgary-Elbow',
        office_title: 'MLA',
        chamber: '',
      });
      expect(component['seatWord']()).toBe('Constituency');
    });

    it('falls back to "other" for a jurisdiction this build does not recognize', async () => {
      mockCampaignsSvc.getById.mockResolvedValue({ id: 'c-1', name: 'Legacy', jurisdiction: 'mars_planetary' });

      await createComponent('c-1');

      expect(component['payload']().jurisdiction).toBe('other');
    });
  });
});
