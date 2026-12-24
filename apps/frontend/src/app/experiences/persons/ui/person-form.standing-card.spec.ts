import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { CampaignsService } from '../../campaigns/services/campaigns-service';
import { CompaniesService } from '../../companies/services/companies-service';
import { HouseholdsService } from '../../households/services/households-service';
import { TagsService } from '../../tags/services/tags-service';
import { DeliveriesRequestsService } from '../../deliveries/services/deliveries-requests-service';
import { YardSignStanding } from '../../deliveries/ui/yard-sign-standing';
import { TeamsService } from '../../teams/services/teams-service';
import { PersonsService } from '../services/persons-service';
import { PersonForm } from './person-form';

const PERSON = {
  id: '7',
  first_name: 'Rosa',
  last_name: 'Diaz',
  household_id: '3',
  do_not_contact: true,
  volunteer_status: 'active',
  deceased_at: '2026-03-04T00:00:00.000Z',
  senior: true,
};

/** A09-1: the edit page shows the same standing card as the person page, so it needs the same facts. */
describe('the standing card on the edit page of a person', () => {
  let fixture: ComponentFixture<PersonForm>;
  let updatePerson: ReturnType<typeof vi.fn>;
  let household: Record<string, unknown>;

  beforeEach(async () => {
    updatePerson = vi.fn().mockResolvedValue({});
    household = { id: '3', street_num: '1', street1: 'Elm', city: 'Ottawa' };
    TestBed.configureTestingModule({
      imports: [PersonForm],
      providers: [
        provideRouter([]),
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() } },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        {
          provide: HouseholdsService,
          useValue: {
            getById: vi.fn(async () => household),
            getAll: vi.fn().mockResolvedValue({ rows: [] }),
            triggerRefresh: vi.fn(),
          },
        },
        {
          provide: PersonsService,
          useValue: {
            getById: vi.fn().mockResolvedValue(PERSON),
            getTags: vi.fn().mockResolvedValue([]),
            update: updatePerson,
            triggerRefresh: vi.fn(),
          },
        },
        {
          provide: DeliveriesRequestsService,
          useValue: { getSignStatus: vi.fn().mockResolvedValue({ request: null, open_in_other_campaign: null }) },
        },
        { provide: TeamsService, useValue: { getTeamsForVolunteer: vi.fn().mockResolvedValue([]) } },
        {
          provide: CompaniesService,
          useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }), triggerRefresh: vi.fn() },
        },
        {
          provide: TagsService,
          useValue: {
            findByName: vi.fn().mockResolvedValue([]),
            getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
            getAllWithCounts: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
          },
        },
        {
          provide: CampaignsService,
          useValue: {
            getPersonFacts: vi.fn().mockResolvedValue([]),
            getPersonSubscriptions: vi.fn().mockResolvedValue({
              email: 'rosa@example.com',
              do_not_contact: true,
              suppressions: [],
              subscriptions: [],
            }),
          },
        },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaignId: () => 'c1',
            activeCampaign: () => ({ id: 'c1', name: 'Office' }),
            isArchivedContext: () => false,
            seatLabel: () => 'Ward',
            seatLabelPlural: () => 'Wards',
            subdivisionLabel: () => 'Poll',
            subdivisionLabelPlural: () => 'Polls',
          },
        },
      ],
    });
  });

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(PersonForm);
    fixture.componentRef.setInput('mode', 'edit');
    fixture.componentRef.setInput('id', '7');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const card = (): string =>
    (fixture.nativeElement as HTMLElement).querySelector('pc-person-campaign-facts')?.textContent ?? '';

  it('control: shows the volunteer status that is on file', async () => {
    await open();
    expect(card()).toContain('At the door');
    const values = [...(fixture.nativeElement as HTMLElement).querySelectorAll('pc-person-campaign-facts select')].map(
      (s) => (s as HTMLSelectElement).value,
    );
    expect(values).toContain('active');
  });

  it('shows that the person is recorded as deceased', async () => {
    await open();
    expect(card()).toContain('Reported deceased');
  });

  it('shows the age band that is on file', async () => {
    await open();
    const senior = [...(fixture.nativeElement as HTMLElement).querySelectorAll('pc-person-campaign-facts label')].find(
      (l) => l.textContent?.includes('Senior (65+)'),
    );
    expect(senior?.querySelector('select')?.value).toBe('true');
  });

  it('does not offer to mark a person as deceased who already is, and so keeps the recorded date', async () => {
    await open();
    const mark = [...(fixture.nativeElement as HTMLElement).querySelectorAll('pc-person-campaign-facts button')].find(
      (b) => b.textContent?.includes('Mark as deceased'),
    ) as HTMLButtonElement | undefined;
    mark?.click();
    await fixture.whenStable();
    expect(updatePerson).not.toHaveBeenCalled();
  });

  const yardSignHousehold = (): unknown =>
    fixture.debugElement.query(By.directive(YardSignStanding)).componentInstance.householdId();

  it('gives the yard sign the address of the person', async () => {
    await open();
    expect(yardSignHousehold()).toBe('3');
  });

  it('gives the yard sign no address for a person without one', async () => {
    household = { id: '3', is_placeholder: true };
    await open();
    expect(yardSignHousehold()).toBeNull();
  });
});
